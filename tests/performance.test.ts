import test from 'node:test';
import assert from 'node:assert/strict';
import { as, iso, q, world } from './helpers';
import * as inv from '../src/server/services/inventory';

test('performance and volume (single-farm local deployment sizing)', async (t) => {
  const w = await world({ demo: true }); t.after(() => w.close());
  const wh = q(w, "SELECT id FROM locations WHERE type='WAREHOUSE' ORDER BY id LIMIT 1").id; const actor = { id: q(w, "SELECT id FROM users WHERE username='store1'").id, username: 'store1' };
  const it = Number(w.db.prepare("INSERT INTO items(sku,name,category,unit) VALUES('PERF','Perf item','POULTRY_FEED','kg')").run().lastInsertRowid);
  await t.test('1,000 receipts + 1,000 issues post with balanced books in under 30 s', () => {
    const t0 = Date.now(); w.db.transaction(() => { for (let i = 0; i < 1000; i++) { inv.receiveStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 10, unit_cost: 1 + (i % 7) / 10, movement_date: iso() }); inv.issueStock(w.db, actor, { warehouse_id: wh, item_id: it, qty: 7, movement_date: iso() }); } })();
    const ms = Date.now() - t0; console.log(`      [perf] 2000 stock postings with journals: ${ms} ms`); assert.ok(ms < 30000);
    assert.equal(q(w, 'SELECT SUM(debit)-SUM(credit) d FROM journal_lines').d, 0); assert.equal(q(w, 'SELECT qty FROM stock_valuation WHERE item_id=?', it).qty, 3000);
  });
  await t.test('reports over thousands of journal lines respond quickly', async () => {
    const c = await as(w, 'accountant'); const t0 = Date.now(); const tb = await c.get('/accounting/reports/trial-balance'); const is = await c.get('/accounting/reports/income-statement'); const d = await as(w, 'md'); const dash = await d.get('/dashboard');
    const ms = Date.now() - t0; console.log(`      [perf] TB + income statement + dashboard: ${ms} ms`); assert.equal(tb.status, 200); assert.equal(is.status, 200); assert.equal(dash.status, 200); assert.ok(ms < 3000);
  });
  await t.test('ledger and stock listings are bounded (no unbounded result sets)', async () => {
    const c = await as(w, 'md'); const l = await c.get('/inventory/ledger?limit=1000'); assert.ok(l.body.length <= 1000); assert.equal((await c.get('/inventory/ledger?limit=999999')).status, 400);
  });
});
