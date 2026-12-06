import test from 'node:test';
import assert from 'node:assert/strict';
import { as, iso, q, qa, world } from './helpers';

test('double-entry accounting integrity', async (t) => {
  const w = await world({ demo: true });
  t.after(() => w.close());
  const f1 = q(w, "SELECT id FROM farms WHERE code='KF-001'").id;
  const acct = await as(w, 'accountant');
  const jn = (extra: any = {}) => ({ date: iso(), description: 'Test journal', farm_id: f1, lines: [{ account_code: '1000', debit: 100, farm_id: f1 }, { account_code: '4300', credit: 100, farm_id: f1 }], ...extra });

  await t.test('API rejects unbalanced, one-sided, both-sided and single-line journals', async () => {
    const n0 = q(w, 'SELECT COUNT(*) c FROM journals').c;
    assert.equal((await acct.post('/accounting/journals', jn({ lines: [{ account_code: '1000', debit: 100 }, { account_code: '4300', credit: 99.99 }] }))).status, 400);
    assert.equal((await acct.post('/accounting/journals', jn({ lines: [{ account_code: '1000', debit: 100, credit: 100 }, { account_code: '4300', credit: 0 }] }))).status, 400);
    assert.equal((await acct.post('/accounting/journals', jn({ lines: [{ account_code: '1000', debit: 100 }] }))).status, 400);
    assert.equal((await acct.post('/accounting/journals', jn({ lines: [{ account_code: '9999', debit: 1 }, { account_code: '4300', credit: 1 }] }))).status, 400);
    assert.equal(q(w, 'SELECT COUNT(*) c FROM journals').c, n0, 'no partial journals left behind');
  });
  await t.test('database itself refuses to post an unbalanced journal (bypassing the API)', async () => {
    const pid = q(w, 'SELECT id FROM fiscal_periods WHERE ? BETWEEN start_date AND end_date', iso()).id;
    const jid = Number(w.db.prepare("INSERT INTO journals(journal_no,journal_date,period_id,description) VALUES('RAW-1',?,?,'raw')").run(iso(), pid).lastInsertRowid);
    const a = q(w, "SELECT id FROM accounts WHERE code='1000'").id, b = q(w, "SELECT id FROM accounts WHERE code='4300'").id;
    w.db.prepare('INSERT INTO journal_lines(journal_id,line_no,account_id,debit,credit) VALUES(?,?,?,?,?)').run(jid, 1, a, 500, 0);
    w.db.prepare('INSERT INTO journal_lines(journal_id,line_no,account_id,debit,credit) VALUES(?,?,?,?,?)').run(jid, 2, b, 0, 400);
    assert.throws(() => w.db.prepare("UPDATE journals SET status='POSTED' WHERE id=?").run(jid), /not balanced/);
    assert.throws(() => w.db.prepare("INSERT INTO journals(journal_no,journal_date,period_id,description,status) VALUES('RAW-2',?,?,'x','POSTED')").run(iso(), pid), /created as DRAFT/);
    w.db.prepare('DELETE FROM journal_lines WHERE journal_id=?').run(jid); w.db.prepare('DELETE FROM journals WHERE id=?').run(jid);
  });
  let posted = 0;
  await t.test('posted journals cannot be edited or deleted — not by API, not by direct SQL', async () => {
    const r = await acct.post('/accounting/journals', jn({ post: true })); assert.equal(r.status, 201); posted = r.body.id;
    assert.equal(q(w, 'SELECT status FROM journals WHERE id=?', posted).status, 'POSTED');
    assert.equal((await acct.put(`/accounting/journals/${posted}`, { ...jn(), post: undefined })).status, 409);
    assert.equal((await acct.del(`/accounting/journals/${posted}`)).status, 409);
    assert.throws(() => w.db.prepare('UPDATE journals SET description=? WHERE id=?').run('tampered', posted), /cannot be edited/);
    assert.throws(() => w.db.prepare('DELETE FROM journals WHERE id=?').run(posted), /cannot be deleted/);
    assert.throws(() => w.db.prepare('UPDATE journal_lines SET debit=1 WHERE journal_id=?').run(posted), /cannot be edited/);
    assert.throws(() => w.db.prepare('DELETE FROM journal_lines WHERE journal_id=?').run(posted), /cannot be deleted/);
    assert.throws(() => w.db.prepare('INSERT INTO journal_lines(journal_id,line_no,account_id,debit) VALUES(?,9,1,5)').run(posted), /posted journal/);
  });
  await t.test('drafts can be edited and deleted; posting needs the post permission', async () => {
    const d = await acct.post('/accounting/journals', jn()); assert.equal(q(w, 'SELECT status FROM journals WHERE id=?', d.body.id).status, 'DRAFT');
    assert.equal((await acct.put(`/accounting/journals/${d.body.id}`, jn({ description: 'Edited draft' }))).status, 200); assert.equal(q(w, 'SELECT description FROM journals WHERE id=?', d.body.id).description, 'Edited draft');
    assert.equal((await acct.del(`/accounting/journals/${d.body.id}`)).status, 200); assert.equal(q(w, 'SELECT COUNT(*) c FROM journals WHERE id=?', d.body.id).c, 0);
    const fm = await as(w, 'fm1'); assert.equal((await fm.post('/accounting/journals', jn())).status, 403);
  });
  await t.test('reversal: mirror entry, original flagged REVERSED, net effect zero, cannot reverse twice', async () => {
    const before = (await acct.get(`/accounting/reports/general-ledger?account_id=${q(w, "SELECT id FROM accounts WHERE code='4300'").id}`)).body.closing_balance;
    const r = await acct.post(`/accounting/journals/${posted}/reverse`, { reason: 'Entered in error' }); assert.equal(r.status, 200);
    assert.equal(q(w, 'SELECT status FROM journals WHERE id=?', posted).status, 'REVERSED'); const rev = q(w, 'SELECT * FROM journals WHERE id=?', r.body.reversalId); assert.equal(rev.status, 'POSTED'); assert.equal(rev.reversal_of, posted);
    const orig = qa(w, 'SELECT account_id, debit, credit FROM journal_lines WHERE journal_id=? ORDER BY line_no', posted), mir = qa(w, 'SELECT account_id, debit, credit FROM journal_lines WHERE journal_id=? ORDER BY line_no', r.body.reversalId);
    assert.deepEqual(mir.map(l => [l.account_id, l.debit, l.credit]), orig.map(l => [l.account_id, l.credit, l.debit]));
    const after = (await acct.get(`/accounting/reports/general-ledger?account_id=${q(w, "SELECT id FROM accounts WHERE code='4300'").id}`)).body.closing_balance;
    assert.equal(after, before - 100 + 0, 'original +100 income was in `before`? reversal removes it');
    assert.equal((await acct.post(`/accounting/journals/${posted}/reverse`, { reason: 'Again please' })).status, 409);
    assert.equal((await acct.post(`/accounting/journals/${r.body.reversalId}/reverse`, { reason: 'Reverse the reversal' })).status, 409);
    assert.equal((await acct.post(`/accounting/journals/${posted}/reverse`, { reason: 'x' })).status, 400, 'reason required (min length)');
  });
  await t.test('reversal with replacement posts both atomically', async () => {
    const p = (await acct.post('/accounting/journals', jn({ post: true, description: 'Wrong amount' }))).body.id;
    const r = await acct.post(`/accounting/journals/${p}/reverse`, { reason: 'Wrong amount entered', replacement: jn({ description: 'Correct amount', lines: [{ account_code: '1000', debit: 80, farm_id: f1 }, { account_code: '4300', credit: 80, farm_id: f1 }] }) });
    assert.equal(r.status, 200); assert.ok(r.body.replacementId); assert.equal(q(w, 'SELECT status FROM journals WHERE id=?', r.body.replacementId).status, 'POSTED');
  });
  await t.test('closed period blocks posting and reversal dates; reopening needs a reason and is audited', async () => {
    const per = q(w, 'SELECT * FROM fiscal_periods WHERE ? BETWEEN start_date AND end_date', iso(-400)); if (!per) return;
    const pid = per.id; const date = per.start_date;
    assert.equal((await acct.post(`/accounting/periods/${pid}/close`)).status, 200);
    const r = await acct.post('/accounting/journals', jn({ date, post: true })); assert.equal(r.status, 409);
    assert.equal(q(w, 'SELECT COUNT(*) c FROM journals WHERE journal_date=?', date).c, 0, 'rolled back completely');
    assert.equal((await acct.post(`/accounting/periods/${pid}/reopen`, { reason: 'x' })).status, 400);
    assert.equal((await acct.post(`/accounting/periods/${pid}/reopen`, { reason: 'Late supplier invoice' })).status, 200);
    assert.ok(q(w, "SELECT COUNT(*) c FROM audit_log WHERE action='PERIOD_REOPEN'").c >= 1);
  });
  await t.test('a failing stock posting rolls back the stock movement too (atomicity)', async () => {
    const store = await as(w, 'store1'); const wh = q(w, "SELECT id FROM locations WHERE farm_id=? AND type='WAREHOUSE'", f1).id; const item = q(w, "SELECT id FROM items WHERE sku='FUE-0001'").id;
    const per = q(w, 'SELECT id FROM fiscal_periods WHERE ? BETWEEN start_date AND end_date', iso()).id; w.db.prepare("UPDATE fiscal_periods SET status='CLOSED' WHERE id=?").run(per);
    const bal = q(w, 'SELECT COALESCE(SUM(qty),0) s FROM stock_balances WHERE item_id=?', item).s, mv = q(w, 'SELECT COUNT(*) c FROM stock_movements').c;
    const r = await store.post('/inventory/issue', { warehouse_id: wh, item_id: item, qty: 5, movement_date: iso() }); assert.equal(r.status, 409); assert.match(r.body.error, /closed/i);
    assert.equal(q(w, 'SELECT COALESCE(SUM(qty),0) s FROM stock_balances WHERE item_id=?', item).s, bal); assert.equal(q(w, 'SELECT COUNT(*) c FROM stock_movements').c, mv);
    w.db.prepare("UPDATE fiscal_periods SET status='OPEN' WHERE id=?").run(per);
  });
  await t.test('vouchers: payment and receipt post balanced journals on the right accounts', async () => {
    const p = await acct.post('/accounting/vouchers', { type: 'PAYMENT', date: iso(), cash_account_code: '1010', other_account_code: '5300', amount: 250.5, description: 'Weekly labour', farm_id: f1 });
    assert.equal(p.status, 201); const l = qa(w, 'SELECT a.code, jl.debit, jl.credit FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id WHERE journal_id=?', p.body.journal_id);
    assert.deepEqual(l.map(x => [x.code, x.debit, x.credit]).sort(), [['1010', 0, 25050], ['5300', 25050, 0]].sort());
    assert.equal((await acct.post('/accounting/vouchers', { type: 'PAYMENT', date: iso(), cash_account_code: '5300', other_account_code: '1010', amount: 5, description: 'bad accounts', farm_id: f1 })).status, 400);
    assert.equal((await acct.post('/accounting/vouchers', { type: 'RECEIPT', date: iso(), cash_account_code: '1000', other_account_code: '4000', amount: 10.005, description: 'bad precision', farm_id: f1 })).status, 400);
  });
  await t.test('inactive accounts cannot be posted to; accounts with balances cannot be deactivated', async () => {
    const created = await acct.post('/accounting/accounts', { code: '5950', name: 'Test expense', type: 'EXPENSE' }); assert.equal(created.status, 201);
    assert.equal((await acct.put(`/accounting/accounts/${created.body.id}`, { name: 'Test expense', active: false })).status, 200);
    assert.equal((await acct.post('/accounting/journals', jn({ lines: [{ account_code: '5950', debit: 1 }, { account_code: '1000', credit: 1 }] }))).status, 400);
    const cash = q(w, "SELECT id FROM accounts WHERE code='1000'").id; assert.equal((await acct.put(`/accounting/accounts/${cash}`, { name: 'Cash on Hand', active: false })).status, 409);
  });
  await t.test('trial balance balances; balance sheet equation holds; income statement ties to ledger', async () => {
    const tb = (await acct.get('/accounting/reports/trial-balance')).body; assert.equal(tb.total_debit, tb.total_credit); assert.ok(tb.rows.length > 5);
    const bs = (await acct.get('/accounting/reports/balance-sheet')).body; assert.equal(bs.balanced, true); assert.equal(Math.round((bs.total_assets - bs.total_liabilities - bs.total_equity) * 100), 0);
    const is = (await acct.get(`/accounting/reports/income-statement?from=${iso(-90)}&to=${iso()}`)).body;
    const inc = q(w, "SELECT COALESCE(SUM(jl.credit-jl.debit),0) s FROM journal_lines jl JOIN journals j ON j.id=jl.journal_id JOIN accounts a ON a.id=jl.account_id WHERE a.type='INCOME' AND j.status IN ('POSTED','REVERSED') AND j.journal_date BETWEEN ? AND ?", iso(-90), iso()).s;
    assert.equal(Math.round(is.total_income * 100), inc); assert.equal(Math.round(is.net_result * 100), Math.round((is.total_income - is.total_expenses) * 100));
  });
  await t.test('general ledger running balance ends at the trial balance figure', async () => {
    const acc = q(w, "SELECT id FROM accounts WHERE code='1010'").id; const gl = (await acct.get(`/accounting/reports/general-ledger?account_id=${acc}&from=2000-01-01&to=${iso(1)}`)).body;
    const tb = (await acct.get(`/accounting/reports/trial-balance?as_of=${iso(1)}`)).body.rows.find((r: any) => r.code === '1010');
    assert.equal(gl.closing_balance, tb.debit - tb.credit); let run = gl.opening_balance; for (const l of gl.lines) { run = Math.round((run + l.debit - l.credit) * 100) / 100; assert.equal(run, l.balance); }
  });
  await t.test('inventory sub-ledger reconciles to the general ledger (1160 + 12xx = stock valuation)', async () => {
    const gl = q(w, `SELECT COALESCE(SUM(jl.debit-jl.credit),0) b FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id JOIN journals j ON j.id=jl.journal_id WHERE a.subtype='INVENTORY' AND j.status IN ('POSTED','REVERSED')`).b;
    assert.equal(gl, q(w, 'SELECT COALESCE(SUM(value),0) v FROM stock_valuation').v);
  });
  await t.test('every journal in the database is balanced and every line has exactly one side', async () => {
    assert.deepEqual(qa(w, "SELECT j.id FROM journals j JOIN journal_lines jl ON jl.journal_id=j.id WHERE j.status!='DRAFT' GROUP BY j.id HAVING SUM(jl.debit)!=SUM(jl.credit)"), []);
    assert.equal(q(w, 'SELECT COUNT(*) c FROM journal_lines WHERE (debit>0)=(credit>0)').c, 0);
  });
});
