import test from 'node:test';
import assert from 'node:assert/strict';
import { as, iso, q, qa, world } from './helpers';
import { setWeatherHttp, polygonHectares } from '../src/server/routes/weather';
import { setAiCall } from '../src/server/routes/insights';

test('weather, reports, AI assistant and field app', async (t) => {
  await t.test('weather: gauge readings, provider off by default, forecast with spray advice, manual beats estimate', async () => {
    const w = await world({ demo: true }); try {
      const md = await as(w, 'md'); const fm1 = await as(w, 'fm1'); const f1 = q(w, 'SELECT id FROM farms ORDER BY id LIMIT 1').id;
      assert.equal((await fm1.post('/weather/readings', { farm_id: f1, reading_date: iso(-1), rain_mm: 12.5 })).status, 201);
      assert.equal((await fm1.post('/weather/readings', { farm_id: f1, reading_date: iso(-1), rain_mm: 3 })).body.code, 'DUPLICATE');
      assert.equal((await fm1.post('/weather/readings', { farm_id: f1, reading_date: iso(1), rain_mm: 3 })).status, 400);
      const off = await fm1.post('/weather/refresh', { farm_id: f1 }); assert.equal(off.body.code, 'WEATHER_OFF');
      assert.equal((await fm1.put('/weather/settings', { enabled: true, provider: 'OPEN_METEO' })).status, 403, 'only administrators switch it on');
      assert.equal((await md.put('/weather/settings', { enabled: true, provider: 'OPEN_METEO', spray_wind_limit_kmh: 15, spray_rain_limit_mm: 2 })).status, 200);
      assert.equal((await fm1.post('/weather/refresh', { farm_id: f1 })).status, 400, 'farm needs GPS first');
      w.db.prepare('UPDATE farms SET latitude=9.62, longitude=0.31 WHERE id=?').run(f1);
      let asked = ''; setWeatherHttp(async (url) => { asked = url; return { daily: { time: [iso(-1), iso(0), iso(1), iso(2)], precipitation_sum: [4, 0, 8, 0.5], precipitation_probability_max: [90, 10, 80, 20],
        temperature_2m_min: [22, 23, 22, 21], temperature_2m_max: [33, 35, 31, 34], wind_speed_10m_max: [10, 9, 12, 22] } }; });
      assert.equal((await fm1.post('/weather/refresh', { farm_id: f1 })).status, 200); assert.match(asked, /latitude=9.62&longitude=0.31/);
      const o = (await fm1.get(`/weather/overview?farm_id=${f1}`)).body;
      assert.deepEqual(o.forecast.map((x: any) => x.spray_ok), [true, false, false]); assert.match(o.forecast[2].spray_note, /wind up to 22/);
      assert.equal(o.recent.find((x: any) => x.d === iso(-1)).rain, 12.5, 'gauge reading wins over the provider estimate'); assert.equal(o.rain_7d, 12.5);
      setWeatherHttp(async () => { throw new Error('offline'); });
      assert.equal((await fm1.post('/weather/refresh', { farm_id: f1 })).body.code, 'WEATHER_UNREACHABLE');
      const fm2 = await as(w, 'fm2'); assert.equal((await fm2.get(`/weather/overview?farm_id=${f1}`)).status, 403, 'other farm');
    } finally { await w.close(); }
  });

  await t.test('water, irrigation, soil tests and GPS field boundaries', async () => {
    const w = await world({ demo: true }); try {
      const fm1 = await as(w, 'fm1'); const f1 = q(w, 'SELECT id FROM farms ORDER BY id LIMIT 1').id; const field = q(w, "SELECT id FROM fields WHERE code='F-01'").id;
      const src = (await fm1.post('/water/sources', { farm_id: f1, name: 'Borehole 2', type: 'BOREHOLE', has_meter: true })).body.id;
      assert.equal((await fm1.post(`/water/sources/${src}/readings`, { reading_date: iso(-4), meter_m3: 1000 })).status, 201);
      assert.equal((await fm1.post(`/water/sources/${src}/readings`, { reading_date: iso(-2), meter_m3: 1030 })).status, 201);
      assert.equal((await fm1.post(`/water/sources/${src}/readings`, { reading_date: iso(-1), meter_m3: 900 })).status, 400, 'meter cannot go backwards');
      assert.equal((await fm1.get('/water/sources')).body.find((x: any) => x.id === src).avg_m3_per_day, 15);
      const ir = await fm1.post('/water/irrigation', { field_id: field, event_date: iso(), method: 'DRIP', hours: 3, volume_m3: 12, source_id: src }); assert.equal(ir.status, 201);
      assert.ok(ir.body.cycle_id, 'linked to the active crop cycle');
      assert.equal((await fm1.post('/soil/tests', { field_id: field, sample_date: iso(-30), ph: 5.8, organic_matter_pct: 1.4, lab: 'CSIR-SARI' })).status, 201);
      assert.equal((await fm1.post('/soil/tests', { field_id: field, sample_date: iso(-30), ph: 15 })).status, 400);
      // A 100 m x 100 m square near Saboba is one hectare.
      const dLat = 100 / 111195, dLng = 100 / (111195 * Math.cos(9.62 * Math.PI / 180));
      const sq: [number, number][] = [[9.62, 0.31], [9.62 + dLat, 0.31], [9.62 + dLat, 0.31 + dLng], [9.62, 0.31 + dLng]];
      assert.ok(Math.abs(polygonHectares(sq) - 1) < 0.005);
      const bd = await fm1.put(`/crops/fields/${field}/boundary`, { points: sq }); assert.equal(bd.status, 200); assert.equal(bd.body.gps_area_ha, 1); assert.equal(bd.body.difference_pct, -83.3);
      assert.equal(q(w, 'SELECT area_hectares a FROM fields WHERE id=?', field).a, 6, 'recorded area unchanged unless asked');
      assert.equal((await fm1.put(`/crops/fields/${field}/boundary`, { points: [[9.62, 0.31], [9.62, 0.31], [9.62, 0.31]] })).status, 400);
      const cyc = q(w, "SELECT id FROM crop_cycles WHERE status='ACTIVE' LIMIT 1").id;
      assert.equal((await fm1.post(`/crops/cycles/${cyc}/activities`, { activity_date: iso(), type: 'SCOUTING', description: 'Fall armyworm check', latitude: 9.6201, longitude: 0.3102, gps_accuracy_m: 6 })).status, 201);
      assert.equal(q(w, "SELECT latitude FROM crop_activities WHERE description='Fall armyworm check'").latitude, 9.6201);
    } finally { await w.close(); }
  });

  await t.test('field app: replaying an offline capture with the same Idempotency-Key does it once', async () => {
    const w = await world({ demo: true }); try {
      const fm1 = await as(w, 'fm1'); const f1 = q(w, 'SELECT id FROM farms ORDER BY id LIMIT 1').id; const key = 'abc12345-offline-1';
      const a = await fm1.req('POST', '/weather/readings', { farm_id: f1, reading_date: iso(-3), rain_mm: 7 }, { 'idempotency-key': key });
      const b = await fm1.req('POST', '/weather/readings', { farm_id: f1, reading_date: iso(-3), rain_mm: 7 }, { 'idempotency-key': key });
      assert.equal(a.status, 201); assert.equal(b.status, 201); assert.deepEqual(a.body, b.body); assert.equal(b.headers.get('idempotent-replay'), 'true');
      assert.equal(qa(w, "SELECT * FROM weather_readings WHERE source='MANUAL' AND farm_id=? AND reading_date=?", f1, iso(-3)).length, 1);
      assert.equal((await fm1.req('POST', '/weather/readings', { farm_id: f1, reading_date: iso(-4), rain_mm: 1 }, { 'idempotency-key': 'abc12345-offline-2' })).status, 201);
      const md = await as(w, 'md'); assert.equal((await md.req('POST', '/weather/readings', { farm_id: f1, reading_date: iso(-5), rain_mm: 1 }, { 'idempotency-key': key })).status, 201, 'keys are per user');
      const fl = q(w, "SELECT id FROM fields WHERE code='F-01'").id;
      assert.equal((await fm1.req('POST', '/soil/tests', { field_id: fl, sample_date: iso() }, { 'idempotency-key': key })).body.code, 'IDEMPOTENCY_MISMATCH');
    } finally { await w.close(); }
  });

  await t.test('reports: enterprise results, sales, purchases, equipment', async () => {
    const w = await world({ demo: true }); try {
      const md = await as(w, 'md'); const fm1 = await as(w, 'fm1');
      const ent = (await md.get(`/bi/enterprise?from=${iso(-60)}&to=${iso()}`)).body;
      const total = (code: string) => q(w, `SELECT COALESCE(SUM(jl.credit)-SUM(jl.debit),0) n FROM journal_lines jl JOIN journals j ON j.id=jl.journal_id JOIN accounts a ON a.id=jl.account_id WHERE a.type=? AND j.status IN ('POSTED','REVERSED') AND j.journal_date BETWEEN ? AND ?`, code, iso(-60), iso()).n;
      assert.equal(Math.round(ent.enterprises.reduce((a: number, e: any) => a + e.income, 0) * 100), total('INCOME'), 'enterprise income adds up to the ledger');
      assert.equal(Math.round(ent.enterprises.reduce((a: number, e: any) => a + e.expenses, 0) * 100), -total('EXPENSE'));
      const sales = (await md.get(`/bi/sales?from=${iso(-60)}&to=${iso()}`)).body; assert.equal(sales.total, 9000); assert.equal(sales.by_customer[0].name, 'Aminu Grains Ltd');
      assert.equal((await md.get(`/bi/purchases?from=${iso(-60)}&to=${iso()}`)).body.by_supplier[0].amount, 1200);
      const eq = (await md.get(`/bi/equipment?from=${iso(-30)}&to=${iso()}`)).body.assets.find((x: any) => x.name === 'Massey Ferguson tractor'); assert.equal(eq.fuel_litres, 60); assert.equal(eq.fuel_cost, 870);
      assert.equal((await fm1.get('/bi/enterprise')).status, 200, 'farm manager sees own farm results');
      const auditor = await as(w, 'auditor'); assert.equal((await auditor.get('/bi/sales')).status, 200);
    } finally { await w.close(); }
  });

  await t.test('AI assistant: off until configured; answers from permitted data only; logged', async () => {
    const w = await world({ demo: true }); const save = { ...process.env }; try {
      const md = await as(w, 'md'); const fm2 = await as(w, 'fm2'); delete process.env.AI_PROVIDER; delete process.env.AI_API_KEY;
      assert.equal((await md.get('/ai/status')).body.enabled, false);
      assert.equal((await md.post('/ai/ask', { question: 'How many birds do we have?' })).body.code, 'AI_OFF');
      process.env.AI_PROVIDER = 'anthropic'; process.env.AI_API_KEY = 'test-key-not-real';
      let seen: any = null; setAiCall(async (p) => { seen = p; return 'You have 798 birds in FL-000001.'; });
      const a = await md.post('/ai/ask', { question: 'How many birds do we have?' }); assert.equal(a.status, 200, JSON.stringify(a.body)); assert.match(a.body.answer, /798/);
      assert.equal(seen.provider, 'anthropic'); assert.match(seen.system, /FL-000001/); assert.match(seen.system, /Aminu Grains/);
      assert.equal((await fm2.post('/ai/ask', { question: 'Who owes us money?' })).status, 200);
      assert.doesNotMatch(seen.system, /Aminu Grains/, 'farm 1 invoices are not sent for a farm 2 manager'); assert.doesNotMatch(seen.system, /CC-000001/); assert.match(seen.system, /FL-000001/);
      const store = await as(w, 'store1'); assert.equal((await store.post('/ai/ask', { question: 'Hello there' })).status, 403);
      setAiCall(async () => { throw new Error('quota exceeded'); }); const bad = await md.post('/ai/ask', { question: 'Cash position?' }); assert.equal(bad.body.code, 'AI_ERROR');
      assert.equal(qa(w, 'SELECT * FROM ai_log').length, 3); assert.equal(qa(w, 'SELECT * FROM ai_log WHERE ok=0').length, 1);
      assert.doesNotMatch(JSON.stringify(qa(w, 'SELECT * FROM ai_log')), /test-key-not-real/, 'the key is never stored');
    } finally { process.env = save; await w.close(); }
  });
  await t.test('budgets vs actual, and bank reconciliation that must balance', async () => {
    const w = await world({ demo: true }); try {
      const acc = await as(w, 'accountant'); const fm1 = await as(w, 'fm1'); const yr = Number(iso().slice(0, 4)); const m = Number(iso().slice(5, 7));
      const months = Array.from({ length: 12 }, () => 1000);
      assert.equal((await fm1.put('/accounting/budgets', { year: yr, lines: [{ account_code: '5300', months }] })).status, 403);
      assert.equal((await acc.put('/accounting/budgets', { year: yr, lines: [{ account_code: '1010', months }] })).status, 400, 'only income and expense accounts');
      assert.equal((await acc.put('/accounting/budgets', { year: yr, lines: [{ account_code: '5300', months }, { account_code: '4000', months: months.map(x => x * 20) }] })).status, 200);
      assert.equal((await acc.put('/accounting/budgets', { year: yr, lines: [{ account_code: '5300', months: months.map(x => x * 2) }] })).status, 200, 'saving again replaces');
      const b = (await acc.get(`/accounting/budgets?year=${yr}`)).body; const wages = b.rows.find((x: any) => x.code === '5300');
      assert.equal(wages.budget_year, 24000); assert.equal(wages.budget_to_date, 2000 * m);
      const actual = q(w, `SELECT COALESCE(SUM(jl.debit)-SUM(jl.credit),0) n FROM journal_lines jl JOIN journals j ON j.id=jl.journal_id JOIN accounts a ON a.id=jl.account_id WHERE a.code='5300' AND j.status IN ('POSTED','REVERSED') AND substr(j.journal_date,1,4)=?`, String(yr)).n / 100;
      assert.equal(wages.actual_to_date, actual); assert.equal(wages.variance_to_date, Math.round((2000 * m - actual) * 100) / 100);
      // Mobile money wallet: reconcile to the statement
      const book = q(w, `SELECT COALESCE(SUM(jl.debit)-SUM(jl.credit),0) n FROM journal_lines jl JOIN journals j ON j.id=jl.journal_id JOIN accounts a ON a.id=jl.account_id WHERE a.code='1020' AND j.status IN ('POSTED','REVERSED') AND j.journal_date<=?`, iso()).n / 100;
      const st = await acc.post('/accounting/reconciliations', { account_code: '1020', statement_date: iso(), closing_balance: book }); assert.equal(st.status, 201, JSON.stringify(st.body));
      assert.equal((await fm1.get(`/accounting/reconciliations/${st.body.id}`)).status, 403);
      let d = (await acc.get(`/accounting/reconciliations/${st.body.id}`)).body; assert.equal(d.book_balance, book); assert.equal(d.difference, book);
      assert.equal((await acc.post(`/accounting/reconciliations/${st.body.id}/finish`, {})).body.code, 'NOT_BALANCED');
      d = (await acc.post(`/accounting/reconciliations/${st.body.id}/tick`, { line_ids: d.lines.map((l: any) => l.id), cleared: true })).body; assert.equal(d.difference, 0);
      assert.equal((await acc.post(`/accounting/reconciliations/${st.body.id}/finish`, {})).status, 200);
      assert.equal((await acc.post('/accounting/reconciliations', { account_code: '1020', statement_date: iso(-1), closing_balance: 0 })).status, 400, 'already reconciled to that date');
      assert.equal((await acc.post('/accounting/reconciliations', { account_code: '4000', statement_date: iso(), closing_balance: 0 })).status, 400);
    } finally { await w.close(); }
  });
});
