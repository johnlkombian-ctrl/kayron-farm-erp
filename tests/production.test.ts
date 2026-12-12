import test from 'node:test';
import assert from 'node:assert/strict';
import { as, addUser, iso, q, world } from './helpers';

const ids = (w: any) => {
  const f1 = q(w, 'SELECT id FROM farms ORDER BY id LIMIT 1').id, f2 = q(w, 'SELECT id FROM farms ORDER BY id LIMIT 1 OFFSET 1').id;
  return { f1, f2, wh1: q(w, "SELECT id FROM locations WHERE farm_id=? AND type='WAREHOUSE'", f1).id, wh2: q(w, "SELECT id FROM locations WHERE farm_id=? AND type='WAREHOUSE'", f2).id,
    house2: q(w, "SELECT id FROM locations WHERE farm_id=? AND type='POULTRY_HOUSE'", f2).id,
    seed: q(w, "SELECT id FROM items WHERE sku='SEED-0001'").id, npk: q(w, "SELECT id FROM items WHERE sku='FER-0001'").id, layer: q(w, "SELECT id FROM items WHERE sku='FEE-0001'").id,
    vacc: q(w, "SELECT id FROM items WHERE sku='VAC-0001'").id };
};

test('production modules', async (t) => {
  await t.test('existing system roles receive the new permissions', async () => {
    const w = await world({ demo: true }); try {
      const has = (role: string, p: string) => !!q(w, 'SELECT 1 x FROM role_permissions rp JOIN roles r ON r.id=rp.role_id WHERE r.name=? AND rp.permission=?', role, p);
      assert.ok(has('Managing Director', 'crops.write')); assert.ok(has('Poultry Supervisor', 'poultry.write')); assert.ok(has('Veterinary Officer', 'vet.write'));
      assert.ok(has('Auditor', 'livestock.read')); assert.ok(!has('Auditor', 'livestock.write')); assert.ok(!has('Accountant', 'crops.write'));
    } finally { await w.close(); }
  });

  await t.test('crop cycle: inputs come from stock, harvest goes into stock, costs and yield add up', async () => {
    const w = await world({ demo: true }); try {
      const k = ids(w); const md = await as(w, 'md');
      const crop = (await md.post('/crops/catalog', { name: 'Maize', variety: 'Test hybrid', category: 'GRAIN', harvest_unit: 'kg', days_to_maturity: 110 })).body.id;
      const field = (await md.post('/crops/fields', { farm_id: k.f1, code: 'F-T1', name: 'North field', area_hectares: 4 })).body.id;
      assert.equal((await md.post('/crops/cycles', { field_id: field, crop_id: crop, area_hectares: 5 })).status, 400, 'cannot plant more than the field');
      const c = (await md.post('/crops/cycles', { field_id: field, crop_id: crop, area_hectares: 2, planting_date: iso(-30), season: 'Major 2026' })).body;
      const cy = q(w, 'SELECT * FROM crop_cycles WHERE id=?', c.id); assert.equal(cy.expected_harvest_date, iso(80), 'expected harvest from days to maturity');
      const r = await md.post(`/crops/cycles/${c.id}/inputs`, { warehouse_id: k.wh1, item_id: k.npk, qty: 4, movement_date: iso(-20) }); assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal(q(w, 'SELECT related_activity r FROM stock_movements WHERE id=?', r.body.movement_ids[0]).r, 'CROP:' + c.cycle_no);
      assert.equal((await md.post(`/crops/cycles/${c.id}/activities`, { activity_date: iso(-15), type: 'WEEDING', description: 'Hand weeding', labour_hours: 16, other_cost: 300 })).status, 201);
      const grain = Number(w.db.prepare("INSERT INTO items(sku,name,category,unit) VALUES('CRP-T1','Maize grain','HARVESTED_CROP','kg')").run().lastInsertRowid);
      assert.equal((await md.post(`/crops/cycles/${c.id}/harvests`, { harvest_date: iso(-1), qty: 100, item_id: grain })).status, 400, 'item without store refused');
      const h = await md.post(`/crops/cycles/${c.id}/harvests`, { harvest_date: iso(-1), qty: 5000, item_id: grain, warehouse_id: k.wh1, unit_cost: 0 });
      assert.equal(h.status, 201, JSON.stringify(h.body)); assert.equal(q(w, 'SELECT qty FROM stock_valuation WHERE item_id=?', grain).qty, 5000);
      const d = (await md.get(`/crops/cycles/${c.id}`)).body;
      assert.equal(d.status, 'HARVESTING'); assert.equal(d.input_cost, 1040); assert.equal(d.other_cost, 300); assert.equal(d.total_cost, 1340);
      assert.equal(d.yield_per_ha, 2500); assert.equal(d.cost_per_unit, 0.27); assert.equal(d.inputs.length, 1); assert.equal(d.activities.length, 1);
      assert.equal((await md.put(`/crops/cycles/${c.id}`, { field_id: field, crop_id: crop, area_hectares: 2, status: 'CLOSED' })).status, 200);
      assert.equal((await md.post(`/crops/cycles/${c.id}/activities`, { activity_date: iso(), type: 'OTHER', description: 'late' })).status, 409, 'closed cycle locked');
    } finally { await w.close(); }
  });

  await t.test('flock: bird count cannot go negative, metrics and feed cost are computed', async () => {
    const w = await world({ demo: true }); try {
      const k = ids(w); const md = await as(w, 'md');
      const f = (await md.post('/poultry/flocks', { farm_id: k.f2, house_id: k.house2, purpose: 'LAYER', breed: 'Lohmann Brown', placed_date: iso(-140), age_at_placement_days: 1, opening_count: 1000, chick_cost: 9000 })).body;
      assert.equal((await md.post('/poultry/flocks', { farm_id: k.f1, house_id: k.house2, purpose: 'LAYER', placed_date: iso(-1), opening_count: 10 })).status, 400, 'house must be on the same farm');
      for (let i = 7; i >= 1; i--) assert.equal((await md.post(`/poultry/flocks/${f.id}/daily`, { record_date: iso(-i), mortality: 2, feed_kg: 110, eggs_total: 850, eggs_damaged: 10 })).status, 201);
      assert.equal((await md.post(`/poultry/flocks/${f.id}/daily`, { record_date: iso(-1), mortality: 1 })).status, 409, 'one record per day');
      assert.equal((await md.post(`/poultry/flocks/${f.id}/daily`, { record_date: iso(), mortality: 990 })).status, 400, 'more deaths than birds');
      assert.equal((await md.post(`/poultry/flocks/${f.id}/daily`, { record_date: iso(1) })).status, 400, 'no future records');
      const feed = await md.post(`/poultry/flocks/${f.id}/feed`, { warehouse_id: k.wh2, item_id: k.layer, qty: 10, movement_date: iso(-1) }); assert.equal(feed.status, 201, JSON.stringify(feed.body));
      assert.equal((await md.post(`/poultry/flocks/${f.id}/feed`, { warehouse_id: k.wh1, item_id: k.layer, qty: 1, movement_date: iso(-1) })).status, 400, 'feed from another farm refused');
      const d = (await md.get(`/poultry/flocks/${f.id}`)).body;
      assert.equal(d.birds_now, 986); assert.equal(d.mortality_total, 14); assert.equal(d.livability_pct, 98.6); assert.equal(d.eggs_total, 5950);
      assert.equal(d.hen_day_pct_7d, Math.round((5950 / (986 * 7)) * 1000) / 10); assert.ok(d.feed_cost > 0); assert.equal(d.age_weeks, 20); assert.equal(d.chick_cost, 9000);
      assert.equal((await md.post(`/poultry/flocks/${f.id}/close`, { closed_date: iso() })).status, 200);
      assert.equal((await md.post(`/poultry/flocks/${f.id}/daily`, { record_date: iso() })).status, 409, 'closed flock locked');
    } finally { await w.close(); }
  });

  await t.test('farm scope: a farm manager sees and changes only their own farm', async () => {
    const w = await world({ demo: true }); try {
      const k = ids(w); const md = await as(w, 'md'); const fm1 = await as(w, 'fm1');
      const f = (await md.post('/poultry/flocks', { farm_id: k.f2, purpose: 'BROILER', placed_date: iso(-10), opening_count: 500 })).body;
      assert.equal((await fm1.get('/poultry/flocks')).body.length, 0); assert.equal((await fm1.get(`/poultry/flocks/${f.id}`)).status, 403);
      assert.equal((await fm1.post('/poultry/flocks', { farm_id: k.f2, purpose: 'BROILER', placed_date: iso(-1), opening_count: 5 })).status, 403);
      const acc = await as(w, 'accountant'); assert.equal((await acc.get('/poultry/flocks')).status, 403, 'accountant has no poultry access');
    } finally { await w.close(); }
  });

  await t.test('livestock and animal health: parentage rules, medicine from stock and withdrawal hold on sale', async () => {
    const w = await world({ demo: true }); try {
      const k = ids(w); const md = await as(w, 'md');
      const sec = Number(w.db.prepare("INSERT INTO locations(farm_id,type,code,name) VALUES(?,'LIVESTOCK_SECTION','PEN-T','Test goat pen')").run(k.f1).lastInsertRowid);
      const doe = (await md.post('/livestock/animals', { tag_no: 'G-001', farm_id: k.f1, location_id: sec, species: 'GOAT', sex: 'F', birth_date: '2023-02-01' })).body.id;
      const buck = (await md.post('/livestock/animals', { tag_no: 'G-002', farm_id: k.f1, species: 'GOAT', sex: 'M', birth_date: '2022-06-01' })).body.id;
      assert.equal((await md.post('/livestock/animals', { tag_no: 'G-003', farm_id: k.f1, species: 'GOAT', sex: 'F', dam_id: buck })).status, 400, 'dam must be female');
      assert.equal((await md.post('/livestock/animals', { tag_no: 'G-003', farm_id: k.f1, species: 'GOAT', sex: 'F', birth_date: '2020-01-01', dam_id: doe })).status, 400, 'parent born first');
      const kid = await md.post('/livestock/animals', { tag_no: 'G-003', farm_id: k.f1, species: 'GOAT', sex: 'F', birth_date: iso(-30), dam_id: doe, sire_id: buck }); assert.equal(kid.status, 201);
      const br = await md.post('/livestock/breeding', { female_id: doe, male_id: buck, event_type: 'MATING', event_date: iso(-10) }); assert.equal(br.body.expected_due_date, iso(140));
      assert.equal((await md.post(`/livestock/animals/${doe}/weights`, { weigh_date: iso(), weight_kg: 38.5 })).status, 201);
      w.db.prepare('UPDATE items SET withdrawal_days=14 WHERE id=?').run(k.vacc);
      const tr = await md.post('/vet/treatments', { subject_type: 'ANIMAL', animal_id: doe, kind: 'TREATMENT', treat_date: iso(), item_id: k.vacc, warehouse_id: k.wh1, qty: 1 });
      assert.equal(tr.status, 201, JSON.stringify(tr.body)); assert.equal(tr.body.withdrawal_until, iso(14));
      assert.equal(q(w, 'SELECT related_activity r FROM stock_movements WHERE id=?', tr.body.movement_id).r, 'ANIMAL:G-001');
      assert.equal((await md.get('/vet/withdrawals')).body.length, 1);
      const sale = await md.post(`/livestock/animals/${doe}/exit`, { status: 'SOLD', exit_date: iso(1) }); assert.equal(sale.status, 409); assert.equal(sale.body.code, 'WITHDRAWAL_HOLD');
      assert.equal((await md.post(`/livestock/animals/${doe}/exit`, { status: 'SOLD', exit_date: iso(15) })).status, 200, 'allowed after the withdrawal period');
      const hc = await md.post('/vet/cases', { subject_type: 'ANIMAL', animal_id: buck, opened_date: iso(), symptoms: 'Coughing', quarantined: true }); assert.equal(hc.status, 201);
      const plan = (await md.post('/vet/vaccinations', { subject_type: 'ANIMAL', animal_id: buck, vaccine: 'PPR', due_date: iso(-2) })).body.id;
      assert.equal((await md.get('/production/summary')).body.vet.overdue_vaccinations, 1);
      assert.equal((await md.post('/vet/treatments', { subject_type: 'ANIMAL', animal_id: buck, kind: 'VACCINATION', treat_date: iso(), plan_id: plan })).status, 201);
      assert.equal(q(w, 'SELECT status FROM vaccination_plans WHERE id=?', plan).status, 'DONE');
      const vo = addUser(w, 'vet1', 'Veterinary Officer', 'Passw0rd-test1', [k.f1]); void vo; const vet = await as(w, 'vet1', 'Passw0rd-test1');
      assert.equal((await vet.get('/vet/cases')).body.length, 1); assert.equal((await vet.post('/livestock/animals', { tag_no: 'X', farm_id: k.f1, species: 'GOAT', sex: 'M' })).status, 403);
    } finally { await w.close(); }
  });
});
