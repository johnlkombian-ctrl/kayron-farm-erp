import { DB } from '../db';
import { bad, conflict, notFound } from '../errors';
import { fromMinor, isDate, nextSeq, today } from '../money';

export interface LineInput { account_code?: string; account_id?: number; debit?: number; credit?: number; farm_id?: number | null; cost_centre_id?: number | null; memo?: string }
export interface JournalInput {
  date: string; description: string; source_type?: string; source_id?: number | null; farm_id?: number | null;
  reference?: string | null; user_id?: number | null; lines: LineInput[];
}
/** All amounts here are INTEGER minor units (pesewas). */
export function periodFor(db: DB, date: string) {
  if (!isDate(date)) throw bad('Invalid date (use YYYY-MM-DD).');
  const p = db.prepare('SELECT * FROM fiscal_periods WHERE ? BETWEEN start_date AND end_date').get(date) as any;
  if (!p) throw bad(`No financial period exists for ${date}. Ask an accountant to create it.`, 'NO_PERIOD');
  if (p.status !== 'OPEN') throw conflict(`Financial period ${p.name} is closed. Posting to ${date} is not allowed.`, 'PERIOD_CLOSED');
  return p;
}
export function accountByCode(db: DB, code: string) {
  const a = db.prepare('SELECT * FROM accounts WHERE code=?').get(code) as any;
  if (!a) throw bad(`Unknown account code ${code}.`);
  return a;
}
function resolveLines(db: DB, lines: LineInput[]) {
  if (!Array.isArray(lines) || lines.length < 2) throw bad('A journal needs at least two lines.');
  return lines.map((l, i) => {
    const acct = l.account_id ? db.prepare('SELECT * FROM accounts WHERE id=?').get(l.account_id) as any : accountByCode(db, String(l.account_code));
    if (!acct) throw bad(`Line ${i + 1}: unknown account.`);
    const debit = Math.round(l.debit || 0), credit = Math.round(l.credit || 0);
    if (!Number.isInteger(debit) || !Number.isInteger(credit) || debit < 0 || credit < 0) throw bad(`Line ${i + 1}: invalid amount.`);
    if ((debit > 0) === (credit > 0)) throw bad(`Line ${i + 1}: enter either a debit or a credit amount, not both or neither.`);
    if (!acct.active || !acct.allow_posting) throw bad(`Line ${i + 1}: account ${acct.code} is not open for posting.`);
    return { account_id: acct.id, debit, credit, farm_id: l.farm_id ?? null, cost_centre_id: l.cost_centre_id ?? null, memo: l.memo ?? null };
  });
}
export function assertBalanced(lines: { debit: number; credit: number }[]) {
  const d = lines.reduce((s, l) => s + l.debit, 0), c = lines.reduce((s, l) => s + l.credit, 0);
  if (d !== c) throw bad(`Journal is not balanced: debits ${fromMinor(d).toFixed(2)} vs credits ${fromMinor(c).toFixed(2)}.`, 'UNBALANCED');
  if (d === 0) throw bad('Journal total cannot be zero.');
}
export function createDraftJournal(db: DB, j: JournalInput): number {
  const period = db.prepare('SELECT * FROM fiscal_periods WHERE ? BETWEEN start_date AND end_date').get(j.date) as any;
  if (!isDate(j.date)) throw bad('Invalid date (use YYYY-MM-DD).');
  if (!period) throw bad(`No financial period exists for ${j.date}.`, 'NO_PERIOD');
  if (!j.description?.trim()) throw bad('Description is required.');
  const lines = resolveLines(db, j.lines); assertBalanced(lines);
  const no = nextSeq(db, 'journal', 'JV');
  const r = db.prepare(`INSERT INTO journals(journal_no,journal_date,period_id,description,source_type,source_id,farm_id,reference,created_by)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(no, j.date, period.id, j.description.trim(), j.source_type || 'MANUAL', j.source_id ?? null, j.farm_id ?? null, j.reference ?? null, j.user_id ?? null);
  const id = Number(r.lastInsertRowid);
  const ins = db.prepare('INSERT INTO journal_lines(journal_id,line_no,account_id,debit,credit,farm_id,cost_centre_id,memo) VALUES(?,?,?,?,?,?,?,?)');
  lines.forEach((l, i) => ins.run(id, i + 1, l.account_id, l.debit, l.credit, l.farm_id, l.cost_centre_id, l.memo));
  return id;
}
export function updateDraftJournal(db: DB, id: number, j: JournalInput): void {
  const cur = db.prepare('SELECT * FROM journals WHERE id=?').get(id) as any;
  if (!cur) throw notFound('Journal not found.');
  if (cur.status !== 'DRAFT') throw conflict('Only draft journals can be edited.');
  if (!isDate(j.date)) throw bad('Invalid date (use YYYY-MM-DD).');
  const period = db.prepare('SELECT * FROM fiscal_periods WHERE ? BETWEEN start_date AND end_date').get(j.date) as any;
  if (!period) throw bad(`No financial period exists for ${j.date}.`, 'NO_PERIOD');
  const lines = resolveLines(db, j.lines); assertBalanced(lines);
  db.prepare('DELETE FROM journal_lines WHERE journal_id=?').run(id);
  db.prepare('UPDATE journals SET journal_date=?, period_id=?, description=?, farm_id=?, reference=? WHERE id=?').run(j.date, period.id, j.description.trim(), j.farm_id ?? null, j.reference ?? null, id);
  const ins = db.prepare('INSERT INTO journal_lines(journal_id,line_no,account_id,debit,credit,farm_id,cost_centre_id,memo) VALUES(?,?,?,?,?,?,?,?)');
  lines.forEach((l, i) => ins.run(id, i + 1, l.account_id, l.debit, l.credit, l.farm_id, l.cost_centre_id, l.memo));
}
export function postJournal(db: DB, id: number, userId: number | null) {
  const j = db.prepare('SELECT * FROM journals WHERE id=?').get(id) as any;
  if (!j) throw notFound('Journal not found.');
  if (j.status !== 'DRAFT') throw conflict(`Journal ${j.journal_no} is already ${j.status}.`);
  const period = db.prepare('SELECT * FROM fiscal_periods WHERE id=?').get(j.period_id) as any;
  if (period.status !== 'OPEN') throw conflict(`Financial period ${period.name} is closed.`, 'PERIOD_CLOSED');
  db.prepare("UPDATE journals SET status='POSTED', posted_by=?, posted_at=? WHERE id=?").run(userId, new Date().toISOString(), id);
}
/** Create and post in one step (used by inventory, vouchers, etc.). */
export function postNew(db: DB, j: JournalInput): number {
  periodFor(db, j.date);
  const id = createDraftJournal(db, j);
  postJournal(db, id, j.user_id ?? null);
  return id;
}
export function reverseJournal(db: DB, id: number, userId: number, reason: string, date?: string, replacement?: JournalInput): { reversalId: number; replacementId?: number } {
  const j = db.prepare('SELECT * FROM journals WHERE id=?').get(id) as any;
  if (!j) throw notFound('Journal not found.');
  if (j.status === 'DRAFT') throw conflict('Draft journals are deleted, not reversed.');
  if (j.status === 'REVERSED') throw conflict(`Journal ${j.journal_no} was already reversed.`);
  if (j.reversal_of) throw conflict('A reversal journal cannot itself be reversed; post a new correcting journal.');
  if (!reason?.trim()) throw bad('A reason is required to reverse a journal.');
  const rdate = date || today();
  periodFor(db, rdate);
  const lines = db.prepare('SELECT * FROM journal_lines WHERE journal_id=? ORDER BY line_no').all(id) as any[];
  const rid = createDraftJournal(db, {
    date: rdate, description: `REVERSAL of ${j.journal_no}: ${reason.trim()}`, source_type: 'REVERSAL', source_id: id,
    farm_id: j.farm_id, reference: j.journal_no, user_id: userId,
    lines: lines.map(l => ({ account_id: l.account_id, debit: l.credit, credit: l.debit, farm_id: l.farm_id, cost_centre_id: l.cost_centre_id, memo: l.memo })),
  });
  db.prepare('UPDATE journals SET reversal_of=? WHERE id=?').run(id, rid);
  postJournal(db, rid, userId);
  db.prepare("UPDATE journals SET status='REVERSED', reversed_by=? WHERE id=?").run(rid, id);
  let replacementId: number | undefined;
  if (replacement) replacementId = postNew(db, { ...replacement, user_id: userId, source_type: 'REPLACEMENT', source_id: id, reference: replacement.reference ?? j.journal_no });
  return { reversalId: rid, replacementId };
}

// ---------------- reporting ----------------
export interface Scope { sql: string }  // SQL predicate over journal_lines alias jl
const POSTED = "j.status IN ('POSTED','REVERSED')";
const natural = (type: string, debit: number, credit: number) => (type === 'ASSET' || type === 'EXPENSE') ? debit - credit : credit - debit;

export function trialBalance(db: DB, asOf: string, scope: string) {
  const rows = db.prepare(`SELECT a.id, a.code, a.name, a.type, COALESCE(SUM(jl.debit),0) debit, COALESCE(SUM(jl.credit),0) credit
    FROM accounts a LEFT JOIN (SELECT jl.* FROM journal_lines jl JOIN journals j ON j.id=jl.journal_id WHERE ${POSTED} AND j.journal_date<=? AND ${scope}) jl ON jl.account_id=a.id
    GROUP BY a.id ORDER BY a.code`).all(asOf) as any[];
  const out = rows.filter(r => r.debit || r.credit).map(r => {
    const net = r.debit - r.credit;
    return { code: r.code, name: r.name, type: r.type, debit: net > 0 ? fromMinor(net) : 0, credit: net < 0 ? fromMinor(-net) : 0 };
  });
  return { as_of: asOf, rows: out, total_debit: out.reduce((s, r) => s + Math.round(r.debit * 100), 0) / 100, total_credit: out.reduce((s, r) => s + Math.round(r.credit * 100), 0) / 100 };
}
function sums(db: DB, type: string, from: string | null, to: string, scope: string, extra = '') {
  return db.prepare(`SELECT a.code, a.name, COALESCE(SUM(jl.debit),0) debit, COALESCE(SUM(jl.credit),0) credit
    FROM journal_lines jl JOIN journals j ON j.id=jl.journal_id JOIN accounts a ON a.id=jl.account_id
    WHERE ${POSTED} AND a.type=? AND j.journal_date<=? ${from ? 'AND j.journal_date>=?' : ''} AND ${scope} ${extra}
    GROUP BY a.id HAVING SUM(jl.debit)!=0 OR SUM(jl.credit)!=0 ORDER BY a.code`).all(...(from ? [type, to, from] : [type, to])) as any[];
}
export function incomeStatement(db: DB, from: string, to: string, scope: string, costCentreId?: number) {
  const extra = costCentreId ? `AND jl.cost_centre_id=${Math.floor(costCentreId)}` : '';
  const inc = sums(db, 'INCOME', from, to, scope, extra).map(r => ({ code: r.code, name: r.name, amount: fromMinor(natural('INCOME', r.debit, r.credit)) }));
  const exp = sums(db, 'EXPENSE', from, to, scope, extra).map(r => ({ code: r.code, name: r.name, amount: fromMinor(natural('EXPENSE', r.debit, r.credit)) }));
  const ti = Math.round(inc.reduce((s, r) => s + r.amount * 100, 0)), te = Math.round(exp.reduce((s, r) => s + r.amount * 100, 0));
  return { from, to, income: inc, expenses: exp, total_income: ti / 100, total_expenses: te / 100, net_result: (ti - te) / 100 };
}
export function balanceSheet(db: DB, asOf: string, scope: string) {
  const mk = (type: string) => sums(db, type, null, asOf, scope).map(r => ({ code: r.code, name: r.name, amount: fromMinor(natural(type, r.debit, r.credit)) }));
  const assets = mk('ASSET'), liabilities = mk('LIABILITY'), equity = mk('EQUITY');
  const earnings = incomeStatement(db, '0000-01-01', asOf, scope).net_result;
  const sum = (a: { amount: number }[]) => Math.round(a.reduce((s, r) => s + r.amount * 100, 0));
  const ta = sum(assets), tl = sum(liabilities), te = sum(equity) + Math.round(earnings * 100);
  return { as_of: asOf, assets, liabilities, equity, earnings_not_yet_closed: earnings, total_assets: ta / 100, total_liabilities: tl / 100,
    total_equity: te / 100, balanced: ta === tl + te, note: 'Year-end closing entries are not yet automated; cumulative income less expenses is shown as unclosed earnings.' };
}
export function generalLedger(db: DB, accountId: number, from: string, to: string, scope: string) {
  const a = db.prepare('SELECT * FROM accounts WHERE id=?').get(accountId) as any;
  if (!a) throw notFound('Account not found.');
  const open = db.prepare(`SELECT COALESCE(SUM(jl.debit),0) d, COALESCE(SUM(jl.credit),0) c FROM journal_lines jl JOIN journals j ON j.id=jl.journal_id
    WHERE jl.account_id=? AND ${POSTED} AND j.journal_date<? AND ${scope}`).get(accountId, from) as any;
  let bal = natural(a.type, open.d, open.c);
  const lines = db.prepare(`SELECT j.journal_date date, j.journal_no, j.description, j.status, jl.debit, jl.credit, jl.memo, jl.farm_id
    FROM journal_lines jl JOIN journals j ON j.id=jl.journal_id WHERE jl.account_id=? AND ${POSTED} AND j.journal_date BETWEEN ? AND ? AND ${scope}
    ORDER BY j.journal_date, j.id, jl.line_no`).all(accountId, from, to) as any[];
  const opening = bal;
  const rows = lines.map(l => { bal += natural(a.type, l.debit, l.credit); return { ...l, debit: fromMinor(l.debit), credit: fromMinor(l.credit), balance: fromMinor(bal) }; });
  return { account: { code: a.code, name: a.name, type: a.type }, from, to, opening_balance: fromMinor(opening), closing_balance: fromMinor(bal), lines: rows };
}
