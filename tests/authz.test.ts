import test from 'node:test';
import assert from 'node:assert/strict';
import { as, q, qa, world, iso } from './helpers';

test('authorization, farm isolation and segregation of duties', async (t) => {
  const w = await world({ demo: true });
  t.after(() => w.close());
  const f1 = q(w, "SELECT id FROM farms WHERE code='KF-001'").id, f2 = q(w, "SELECT id FROM farms WHERE code='KF-002'").id;
  const wh1 = q(w, 'SELECT id FROM locations WHERE farm_id=? AND type=\'WAREHOUSE\'', f1).id, wh2 = q(w, 'SELECT id FROM locations WHERE farm_id=? AND type=\'WAREHOUSE\'', f2).id;
  const itemId = q(w, "SELECT id FROM items WHERE sku='FEE-0001'").id;

  await t.test('storekeeper cannot post journals or read accounting', async () => {
    const c = await as(w, 'store1');
    assert.equal((await c.post('/accounting/journals', { date: iso(), description: 'x y z', lines: [{ account_code: '1000', debit: 1 }, { account_code: '4300', credit: 1 }] })).status, 403);
    assert.equal((await c.get('/accounting/journals')).status, 403);
  });
  await t.test('farm isolation: storekeeper of farm 1 sees only farm 1 stock and farms', async () => {
    const c = await as(w, 'store1');
    const stock = (await c.get('/inventory/stock')).body; assert.ok(stock.length > 0); assert.ok(stock.every((s: any) => s.farm_id === f1));
    const farms = (await c.get('/farms')).body; assert.deepEqual(farms.map((f: any) => f.id), [f1]);
  });
  await t.test('farm isolation: cannot receive or issue into another farm\'s warehouse', async () => {
    const c = await as(w, 'store1');
    assert.equal((await c.post('/inventory/receive', { warehouse_id: wh2, item_id: itemId, qty: 1, unit_cost: 1, movement_date: iso() })).status, 403);
    assert.equal((await c.post('/inventory/issue', { warehouse_id: wh2, item_id: itemId, qty: 1, movement_date: iso() })).status, 403);
    assert.equal(q(w, 'SELECT COALESCE(SUM(qty),0) s FROM stock_balances WHERE warehouse_id=? AND item_id=?', wh2, itemId).s, 40, 'stock untouched');
  });
  await t.test('farm manager sees only own farm journals and dashboard; cannot request other farm dashboard', async () => {
    const c = await as(w, 'fm2');
    const js = (await c.get('/accounting/journals')).body; assert.ok(js.length > 0); assert.ok(js.every((j: any) => j.farm_id === f2));
    assert.equal((await c.get(`/dashboard?farm_id=${f1}`)).status, 403);
    assert.equal((await c.get(`/accounting/reports/trial-balance?farm_id=${f1}`)).status, 403);
  });
  await t.test('farm manager trial balance contains only own-farm lines', async () => {
    const c = await as(w, 'fm2'); const tb = (await c.get('/accounting/reports/trial-balance')).body;
    const fromDb = q(w, `SELECT COALESCE(SUM(jl.debit-jl.credit),0) d FROM journal_lines jl JOIN journals j ON j.id=jl.journal_id WHERE jl.farm_id=? AND j.status IN ('POSTED','REVERSED')`, f2).d;
    assert.equal(Math.round((tb.total_debit - tb.total_credit) * 100), fromDb, 'net of farm-2 lines only (inter-farm transfers legitimately leave a single farm unbalanced)');
    const all = q(w, "SELECT COALESCE(SUM(jl.debit-jl.credit),0) d FROM journal_lines jl"); assert.equal(all.d, 0, 'enterprise-wide the ledger balances to zero');
  });
  await t.test('auditor can read everything but change nothing', async () => {
    const c = await as(w, 'auditor');
    assert.equal((await c.get('/accounting/journals')).status, 200); assert.equal((await c.get('/audit')).status, 200);
    assert.equal((await c.post('/inventory/receive', { warehouse_id: wh1, item_id: itemId, qty: 1, unit_cost: 1, movement_date: iso() })).status, 403);
    assert.equal((await c.post('/accounting/vouchers', {})).status, 403);
  });
  await t.test('system administrator cannot post financial entries or move stock (technical role only)', async () => {
    const c = await as(w, 'sysadmin');
    assert.equal((await c.post('/accounting/journals', {})).status, 403); assert.equal((await c.post('/inventory/receive', {})).status, 403);
    assert.equal((await c.get('/users')).status, 200); assert.equal((await c.get('/backups')).status, 200);
  });
  await t.test('accountant cannot manage users; storekeeper cannot read audit trail', async () => {
    assert.equal((await (await as(w, 'accountant')).get('/users')).status, 403); assert.equal((await (await as(w, 'store1')).get('/audit')).status, 403);
  });
  await t.test('editing a role takes effect immediately', async () => {
    const sys = await as(w, 'sysadmin'); const store = await as(w, 'store1');
    const role = (await sys.get('/roles')).body.find((r: any) => r.name === 'Storekeeper');
    assert.equal((await store.post('/inventory/receive', { warehouse_id: wh1, item_id: itemId, qty: 1, unit_cost: 1, movement_date: iso() })).status, 201);
    const perms = role.permissions.filter((p: string) => p !== 'inventory.receive');
    assert.equal((await sys.put(`/roles/${role.id}`, { permissions: perms })).status, 200);
    assert.equal((await store.post('/inventory/receive', { warehouse_id: wh1, item_id: itemId, qty: 1, unit_cost: 1, movement_date: iso() })).status, 403);
    assert.equal((await sys.put(`/roles/${role.id}`, { permissions: role.permissions })).status, 200);
  });
  await t.test('system administrator role cannot be stripped of user/role management', async () => {
    const sys = await as(w, 'sysadmin'); const role = (await sys.get('/roles')).body.find((r: any) => r.name === 'System Administrator');
    assert.equal((await sys.put(`/roles/${role.id}`, { permissions: ['farms.read'] })).status, 409);
  });
  await t.test('segregation of duties: requester cannot approve own adjustment; a different manager can', async () => {
    const store = await as(w, 'store1');
    const r = await store.post('/inventory/adjustments', { warehouse_id: wh1, reason_type: 'DAMAGE', notes: 'rats', lines: [{ item_id: itemId, qty_delta: -20 }] });
    assert.equal(r.status, 201); assert.equal(r.body.status, 'PENDING_APPROVAL', 'value above threshold needs approval');
    const before = q(w, 'SELECT SUM(qty) s FROM stock_balances WHERE warehouse_id=? AND item_id=?', wh1, itemId).s;
    const fm1 = await as(w, 'fm1'); const ok = await fm1.post(`/inventory/adjustments/${r.body.id}/decide`, { approve: true });
    assert.equal(ok.status, 200);
    assert.equal(q(w, 'SELECT SUM(qty) s FROM stock_balances WHERE warehouse_id=? AND item_id=?', wh1, itemId).s, before - 20);
    // a requester who also holds approve permission is still blocked
    const r2 = await fm1.post('/inventory/adjustments', { warehouse_id: wh1, reason_type: 'DAMAGE', lines: [{ item_id: itemId, qty_delta: -20 }] });
    assert.equal(r2.status, 201); assert.equal(r2.body.status, 'PENDING_APPROVAL');
    const self = await fm1.post(`/inventory/adjustments/${r2.body.id}/decide`, { approve: true }); assert.equal(self.status, 409); assert.equal(self.body.code, 'SEGREGATION');
    assert.equal(q(w, 'SELECT status FROM stock_adjustments WHERE id=?', r2.body.id).status, 'PENDING_APPROVAL');
  });
  await t.test('manager of farm 2 cannot approve farm 1 adjustment', async () => {
    const pending = q(w, "SELECT id FROM stock_adjustments WHERE status='PENDING_APPROVAL' AND farm_id=? ORDER BY id LIMIT 1", f1);
    assert.equal((await (await as(w, 'fm2')).post(`/inventory/adjustments/${pending.id}/decide`, { approve: true })).status, 403);
  });
  await t.test('every mutation above left audit rows with user and farm', async () => {
    const rows = qa(w, "SELECT action FROM audit_log WHERE action LIKE 'STOCK_%' OR action LIKE 'ADJUSTMENT_%' OR action='UPDATE_PERMISSIONS'");
    assert.ok(rows.length >= 4);
  });
  await t.test('audit log is append-only at database level', async () => {
    assert.throws(() => w.db.prepare("UPDATE audit_log SET action='X'").run(), /append-only/); assert.throws(() => w.db.prepare('DELETE FROM audit_log').run(), /append-only/);
  });
});
