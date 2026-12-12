import { Router, Request } from 'express';
import { z } from 'zod';
import { DB } from '../db';
import { audit, ctxOf } from '../audit';
import { bad, conflict, forbidden, notFound } from '../errors';
import { dateStr, id, parse, w } from '../http';
import { assertFarm, farmSql, requirePerm } from '../security';
import { fromMinor, toMinor, today } from '../money';

/* Budgets (budget vs actual by month) and bank / mobile money reconciliation. */
export function financeRoutes(db: DB) {
  const r = Router();
  const acctByCode = (code: string) => { const a = db.prepare('SELECT * FROM accounts WHERE code=?').get(code) as any; if (!a) throw bad(`Unknown account ${code}.`); return a; };

  // ================= BUDGETS =================
  r.get('/accounting/budgets', requirePerm('accounting.read'), w((req, res) => {
    const q = parse(z.object({ year: z.coerce.number().int().min(2000).max(2100).default(Number(today().slice(0, 4))), farm_id: z.coerce.number().int().optional() }), req.query);
    if (q.farm_id) assertFarm(req.user!, q.farm_id); else if (!req.user!.allFarms) throw forbidden('Choose one of your farms.');
    const bud = db.prepare(`SELECT b.account_id, b.month, b.amount FROM budgets b WHERE year=? AND ${q.farm_id ? 'farm_id=' + Number(q.farm_id) : 'farm_id IS NULL'}`).all(q.year) as any[];
    const act = db.prepare(`SELECT jl.account_id, CAST(substr(j.journal_date,6,2) AS INTEGER) month, SUM(jl.debit)-SUM(jl.credit) net FROM journal_lines jl JOIN journals j ON j.id=jl.journal_id JOIN accounts a ON a.id=jl.account_id
      WHERE j.status IN ('POSTED','REVERSED') AND a.type IN ('INCOME','EXPENSE') AND substr(j.journal_date,1,4)=? AND ${farmSql(req.user!, 'jl.farm_id')} ${q.farm_id ? 'AND jl.farm_id=' + Number(q.farm_id) : ''} GROUP BY 1,2`).all(String(q.year)) as any[];
    const accts = db.prepare("SELECT id, code, name, type FROM accounts WHERE type IN ('INCOME','EXPENSE') AND active=1 ORDER BY code").all() as any[];
    const thisMonth = String(q.year) === today().slice(0, 4) ? Number(today().slice(5, 7)) : String(q.year) < today().slice(0, 4) ? 12 : 0;
    const rows = accts.map(a => { const sign = a.type === 'INCOME' ? -1 : 1;
      const budget = Array.from({ length: 12 }, (_, i) => fromMinor(bud.find(b => b.account_id === a.id && b.month === i + 1)?.amount ?? 0));
      const actual = Array.from({ length: 12 }, (_, i) => fromMinor(sign * (act.find(x => x.account_id === a.id && x.month === i + 1)?.net ?? 0)));
      const ytdB = budget.slice(0, thisMonth).reduce((s, x) => s + x, 0), ytdA = actual.slice(0, thisMonth).reduce((s, x) => s + x, 0);
      return { account_id: a.id, code: a.code, name: a.name, type: a.type, budget, actual, budget_year: Math.round(budget.reduce((s, x) => s + x, 0) * 100) / 100, budget_to_date: Math.round(ytdB * 100) / 100, actual_to_date: Math.round(ytdA * 100) / 100,
        variance_to_date: Math.round((a.type === 'INCOME' ? ytdA - ytdB : ytdB - ytdA) * 100) / 100 }; }).filter(x => x.budget_year || x.actual.some(v => v));
    res.json({ year: q.year, farm_id: q.farm_id ?? null, months_to_date: thisMonth, rows });
  }));
  r.put('/accounting/budgets', requirePerm('accounting.budget'), w((req, res) => {
    const b = parse(z.object({ year: z.number().int().min(2000).max(2100), farm_id: z.number().int().nullish(), lines: z.array(z.object({ account_code: z.string().max(10), months: z.array(z.number().min(0)).length(12) })).min(1).max(300) }), req.body);
    if (b.farm_id) assertFarm(req.user!, b.farm_id); else if (!req.user!.allFarms) throw forbidden('A company-wide budget needs access to all farms.');
    db.transaction(() => {
      const up = db.prepare('INSERT INTO budgets(year,account_id,farm_id,month,amount,updated_by,updated_at) VALUES(?,?,?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(year, account_id, COALESCE(farm_id, 0), month) DO UPDATE SET amount=excluded.amount, updated_by=excluded.updated_by, updated_at=CURRENT_TIMESTAMP');
      for (const l of b.lines) { const a = acctByCode(l.account_code); if (!['INCOME', 'EXPENSE'].includes(a.type)) throw bad(`Budgets are for income and expense accounts (${a.code} is ${a.type.toLowerCase()}).`);
        l.months.forEach((m, i) => up.run(b.year, a.id, b.farm_id ?? null, i + 1, toMinor(m), req.user!.id)); }
      audit(db, ctxOf(req), 'BUDGET', 'budgets', b.year, { farmId: b.farm_id ?? undefined, after: { year: b.year, accounts: b.lines.map(l => l.account_code) } });
    })();
    res.json({ ok: true });
  }));

  // ================= BANK RECONCILIATION =================
  const stOf = (req: Request) => { const s = db.prepare('SELECT s.*, a.code account_code, a.name account_name FROM bank_statements s JOIN accounts a ON a.id=s.account_id WHERE s.id=?').get(id(req)) as any; if (!s) throw notFound('Statement not found.'); return s; };
  const needAll = (req: Request) => { if (!req.user!.allFarms) throw forbidden('Reconciliation covers the whole account, so it needs access to all farms.'); };
  const clearedBefore = (accountId: number, stId: number) => (db.prepare(`SELECT COALESCE(SUM(jl.debit)-SUM(jl.credit),0) b FROM bank_clearings c JOIN journal_lines jl ON jl.id=c.journal_line_id JOIN bank_statements s ON s.id=c.statement_id WHERE s.account_id=? AND s.status='RECONCILED' AND s.id<>?`).get(accountId, stId) as any).b as number;
  r.get('/accounting/reconciliations', requirePerm('accounting.reconcile', 'accounting.read'), w((req, res) => {
    needAll(req);
    res.json({ accounts: db.prepare('SELECT id, code, name FROM accounts WHERE is_cash=1 AND active=1 ORDER BY code').all(),
      statements: (db.prepare('SELECT s.*, a.code account_code, a.name account_name, u.name reconciled_by_name FROM bank_statements s JOIN accounts a ON a.id=s.account_id LEFT JOIN users u ON u.id=s.reconciled_by ORDER BY s.statement_date DESC, s.id DESC').all() as any[]).map(x => ({ ...x, closing_balance: fromMinor(x.closing_balance) })) });
  }));
  r.post('/accounting/reconciliations', requirePerm('accounting.reconcile'), w((req, res) => {
    needAll(req); const b = parse(z.object({ account_code: z.string().max(10), statement_date: dateStr, closing_balance: z.number(), reference: z.string().trim().max(80).nullish() }), req.body);
    const a = acctByCode(b.account_code); if (!a.is_cash) throw bad('Choose a cash, bank or mobile money account.'); if (b.statement_date > today()) throw bad('The statement date is in the future.');
    if (db.prepare("SELECT 1 FROM bank_statements WHERE account_id=? AND status='OPEN'").get(a.id)) throw conflict('Finish or delete the open reconciliation for this account first.');
    const last = db.prepare("SELECT MAX(statement_date) d FROM bank_statements WHERE account_id=? AND status='RECONCILED'").get(a.id) as any; if (last?.d && b.statement_date <= last.d) throw bad(`This account is already reconciled to ${last.d}.`);
    const x = Number(db.prepare('INSERT INTO bank_statements(account_id,statement_date,closing_balance,reference,created_by) VALUES(?,?,?,?,?)').run(a.id, b.statement_date, toMinor(b.closing_balance), b.reference ?? null, req.user!.id).lastInsertRowid);
    audit(db, ctxOf(req), 'CREATE', 'bank_statements', x, { after: b }); res.status(201).json({ id: x });
  }));
  const detail = (st: any) => {
    const opening = clearedBefore(st.account_id, st.id);
    const lines = (db.prepare(`SELECT jl.id, j.journal_no, j.journal_date, j.description, j.reference, jl.debit, jl.credit, c.statement_id FROM journal_lines jl JOIN journals j ON j.id=jl.journal_id
      LEFT JOIN bank_clearings c ON c.journal_line_id=jl.id WHERE jl.account_id=? AND j.status IN ('POSTED','REVERSED') AND j.journal_date<=? AND (c.statement_id IS NULL OR c.statement_id=?) ORDER BY j.journal_date, jl.id`).all(st.account_id, st.statement_date, st.id) as any[]);
    const ticked = lines.filter(l => l.statement_id === st.id).reduce((s, l) => s + l.debit - l.credit, 0);
    const book = (db.prepare(`SELECT COALESCE(SUM(jl.debit)-SUM(jl.credit),0) b FROM journal_lines jl JOIN journals j ON j.id=jl.journal_id WHERE jl.account_id=? AND j.status IN ('POSTED','REVERSED') AND j.journal_date<=?`).get(st.account_id, st.statement_date) as any).b;
    return { ...st, closing_balance: fromMinor(st.closing_balance), opening_cleared: fromMinor(opening), cleared: fromMinor(opening + ticked), book_balance: fromMinor(book), difference: fromMinor(st.closing_balance - opening - ticked),
      lines: lines.map(l => ({ ...l, amount: fromMinor(l.debit - l.credit), ticked: l.statement_id === st.id, debit: undefined, credit: undefined, statement_id: undefined })) };
  };
  r.get('/accounting/reconciliations/:id', requirePerm('accounting.reconcile', 'accounting.read'), w((req, res) => { needAll(req); res.json(detail(stOf(req))); }));
  r.post('/accounting/reconciliations/:id/tick', requirePerm('accounting.reconcile'), w((req, res) => {
    needAll(req); const st = stOf(req); if (st.status !== 'OPEN') throw conflict('This reconciliation is finished.');
    const b = parse(z.object({ line_ids: z.array(z.number().int()).max(5000), cleared: z.boolean() }), req.body);
    db.transaction(() => { for (const lid of b.line_ids) {
      const l = db.prepare("SELECT jl.account_id, j.journal_date, c.statement_id FROM journal_lines jl JOIN journals j ON j.id=jl.journal_id LEFT JOIN bank_clearings c ON c.journal_line_id=jl.id WHERE jl.id=? AND j.status IN ('POSTED','REVERSED')").get(lid) as any;
      if (!l || l.account_id !== st.account_id || l.journal_date > st.statement_date) throw bad('One of the lines is not on this account up to the statement date.');
      if (l.statement_id && l.statement_id !== st.id) throw conflict('One of the lines was cleared in an earlier reconciliation.');
      if (b.cleared) db.prepare('INSERT OR IGNORE INTO bank_clearings(journal_line_id,statement_id) VALUES(?,?)').run(lid, st.id); else db.prepare('DELETE FROM bank_clearings WHERE journal_line_id=? AND statement_id=?').run(lid, st.id); } })();
    res.json(detail(stOf(req)));
  }));
  r.post('/accounting/reconciliations/:id/finish', requirePerm('accounting.reconcile'), w((req, res) => {
    needAll(req); const st = stOf(req); if (st.status !== 'OPEN') throw conflict('This reconciliation is already finished.'); const d = detail(st);
    if (Math.abs(d.difference) > 0.001) throw conflict(`The ticked items do not match the statement yet — difference GH₵ ${d.difference.toFixed(2)}. Find the missing or extra items, or post the bank charges first.`, 'NOT_BALANCED');
    db.prepare("UPDATE bank_statements SET status='RECONCILED', reconciled_by=?, reconciled_at=CURRENT_TIMESTAMP WHERE id=?").run(req.user!.id, st.id);
    audit(db, ctxOf(req), 'RECONCILE', 'bank_statements', st.id, { after: { closing_balance: d.closing_balance, book_balance: d.book_balance } }); res.json({ ok: true });
  }));
  r.post('/accounting/reconciliations/:id/delete', requirePerm('accounting.reconcile'), w((req, res) => {
    needAll(req); const st = stOf(req); if (st.status !== 'OPEN') throw conflict('A finished reconciliation cannot be deleted.');
    db.transaction(() => { db.prepare('DELETE FROM bank_clearings WHERE statement_id=?').run(st.id); db.prepare('DELETE FROM bank_statements WHERE id=?').run(st.id); })();
    audit(db, ctxOf(req), 'DELETE', 'bank_statements', st.id, {}); res.json({ ok: true });
  }));
  return r;
}
