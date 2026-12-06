import test from 'node:test';
import assert from 'node:assert/strict';
import { as, glInventory, iso, q, qa, world, World } from './helpers';
import * as inv from '../src/server/services/inventory';

const mkItem = (w: World, sku: string, cat = 'POULTRY_FEED', o: any = {}) => Number(w.db.prepare('INSERT INTO items(sku,name,category,unit,track_batch,track_expiry,reorder_level) VALUES(?,?,?,?,?,?,?)').run(sku, sku + ' item', cat, 'kg', +!!o.batch, +!!o.expiry, o.reorder ?? 0).lastInsertRowid);
const setup = async (demo = false) => {
  const w = await world({ demo }); const farm = q(w, 'SELECT id FROM farms ORDER BY id LIMIT 1').id;
  const wh = q(w, "SELECT id FROM locations WHERE farm_id=? AND type='WAREHOUSE'", farm).id; const user = q(w, 'SELECT id FROM users LIMIT 1');
  const uid = user?.id ?? Number(w.db.prepare("INSERT INTO users(name,username,password_hash,role_id) VALUES('t','t','x',1)").run().lastInsertRowid);
  return { w, farm, wh, actor: { id: uid, username: 't' } };
};
const consistent = (w: World) => {
  const bad = qa(w, `SELECT v.item_id, v.warehouse_id, v.qty vq, v.value vv, COALESCE((SELECT SUM(qty) FROM stock_balances b WHERE b.item_id=v.item_id AND b.warehouse_id=v.warehouse_id),0) bq,
    COALESCE((SELECT SUM(qty) FROM stock_movements m WHERE m.item_id=v.item_id AND m.warehouse_id=v.warehouse_id),0) mq, COALESCE((SELECT SUM(value) FROM stock_movements m WHERE m.item_id=v.item_id AND m.warehouse_id=v.warehouse_id),0) mv,
    COALESCE((SELECT SUM(qty_remaining) FROM stock_layers l WHERE l.item_id=v.item_id AND l.warehouse_id=v.warehouse_id),0) lq FROM stock_valuation v`)
    .filter(r => Math.abs(r.vq - r.bq) > 1e-6 || Math.abs(r.vq - r.mq) > 1e-6 || r.vv !== r.mv || Math.abs(r.vq - r.lq) > 1e-6);
  assert.deepEqual(bad, [], 'balances, ledger, layers and valuation must agree');
};

test('inventory engine', async (t) => {
  await t.test('receipt writes ledger + balance + layer + valuation + a balanced journal', async () => {
    const { w, wh, actor } = await setup(); try {
      const it = mkItem(w, 'F1'); const r = inv.receiveStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 10, unit_cost: 12.5, movement_date: iso(), reference: 'GRN-1' });
      const m = q(w, 'SELECT * FROM stock_movements WHERE id=?', r.movement_id);
      assert.equal(m.qty, 10); assert.equal(m.value, 12500); assert.equal(m.type, 'RECEIPT'); assert.ok(m.journal_id); assert.equal(m.user_id, actor.id);
      assert.equal(q(w, 'SELECT qty FROM stock_balances WHERE item_id=?', it).qty, 10); assert.equal(q(w, 'SELECT value FROM stock_valuation WHERE item_id=?', it).value, 12500);
      const lines = qa(w, 'SELECT a.code, jl.debit, jl.credit FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id WHERE journal_id=? ORDER BY line_no', m.journal_id);
      assert.deepEqual(lines.map(l => [l.code, l.debit, l.credit]), [['1220', 12500, 0], ['2000', 0, 12500]]);
      assert.equal(glInventory(w), 12500); consistent(w);
    } finally { await w.close(); }
  });
  await t.test('insufficient stock is refused and nothing changes', async () => {
    const { w, wh, actor } = await setup(); try {
      const it = mkItem(w, 'F2'); inv.receiveStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 5, unit_cost: 10, movement_date: iso() });
      const mv = q(w, 'SELECT COUNT(*) c FROM stock_movements').c, jn = q(w, 'SELECT COUNT(*) c FROM journals').c;
      assert.throws(() => w.db.transaction(() => inv.issueStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 50, movement_date: iso() }))(), /Insufficient stock/);
      assert.equal(q(w, 'SELECT qty FROM stock_balances WHERE item_id=?', it).qty, 5); assert.equal(q(w, 'SELECT COUNT(*) c FROM stock_movements').c, mv); assert.equal(q(w, 'SELECT COUNT(*) c FROM journals').c, jn); consistent(w);
    } finally { await w.close(); }
  });
  await t.test('FIFO: 10@10 then 10@20, issue 15 costs 200 and leaves 5 units valued at 100', async () => {
    const { w, wh, actor } = await setup(); try {
      const it = mkItem(w, 'F3'); inv.receiveStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 10, unit_cost: 10, movement_date: iso(-5) });
      inv.receiveStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 10, unit_cost: 20, movement_date: iso(-1) });
      const o = inv.issueStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 15, movement_date: iso() });
      assert.equal(o.value, 200); const v = q(w, 'SELECT * FROM stock_valuation WHERE item_id=?', it); assert.equal(v.qty, 5); assert.equal(v.value, 10000);
      const j = qa(w, 'SELECT a.code, jl.debit, jl.credit FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id WHERE journal_id=?', o.journal_id);
      assert.deepEqual(j.map(l => [l.code, l.debit, l.credit]).sort(), [['1220', 0, 20000], ['5100', 20000, 0]].sort()); assert.equal(glInventory(w), 10000); consistent(w);
    } finally { await w.close(); }
  });
  await t.test('weighted average: same receipts, issue 15 costs 225', async () => {
    const { w, wh, actor } = await setup(); try {
      w.db.prepare("UPDATE company SET valuation_method='WAC'").run();
      const it = mkItem(w, 'F4'); inv.receiveStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 10, unit_cost: 10, movement_date: iso(-5) });
      inv.receiveStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 10, unit_cost: 20, movement_date: iso(-1) });
      assert.equal(inv.issueStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 15, movement_date: iso() }).value, 225);
      assert.equal(q(w, 'SELECT value FROM stock_valuation WHERE item_id=?', it).value, 7500); consistent(w);
    } finally { await w.close(); }
  });
  await t.test('issuing the last units carries the exact remaining value (no rounding residue)', async () => {
    const { w, wh, actor } = await setup(); try {
      const it = mkItem(w, 'F5'); inv.receiveStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 3, unit_cost: 3.33, movement_date: iso() });
      for (let i = 0; i < 3; i++) inv.issueStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 1, movement_date: iso() });
      assert.equal(q(w, 'SELECT value FROM stock_valuation WHERE item_id=?', it).value, 0); assert.equal(glInventory(w), 0); consistent(w);
    } finally { await w.close(); }
  });
  await t.test('batch/expiry: FEFO allocation, expired and recalled batches blocked, recall release', async () => {
    const { w, wh, actor } = await setup(); try {
      const it = mkItem(w, 'V1', 'VACCINE', { batch: true, expiry: true });
      const rcv = (no: string, exp: string, qty = 10) => inv.receiveStock(w.db, actor, { warehouse_id: wh, item_id: it, qty, unit_cost: 5, movement_date: iso(), batch_no: no, expiry_date: exp }).batch_id;
      const late = rcv('LATE', iso(200)), soon = rcv('SOON', iso(30));
      assert.throws(() => inv.receiveStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 1, unit_cost: 5, movement_date: iso(), batch_no: 'OLD', expiry_date: iso(-1) }), /already expired/);
      assert.throws(() => inv.receiveStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 1, unit_cost: 5, movement_date: iso() }), /batch-tracked/);
      inv.issueStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 4, movement_date: iso() });
      assert.equal(q(w, 'SELECT qty FROM stock_balances WHERE batch_id=?', soon).qty, 6, 'earliest expiry used first'); assert.equal(q(w, 'SELECT qty FROM stock_balances WHERE batch_id=?', late).qty, 10);
      inv.setRecall(w.db, soon, true, 'contamination');
      const o = inv.issueStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 5, movement_date: iso() }); assert.equal(o.movement_ids.length, 1);
      assert.equal(q(w, 'SELECT qty FROM stock_balances WHERE batch_id=?', soon).qty, 6, 'recalled batch untouched'); assert.equal(q(w, 'SELECT qty FROM stock_balances WHERE batch_id=?', late).qty, 5);
      assert.throws(() => inv.issueStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 1, movement_date: iso(), batch_id: soon }), /recalled/);
      assert.throws(() => inv.issueStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 6, movement_date: iso() }), /Insufficient stock/);
      inv.setRecall(w.db, soon, false);
      assert.throws(() => inv.issueStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 1, movement_date: iso(31), batch_id: soon }), /expired/, 'batch expires on iso(30)');
      assert.doesNotThrow(() => inv.issueStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 6, movement_date: iso() }));
      consistent(w);
    } finally { await w.close(); }
  });
  await t.test('expired stock cannot be issued to production but can be written off as EXPIRED loss', async () => {
    const { w, wh, actor } = await setup(); try {
      const it = mkItem(w, 'V2', 'VET_MEDICINE', { batch: true, expiry: true });
      inv.receiveStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 10, unit_cost: 5, movement_date: iso(-60), batch_no: 'EXP', expiry_date: iso(-1) , type: 'OPENING' });
      assert.throws(() => inv.issueStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 1, movement_date: iso() }), /expired/);
      const o = inv.issueStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 10, movement_date: iso(), type: 'EXPIRED' });
      assert.equal(o.value, 50); assert.equal(q(w, 'SELECT a.code FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id WHERE journal_id=? AND jl.debit>0', o.journal_id).code, '5900'); consistent(w);
    } finally { await w.close(); }
  });
  await t.test('stock ledger is append-only (database refuses UPDATE and DELETE)', async () => {
    const { w, wh, actor } = await setup(); try {
      const it = mkItem(w, 'F6'); inv.receiveStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 1, unit_cost: 1, movement_date: iso() });
      assert.throws(() => w.db.prepare('UPDATE stock_movements SET qty=99').run(), /append-only/); assert.throws(() => w.db.prepare('DELETE FROM stock_movements').run(), /append-only/);
      assert.throws(() => w.db.prepare('UPDATE stock_balances SET qty=-1').run(), /CHECK/);
    } finally { await w.close(); }
  });
  await t.test('adjustments: small ones auto-post, large ones need a second person; GL stays reconciled', async () => {
    const { w, wh, actor } = await setup(); try {
      const it = mkItem(w, 'F7'); inv.receiveStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 100, unit_cost: 10, movement_date: iso() });
      const small = inv.createAdjustment(w.db, actor, { warehouse_id: wh, reason_type: 'DAMAGE', lines: [{ item_id: it, qty_delta: -2 }] }, true); assert.equal(small.status, 'POSTED');
      assert.equal(q(w, 'SELECT qty FROM stock_balances WHERE item_id=?', it).qty, 98);
      const big = inv.createAdjustment(w.db, actor, { warehouse_id: wh, reason_type: 'COUNT_VARIANCE', lines: [{ item_id: it, qty_delta: -60 }] }, true); assert.equal(big.status, 'PENDING_APPROVAL');
      assert.equal(q(w, 'SELECT qty FROM stock_balances WHERE item_id=?', it).qty, 98, 'pending adjustment does not move stock');
      const other = Number(w.db.prepare("INSERT INTO users(name,username,password_hash,role_id) VALUES('o','o','x',1)").run().lastInsertRowid);
      assert.equal(inv.decideAdjustment(w.db, { id: other, username: 'o' }, big.id, false, 'not justified').status, 'REJECTED'); assert.equal(q(w, 'SELECT qty FROM stock_balances WHERE item_id=?', it).qty, 98);
      const big2 = inv.createAdjustment(w.db, actor, { warehouse_id: wh, reason_type: 'COUNT_VARIANCE', lines: [{ item_id: it, qty_delta: -60 }] }, true);
      inv.decideAdjustment(w.db, { id: other, username: 'o' }, big2.id, true); assert.equal(q(w, 'SELECT qty FROM stock_balances WHERE item_id=?', it).qty, 38);
      const gain = inv.createAdjustment(w.db, actor, { warehouse_id: wh, reason_type: 'FOUND', lines: [{ item_id: it, qty_delta: 1 }] }, true); assert.equal(gain.status, 'POSTED');
      assert.equal(q(w, 'SELECT qty FROM stock_balances WHERE item_id=?', it).qty, 39);
      assert.equal(glInventory(w), q(w, 'SELECT SUM(value) v FROM stock_valuation').v, 'inventory GL equals stock valuation'); consistent(w);
    } finally { await w.close(); }
  });
  await t.test('stocktake variances', async () => {
    const { w, wh, actor } = await setup(); try {
      const it = mkItem(w, 'F8'); const r = inv.receiveStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 20, unit_cost: 1, movement_date: iso() });
      const v = inv.stocktakeVariances(w.db, wh, [{ item_id: it, batch_id: r.batch_id, counted_qty: 18.5 }]); assert.equal(v[0].variance, -1.5);
    } finally { await w.close(); }
  });
});

test('transfers (internal movements, never revenue)', async (t) => {
  const w = await world({ demo: true });
  t.after(() => w.close());
  const f1 = q(w, "SELECT id FROM farms WHERE code='KF-001'").id, f2 = q(w, "SELECT id FROM farms WHERE code='KF-002'").id;
  const wh1 = q(w, "SELECT id FROM locations WHERE farm_id=? AND type='WAREHOUSE'", f1).id, wh2 = q(w, "SELECT id FROM locations WHERE farm_id=? AND type='WAREHOUSE'", f2).id;
  const npk = q(w, "SELECT id FROM items WHERE sku='FER-0001'").id;
  const income = () => q(w, "SELECT COALESCE(SUM(jl.credit-jl.debit),0) s FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id WHERE a.type='INCOME'").s;
  const transit = () => q(w, "SELECT COALESCE(SUM(jl.debit-jl.credit),0) b FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id WHERE a.code='1160'").b;
  const qty = (wh: number) => q(w, 'SELECT COALESCE(SUM(qty),0) s FROM stock_balances WHERE warehouse_id=? AND item_id=?', wh, npk).s;
  const store = await as(w, 'store1'), fm1 = await as(w, 'fm1'), fm2 = await as(w, 'fm2');
  const incomeBefore = income();
  let tid = 0;
  await t.test('inter-farm transfer starts as DRAFT and cannot be dispatched before approval', async () => {
    const c = await store.post('/inventory/transfers', { from_warehouse_id: wh1, to_warehouse_id: wh2, lines: [{ item_id: npk, qty: 10 }] });
    assert.equal(c.status, 201); assert.equal(c.body.status, 'DRAFT'); tid = c.body.id;
    assert.equal((await store.post(`/inventory/transfers/${tid}/dispatch`)).status, 409);
    assert.equal((await store.post(`/inventory/transfers/${tid}/decide`, { approve: true })).status, 403, 'storekeeper lacks inventory.approve');
    assert.equal((await fm2.post(`/inventory/transfers/${tid}/decide`, { approve: true })).status, 403, 'destination-farm manager cannot approve a source-farm release');
  });
  await t.test('approve (other person) -> dispatch moves cost into In Transit; source stock falls', async () => {
    assert.equal((await fm1.post(`/inventory/transfers/${tid}/decide`, { approve: true })).status, 200);
    const s0 = qty(wh1); assert.equal((await store.post(`/inventory/transfers/${tid}/dispatch`)).status, 200);
    assert.equal(qty(wh1), s0 - 10); assert.equal(transit(), 10 * 260 * 100); assert.equal(qty(wh2), 0);
  });
  await t.test('only the receiving farm can receive; receipt clears In Transit, adds destination stock, no income', async () => {
    assert.equal((await store.post(`/inventory/transfers/${tid}/receive`)).status, 403);
    assert.equal((await fm2.post(`/inventory/transfers/${tid}/receive`)).status, 200);
    assert.equal(qty(wh2), 10); assert.equal(transit(), 0); assert.equal(income(), incomeBefore, 'transfer is not a sale');
    const tr = q(w, 'SELECT * FROM stock_transfers WHERE id=?', tid); assert.equal(tr.status, 'RECEIVED'); assert.ok(tr.approved_by && tr.dispatched_by && tr.received_by);
    const mv = qa(w, 'SELECT type, qty, value FROM stock_movements WHERE transfer_id=? ORDER BY id', tid); assert.deepEqual(mv.map(m => m.type), ['TRANSFER_OUT', 'TRANSFER_IN']); assert.equal(mv[0].value, -mv[1].value);
    assert.equal(q(w, 'SELECT value FROM stock_valuation WHERE item_id=? AND warehouse_id=?', npk, wh2).value, 260000);
  });
  await t.test('short receipt: shortage is expensed as inventory loss at destination, books still reconcile', async () => {
    const c = await store.post('/inventory/transfers', { from_warehouse_id: wh1, to_warehouse_id: wh2, lines: [{ item_id: npk, qty: 10 }] }); const id2 = c.body.id;
    await fm1.post(`/inventory/transfers/${id2}/decide`, { approve: true }); await store.post(`/inventory/transfers/${id2}/dispatch`);
    const line = q(w, 'SELECT id FROM stock_transfer_lines WHERE transfer_id=?', id2).id; const lossBefore = q(w, "SELECT COALESCE(SUM(jl.debit-jl.credit),0) s FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id WHERE a.code='5900'").s;
    assert.equal((await fm2.post(`/inventory/transfers/${id2}/receive`, { lines: [{ line_id: line, received_qty: 9 }] })).status, 200);
    assert.equal(q(w, "SELECT COALESCE(SUM(jl.debit-jl.credit),0) s FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id WHERE a.code='5900'").s - lossBefore, 26000);
    assert.equal(transit(), 0); assert.equal(glInventory(w), q(w, 'SELECT SUM(value) v FROM stock_valuation').v);
    assert.equal(q(w, 'SELECT COALESCE(SUM(debit-credit),0) d FROM journal_lines').d, 0);
  });
  await t.test('same-farm warehouse transfer needs no approval and posts no journal', async () => {
    const wh1b = Number(w.db.prepare("INSERT INTO locations(farm_id,type,code,name) VALUES(?,'STORE','STORE-B','Second store')").run(f1).lastInsertRowid);
    const j0 = q(w, 'SELECT COUNT(*) c FROM journals').c;
    const c = await store.post('/inventory/transfers', { from_warehouse_id: wh1, to_warehouse_id: wh1b, lines: [{ item_id: npk, qty: 3 }] }); assert.equal(c.body.status, 'APPROVED');
    assert.equal((await store.post(`/inventory/transfers/${c.body.id}/dispatch`)).status, 200); assert.equal((await store.post(`/inventory/transfers/${c.body.id}/receive`)).status, 200);
    assert.equal(q(w, 'SELECT COUNT(*) c FROM journals').c, j0); assert.equal(q(w, 'SELECT qty FROM stock_valuation WHERE item_id=? AND warehouse_id=?', npk, wh1b).qty, 3);
  });
  await t.test('transfer cannot exceed available stock (nothing moves)', async () => {
    const c = await store.post('/inventory/transfers', { from_warehouse_id: wh1, to_warehouse_id: wh2, lines: [{ item_id: npk, qty: 100000 }] });
    await fm1.post(`/inventory/transfers/${c.body.id}/decide`, { approve: true }); const before = qty(wh1);
    const d = await store.post(`/inventory/transfers/${c.body.id}/dispatch`); assert.equal(d.status, 409); assert.equal(qty(wh1), before); assert.equal(q(w, 'SELECT status FROM stock_transfers WHERE id=?', c.body.id).status, 'APPROVED');
  });
});
