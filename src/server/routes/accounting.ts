import { Router } from 'express';
import { z } from 'zod';
import { DB } from '../db';
import { audit, ctxOf } from '../audit';
import { bad, conflict, forbidden, notFound } from '../errors';
import { dateStr, id, parse, w } from '../http';
import { AuthUser, assertFarm, farmSql, requirePerm } from '../security';
import { fromMinor, today, toMinor } from '../money';
import * as acc from '../services/accounting';

export function accountingRoutes(db: DB) {
  const r = Router();
  const read = requirePerm('accounting.read');
  const rep = requirePerm('reports.read', 'accounting.read');
  const actor = (req: any) => req.user as AuthUser;
  /** Scope predicate over journal_lines alias jl, optionally narrowed to one farm. */
  const scope = (u: AuthUser, farmId?: number) => {
    if (farmId) { assertFarm(u, farmId); return `jl.farm_id=${Math.floor(farmId)}`; }
    return farmSql(u, 'jl.farm_id');
  };
  /** Journals touching only farms the user may access (company-level lines need enterprise-wide access). */
  const assertJournalScope = (u: AuthUser, headerFarm: number | null | undefined, lines: { farm_id?: number | null }[]) => {
    if (u.allFarms) return;
    for (const f of [headerFarm, ...lines.map(l => l.farm_id)]) if (!f || !u.farmIds.includes(f)) throw forbidden('Journal lines must belong to farms you are authorised for.');
  };
  const money = z.number().min(0).multipleOf(0.01);
  const lineSchema = z.object({ account_code: z.string().optional(), account_id: z.number().int().optional(), debit: money.default(0), credit: money.default(0),
    farm_id: z.number().int().nullish(), cost_centre_id: z.number().int().nullish(), memo: z.string().max(200).nullish() });
  const toLines = (ls: z.infer<typeof lineSchema>[]) => ls.map(l => ({ ...l, debit: toMinor(l.debit), credit: toMinor(l.credit), memo: l.memo ?? undefined }));
  const jBody = z.object({ date: dateStr, description: z.string().trim().min(3).max(300), reference: z.string().max(100).nullish(), farm_id: z.number().int().nullish(), lines: z.array(lineSchema).min(2), post: z.boolean().default(false) });

  // ----- chart of accounts -----
  r.get('/accounts', read, w((_req, res) => res.json(db.prepare('SELECT * FROM accounts ORDER BY code').all())));
  r.post('/accounts', requirePerm('accounting.coa'), w((req, res) => {
    const b = parse(z.object({ code: z.string().regex(/^\d{4,8}$/), name: z.string().trim().min(3).max(120), type: z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE']), subtype: z.string().max(30).nullish(), is_cash: z.boolean().default(false) }), req.body);
    const aid = Number(db.prepare('INSERT INTO accounts(code,name,type,subtype,is_cash) VALUES(?,?,?,?,?)').run(b.code, b.name, b.type, b.subtype ?? null, +b.is_cash).lastInsertRowid);
    audit(db, ctxOf(req), 'CREATE', 'accounts', aid, { after: b }); res.status(201).json({ id: aid });
  }));
  r.put('/accounts/:id', requirePerm('accounting.coa'), w((req, res) => {
    const aid = id(req); const b = parse(z.object({ name: z.string().trim().min(3).max(120), active: z.boolean() }), req.body);
    const before = db.prepare('SELECT * FROM accounts WHERE id=?').get(aid) as any; if (!before) throw notFound('Account not found.');
    if (!b.active && before.active) {
      const bal = db.prepare("SELECT COALESCE(SUM(jl.debit)-SUM(jl.credit),0) b FROM journal_lines jl JOIN journals j ON j.id=jl.journal_id WHERE jl.account_id=? AND j.status IN ('POSTED','REVERSED')").get(aid) as any;
      if (bal.b !== 0) throw conflict('An account with a non-zero balance cannot be deactivated.');
      if (before.is_system) throw conflict('System accounts used by automatic postings cannot be deactivated.');
    }
    db.prepare('UPDATE accounts SET name=?, active=? WHERE id=?').run(b.name, +b.active, aid); audit(db, ctxOf(req), 'UPDATE', 'accounts', aid, { before, after: b }); res.json({ ok: true });
  }));
  r.get('/cost-centres', read, w((_req, res) => res.json(db.prepare('SELECT c.*, f.name farm_name FROM cost_centres c LEFT JOIN farms f ON f.id=c.farm_id ORDER BY c.code').all())));
  r.post('/cost-centres', requirePerm('accounting.coa'), w((req, res) => {
    const b = parse(z.object({ code: z.string().trim().min(2).max(20), name: z.string().trim().min(2).max(100), farm_id: z.number().int().nullish(), enterprise_type: z.enum(['CROP', 'POULTRY', 'LIVESTOCK', 'ADMIN', 'SHARED']) }), req.body);
    const cid = Number(db.prepare('INSERT INTO cost_centres(code,name,farm_id,enterprise_type) VALUES(?,?,?,?)').run(b.code, b.name, b.farm_id ?? null, b.enterprise_type).lastInsertRowid);
    audit(db, ctxOf(req), 'CREATE', 'cost_centres', cid, { after: b }); res.status(201).json({ id: cid });
  }));

  // ----- periods -----
  r.get('/periods', read, w((_req, res) => res.json(db.prepare('SELECT * FROM fiscal_periods ORDER BY start_date').all())));
  r.post('/periods/:id/close', requirePerm('accounting.periods'), w((req, res) => {
    const pid = id(req); const p = db.prepare('SELECT * FROM fiscal_periods WHERE id=?').get(pid) as any; if (!p) throw notFound('Period not found.');
    if ((db.prepare("SELECT COUNT(*) c FROM journals WHERE period_id=? AND status='DRAFT'").get(pid) as any).c) throw conflict('Post or delete draft journals in this period before closing it.');
    db.prepare("UPDATE fiscal_periods SET status='CLOSED', closed_by=?, closed_at=? WHERE id=?").run(req.user!.id, new Date().toISOString(), pid);
    audit(db, ctxOf(req), 'PERIOD_CLOSE', 'fiscal_periods', pid); res.json({ ok: true });
  }));
  r.post('/periods/:id/reopen', requirePerm('accounting.periods'), w((req, res) => {
    const pid = id(req); const b = parse(z.object({ reason: z.string().trim().min(5).max(300) }), req.body);
    if (!db.prepare('SELECT 1 FROM fiscal_periods WHERE id=?').get(pid)) throw notFound('Period not found.');
    db.prepare("UPDATE fiscal_periods SET status='OPEN', closed_by=NULL, closed_at=NULL WHERE id=?").run(pid);
    audit(db, ctxOf(req), 'PERIOD_REOPEN', 'fiscal_periods', pid, { after: b }); res.json({ ok: true });
  }));

  // ----- journals -----
  r.get('/journals', read, w((req, res) => {
    const q = parse(z.object({ status: z.enum(['DRAFT', 'POSTED', 'REVERSED']).optional(), from: dateStr.optional(), to: dateStr.optional(), q: z.string().max(80).optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }), req.query);
    const rows = db.prepare(`SELECT j.*, (SELECT SUM(debit) FROM journal_lines WHERE journal_id=j.id) total FROM journals j WHERE ${farmSql(req.user!, 'j.farm_id')}
      AND (@s IS NULL OR j.status=@s) AND (@f IS NULL OR j.journal_date>=@f) AND (@t IS NULL OR j.journal_date<=@t) AND (@q IS NULL OR j.description LIKE '%'||@q||'%' OR j.journal_no LIKE '%'||@q||'%' OR j.reference LIKE '%'||@q||'%')
      ORDER BY j.journal_date DESC, j.id DESC LIMIT @limit`).all({ s: q.status ?? null, f: q.from ?? null, t: q.to ?? null, q: q.q ?? null, limit: q.limit }) as any[];
    res.json(rows.map(j => ({ ...j, total: fromMinor(j.total || 0) })));
  }));
  const getJournal = (req: any, jid: number) => {
    const j = db.prepare('SELECT * FROM journals WHERE id=?').get(jid) as any; if (!j) throw notFound('Journal not found.');
    const u = req.user as AuthUser; if (!u.allFarms && !(j.farm_id && u.farmIds.includes(j.farm_id))) throw forbidden('You are not authorised for this journal.');
    const lines = (db.prepare(`SELECT jl.*, a.code account_code, a.name account_name, cc.code cost_centre FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id LEFT JOIN cost_centres cc ON cc.id=jl.cost_centre_id WHERE jl.journal_id=? ORDER BY jl.line_no`).all(jid) as any[])
      .map(l => ({ ...l, debit: fromMinor(l.debit), credit: fromMinor(l.credit) }));
    return { ...j, lines };
  };
  r.get('/journals/:id', read, w((req, res) => res.json(getJournal(req, id(req)))));
  r.post('/journals', requirePerm('accounting.journal'), w((req, res) => {
    const b = parse(jBody, req.body); const u = actor(req);
    if (b.post && !u.permissions.has('accounting.post')) throw forbidden('Posting requires the accounting.post permission. Save as draft instead.');
    assertJournalScope(u, b.farm_id, b.lines);
    const jid = db.transaction(() => {
      const jid = acc.createDraftJournal(db, { date: b.date, description: b.description, reference: b.reference, farm_id: b.farm_id, user_id: u.id, lines: toLines(b.lines) });
      if (b.post) acc.postJournal(db, jid, u.id);
      audit(db, ctxOf(req), b.post ? 'JOURNAL_POST' : 'JOURNAL_DRAFT', 'journals', jid, { farmId: b.farm_id, after: b }); return jid;
    })();
    res.status(201).json({ id: jid });
  }));
  r.put('/journals/:id', requirePerm('accounting.journal'), w((req, res) => {
    const jid = id(req); const b = parse(jBody.omit({ post: true }), req.body); const j = getJournal(req, jid);
    if (j.status !== 'DRAFT') throw conflict('Only draft journals can be edited. Reverse a posted journal instead.');
    assertJournalScope(actor(req), b.farm_id, b.lines);
    db.transaction(() => {
      acc.updateDraftJournal(db, jid, { date: b.date, description: b.description, reference: b.reference, farm_id: b.farm_id, lines: toLines(b.lines) });
      audit(db, ctxOf(req), 'JOURNAL_EDIT_DRAFT', 'journals', jid, { farmId: b.farm_id, before: j, after: b });
    })();
    res.json({ id: jid });
  }));
  r.delete('/journals/:id', requirePerm('accounting.journal'), w((req, res) => {
    const jid = id(req); const j = getJournal(req, jid); if (j.status !== 'DRAFT') throw conflict('Posted journals cannot be deleted. Reverse them.');
    db.transaction(() => { db.prepare('DELETE FROM journal_lines WHERE journal_id=?').run(jid); db.prepare('DELETE FROM journals WHERE id=?').run(jid); audit(db, ctxOf(req), 'JOURNAL_DELETE_DRAFT', 'journals', jid, { before: j }); })();
    res.json({ ok: true });
  }));
  r.post('/journals/:id/post', requirePerm('accounting.post'), w((req, res) => {
    const jid = id(req); const j = getJournal(req, jid);
    db.transaction(() => { acc.postJournal(db, jid, req.user!.id); audit(db, ctxOf(req), 'JOURNAL_POST', 'journals', jid, { farmId: j.farm_id }); })();
    res.json({ ok: true });
  }));
  r.post('/journals/:id/reverse', requirePerm('accounting.post'), w((req, res) => {
    const jid = id(req); const j = getJournal(req, jid);
    const b = parse(z.object({ reason: z.string().trim().min(5).max(300), date: dateStr.optional(), replacement: jBody.omit({ post: true }).optional() }), req.body);
    if (b.replacement) assertJournalScope(actor(req), b.replacement.farm_id, b.replacement.lines);
    const out = db.transaction(() => {
      const o = acc.reverseJournal(db, jid, req.user!.id, b.reason, b.date, b.replacement ? { date: b.replacement.date, description: b.replacement.description, reference: b.replacement.reference, farm_id: b.replacement.farm_id, lines: toLines(b.replacement.lines) } : undefined);
      audit(db, ctxOf(req), 'JOURNAL_REVERSE', 'journals', jid, { farmId: j.farm_id, after: { reason: b.reason, ...o } }); return o;
    })();
    res.json(out);
  }));
  r.post('/vouchers', requirePerm('accounting.voucher'), w((req, res) => {
    const b = parse(z.object({ type: z.enum(['PAYMENT', 'RECEIPT']), date: dateStr, cash_account_code: z.string(), other_account_code: z.string(), amount: money.positive(), description: z.string().trim().min(3).max(300),
      farm_id: z.number().int(), cost_centre_id: z.number().int().nullish(), reference: z.string().max(100).nullish() }), req.body);
    assertFarm(req.user!, b.farm_id);
    const cash = acc.accountByCode(db, b.cash_account_code); if (!cash.is_cash) throw bad('The cash/bank account must be a cash or bank account.');
    const other = acc.accountByCode(db, b.other_account_code); if (other.is_cash) throw bad('The other account cannot also be a cash/bank account.');
    const amt = toMinor(b.amount); const pay = b.type === 'PAYMENT';
    const jid = db.transaction(() => {
      const no = acc.postNew(db, { date: b.date, description: `${pay ? 'Payment' : 'Receipt'} voucher: ${b.description}`, source_type: 'VOUCHER', farm_id: b.farm_id, reference: b.reference, user_id: req.user!.id, lines: [
        { account_code: b.other_account_code, [pay ? 'debit' : 'credit']: amt, farm_id: b.farm_id, cost_centre_id: b.cost_centre_id }, { account_code: b.cash_account_code, [pay ? 'credit' : 'debit']: amt, farm_id: b.farm_id }] });
      audit(db, ctxOf(req), 'VOUCHER_' + b.type, 'journals', no, { farmId: b.farm_id, after: b }); return no;
    })();
    res.status(201).json({ journal_id: jid });
  }));

  // ----- reports -----
  const farmQ = z.coerce.number().int().optional();
  r.get('/reports/trial-balance', rep, w((req, res) => { const q = parse(z.object({ as_of: dateStr.default(() => today()), farm_id: farmQ }), req.query); res.json(acc.trialBalance(db, q.as_of, scope(req.user!, q.farm_id))); }));
  r.get('/reports/income-statement', rep, w((req, res) => {
    const y = today().slice(0, 4); const q = parse(z.object({ from: dateStr.default(`${y}-01-01`), to: dateStr.default(() => today()), farm_id: farmQ, cost_centre_id: farmQ }), req.query);
    res.json(acc.incomeStatement(db, q.from, q.to, scope(req.user!, q.farm_id), q.cost_centre_id));
  }));
  r.get('/reports/balance-sheet', rep, w((req, res) => { const q = parse(z.object({ as_of: dateStr.default(() => today()), farm_id: farmQ }), req.query); res.json(acc.balanceSheet(db, q.as_of, scope(req.user!, q.farm_id))); }));
  r.get('/reports/general-ledger', rep, w((req, res) => {
    const y = today().slice(0, 4); const q = parse(z.object({ account_id: z.coerce.number().int(), from: dateStr.default(`${y}-01-01`), to: dateStr.default(() => today()), farm_id: farmQ }), req.query);
    res.json(acc.generalLedger(db, q.account_id, q.from, q.to, scope(req.user!, q.farm_id)));
  }));
  return r;
}
