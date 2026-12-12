import { Router, Request } from 'express';
import { z } from 'zod';
import { DB } from '../db';
import { audit, ctxOf } from '../audit';
import { bad, conflict, forbidden, notFound } from '../errors';
import { dateStr, id, parse, w } from '../http';
import { assertFarm, farmSql, requirePerm } from '../security';
import { fromMinor, nextSeq, toMinor, today } from '../money';
import * as inv from '../services/inventory';

/* Production modules: crops (R2), poultry (R3), livestock (R4), animal health (R5).
   Stock used in production goes through the inventory engine, tagged with related_activity = '<KIND>:<number>',
   so input costs always come from the real stock ledger. */

const s = (max = 200) => z.string().trim().max(max).nullish().transform(v => (v ? v : null));
const n0 = z.number().min(0);
const actor = (req: Request) => ({ id: req.user!.id, username: req.user!.username });
const need = (req: Request, ...perms: string[]) => { for (const p of perms) if (!req.user!.permissions.has(p)) throw forbidden(`Requires permission: ${p}`); };
const ccId = (db: DB, code: string) => (db.prepare('SELECT id FROM cost_centres WHERE code=?').get(code) as any)?.id ?? null;
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
/** Total cost (cedis) of stock issued against an activity key, net of anything returned. */
const stockCost = (db: DB, key: string) => fromMinor(-(db.prepare("SELECT COALESCE(SUM(value),0) v FROM stock_movements WHERE related_activity=? AND type IN ('ISSUE','RETURN_IN')").get(key) as any).v);
const farmOfLocation = (db: DB, lid: number | null | undefined) => (lid ? (db.prepare('SELECT farm_id FROM locations WHERE id=?').get(lid) as any)?.farm_id : null);
function checkLoc(db: DB, lid: number | null | undefined, farmId: number, types?: string[]) {
  if (!lid) return;
  const l = db.prepare('SELECT * FROM locations WHERE id=?').get(lid) as any;
  if (!l) throw bad('Unknown location.');
  if (l.farm_id !== farmId) throw bad('That location belongs to another farm.');
  if (types && !types.includes(l.type)) throw bad(`Location must be one of: ${types.join(', ')}.`);
}
const issueBody = z.object({ warehouse_id: z.number().int(), item_id: z.number().int(), qty: z.number().positive(), movement_date: dateStr, batch_id: z.number().int().nullish(), notes: s(300) });

export function productionRoutes(db: DB) {
  const r = Router();
  const issueFor = (req: Request, farmId: number, key: string, cc: string, b: z.infer<typeof issueBody>, cost_account_code?: string) => {
    need(req, 'inventory.issue');
    const wf = farmOfLocation(db, b.warehouse_id); if (!wf) throw bad('Unknown warehouse.'); assertFarm(req.user!, wf);
    if (wf !== farmId) throw bad('Issue from a store on the same farm.');
    return inv.issueStock(db, actor(req), { warehouse_id: b.warehouse_id, item_id: b.item_id, qty: b.qty, movement_date: b.movement_date, batch_id: b.batch_id ?? null,
      related_activity: key, cost_centre_id: ccId(db, cc), notes: b.notes ?? null, reference: key, ...(cost_account_code ? { cost_account_code } : {}) });
  };
  const inputsOf = (key: string) => db.prepare(`SELECT m.id, m.movement_no, m.movement_date, m.type, -m.qty qty, -m.value value, i.sku, i.name item_name, i.unit, l.name warehouse_name
    FROM stock_movements m JOIN items i ON i.id=m.item_id JOIN locations l ON l.id=m.warehouse_id WHERE m.related_activity=? AND m.type='ISSUE' ORDER BY m.id DESC`).all(key)
    .map((m: any) => ({ ...m, value: fromMinor(m.value) }));

  // ======================= CROPS =======================
  const cropBody = z.object({ name: z.string().trim().min(2).max(80), variety: s(80), category: z.enum(['GRAIN', 'LEGUME', 'VEGETABLE', 'FRUIT', 'TUBER', 'CASH_CROP', 'FODDER', 'OTHER']).default('GRAIN'),
    harvest_unit: z.string().trim().min(1).max(20).default('kg'), days_to_maturity: z.number().int().positive().nullish(), active: z.boolean().default(true), notes: s(300) });
  r.get('/crops/catalog', requirePerm('crops.read'), w((_req, res) => res.json(db.prepare('SELECT * FROM crops ORDER BY active DESC, name, variety').all())));
  r.post('/crops/catalog', requirePerm('crops.write'), w((req, res) => {
    const b = parse(cropBody, req.body);
    const cid = Number(db.prepare('INSERT INTO crops(name,variety,category,harvest_unit,days_to_maturity,active,notes) VALUES(?,?,?,?,?,?,?)').run(b.name, b.variety, b.category, b.harvest_unit, b.days_to_maturity ?? null, +b.active, b.notes).lastInsertRowid);
    audit(db, ctxOf(req), 'CREATE', 'crops', cid, { after: b }); res.status(201).json({ id: cid });
  }));
  r.put('/crops/catalog/:id', requirePerm('crops.write'), w((req, res) => {
    const cid = id(req); const b = parse(cropBody, req.body); const before = db.prepare('SELECT * FROM crops WHERE id=?').get(cid); if (!before) throw notFound();
    db.prepare('UPDATE crops SET name=?,variety=?,category=?,harvest_unit=?,days_to_maturity=?,active=?,notes=? WHERE id=?').run(b.name, b.variety, b.category, b.harvest_unit, b.days_to_maturity ?? null, +b.active, b.notes, cid);
    audit(db, ctxOf(req), 'UPDATE', 'crops', cid, { before, after: b }); res.json({ ok: true });
  }));

  const fieldBody = z.object({ farm_id: z.number().int(), code: z.string().trim().min(1).max(30), name: z.string().trim().min(2).max(120), area_hectares: z.number().positive(),
    soil_type: s(80), irrigation: s(80), latitude: z.number().min(-90).max(90).nullish(), longitude: z.number().min(-180).max(180).nullish(), active: z.boolean().default(true), notes: s(300) });
  r.get('/crops/fields', requirePerm('crops.read'), w((req, res) => {
    const q = parse(z.object({ farm_id: z.coerce.number().int().optional() }), req.query);
    res.json(db.prepare(`SELECT fl.*, f.name farm_name,
        (SELECT c.name || COALESCE(' (' || c.variety || ')','') FROM crop_cycles cc JOIN crops c ON c.id=cc.crop_id WHERE cc.field_id=fl.id AND cc.status IN ('PLANNED','ACTIVE','HARVESTING') ORDER BY cc.id DESC LIMIT 1) current_crop,
        (SELECT COUNT(*) FROM crop_cycles cc WHERE cc.field_id=fl.id) cycles
      FROM fields fl JOIN farms f ON f.id=fl.farm_id WHERE ${farmSql(req.user!, 'fl.farm_id')} ${q.farm_id ? 'AND fl.farm_id=' + q.farm_id : ''} ORDER BY f.name, fl.code`).all());
  }));
  r.post('/crops/fields', requirePerm('crops.write'), w((req, res) => {
    const b = parse(fieldBody, req.body); assertFarm(req.user!, b.farm_id);
    const fid = Number(db.prepare('INSERT INTO fields(farm_id,code,name,area_hectares,soil_type,irrigation,latitude,longitude,active,notes) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(b.farm_id, b.code, b.name, b.area_hectares, b.soil_type, b.irrigation, b.latitude ?? null, b.longitude ?? null, +b.active, b.notes).lastInsertRowid);
    audit(db, ctxOf(req), 'CREATE', 'fields', fid, { farmId: b.farm_id, after: b }); res.status(201).json({ id: fid });
  }));
  r.put('/crops/fields/:id', requirePerm('crops.write'), w((req, res) => {
    const fid = id(req); const b = parse(fieldBody, req.body); const before = db.prepare('SELECT * FROM fields WHERE id=?').get(fid) as any; if (!before) throw notFound();
    assertFarm(req.user!, before.farm_id); if (before.farm_id !== b.farm_id) throw bad('A field cannot be moved to another farm.');
    db.prepare('UPDATE fields SET code=?,name=?,area_hectares=?,soil_type=?,irrigation=?,latitude=?,longitude=?,active=?,notes=? WHERE id=?')
      .run(b.code, b.name, b.area_hectares, b.soil_type, b.irrigation, b.latitude ?? null, b.longitude ?? null, +b.active, b.notes, fid);
    audit(db, ctxOf(req), 'UPDATE', 'fields', fid, { farmId: b.farm_id, before, after: b }); res.json({ ok: true });
  }));

  const cycleMetrics = (c: any) => {
    const key = 'CROP:' + c.cycle_no;
    const input_cost = stockCost(db, key);
    const a = db.prepare('SELECT COALESCE(SUM(other_cost),0) oc, COALESCE(SUM(labour_hours),0) lh, COUNT(*) n FROM crop_activities WHERE cycle_id=?').get(c.id) as any;
    const h = db.prepare('SELECT COALESCE(SUM(qty),0) q, MAX(harvest_date) last FROM crop_harvests WHERE cycle_id=?').get(c.id) as any;
    const total_cost = Math.round((input_cost + fromMinor(a.oc)) * 100) / 100;
    return { ...c, input_cost, other_cost: fromMinor(a.oc), labour_hours: a.lh, activities: a.n, total_cost, harvested_qty: h.q, last_harvest: h.last,
      yield_per_ha: h.q ? Math.round((h.q / c.area_hectares) * 100) / 100 : 0, cost_per_ha: Math.round((total_cost / c.area_hectares) * 100) / 100,
      cost_per_unit: h.q ? Math.round((total_cost / h.q) * 100) / 100 : null, days_since_planting: c.planting_date ? daysBetween(c.planting_date, today()) : null };
  };
  const cycleSql = `SELECT cc.*, f.name farm_name, fl.code field_code, fl.name field_name, c.name crop_name, c.variety, c.harvest_unit
    FROM crop_cycles cc JOIN farms f ON f.id=cc.farm_id JOIN fields fl ON fl.id=cc.field_id JOIN crops c ON c.id=cc.crop_id`;
  r.get('/crops/cycles', requirePerm('crops.read'), w((req, res) => {
    const q = parse(z.object({ farm_id: z.coerce.number().int().optional(), status: z.enum(['OPEN', 'PLANNED', 'ACTIVE', 'HARVESTING', 'CLOSED', 'FAILED']).optional() }), req.query);
    const st = q.status === 'OPEN' ? "AND cc.status IN ('PLANNED','ACTIVE','HARVESTING')" : q.status ? `AND cc.status='${q.status}'` : '';
    res.json((db.prepare(`${cycleSql} WHERE ${farmSql(req.user!, 'cc.farm_id')} ${q.farm_id ? 'AND cc.farm_id=' + q.farm_id : ''} ${st} ORDER BY cc.id DESC`).all() as any[]).map(cycleMetrics));
  }));
  const cycleOf = (req: Request) => { const c = db.prepare(`${cycleSql} WHERE cc.id=?`).get(id(req)) as any; if (!c) throw notFound('Crop cycle not found.'); assertFarm(req.user!, c.farm_id); return c; };
  r.get('/crops/cycles/:id', requirePerm('crops.read'), w((req, res) => {
    const c = cycleOf(req);
    res.json({ ...cycleMetrics(c), activities: db.prepare('SELECT a.*, u.name user_name FROM crop_activities a LEFT JOIN users u ON u.id=a.user_id WHERE cycle_id=? ORDER BY activity_date DESC, a.id DESC').all(c.id).map((a: any) => ({ ...a, other_cost: fromMinor(a.other_cost) })),
      harvests: db.prepare('SELECT h.*, i.name item_name, l.name warehouse_name FROM crop_harvests h LEFT JOIN items i ON i.id=h.item_id LEFT JOIN locations l ON l.id=h.warehouse_id WHERE cycle_id=? ORDER BY harvest_date DESC, h.id DESC').all(c.id),
      inputs: inputsOf('CROP:' + c.cycle_no) });
  }));
  const cycleBody = z.object({ field_id: z.number().int(), crop_id: z.number().int(), season: s(60), area_hectares: z.number().positive(), planting_date: dateStr.nullish(),
    expected_harvest_date: dateStr.nullish(), target_yield_per_ha: n0.nullish(), status: z.enum(['PLANNED', 'ACTIVE', 'HARVESTING', 'CLOSED', 'FAILED']).default('PLANNED'), notes: s(500) });
  const checkCycle = (b: z.infer<typeof cycleBody>, req: Request) => {
    const f = db.prepare('SELECT * FROM fields WHERE id=?').get(b.field_id) as any; if (!f) throw bad('Unknown field.'); assertFarm(req.user!, f.farm_id);
    if (!db.prepare('SELECT 1 FROM crops WHERE id=?').get(b.crop_id)) throw bad('Unknown crop.');
    if (b.area_hectares > f.area_hectares + 1e-9) throw bad(`Planted area (${b.area_hectares} ha) is larger than the field (${f.area_hectares} ha).`);
    if (b.planting_date && b.expected_harvest_date && b.expected_harvest_date < b.planting_date) throw bad('Expected harvest is before planting.');
    return f;
  };
  r.post('/crops/cycles', requirePerm('crops.write'), w((req, res) => {
    const b = parse(cycleBody, req.body); const f = checkCycle(b, req);
    const crop = db.prepare('SELECT * FROM crops WHERE id=?').get(b.crop_id) as any;
    const expected = b.expected_harvest_date ?? (b.planting_date && crop.days_to_maturity ? addDays(b.planting_date, crop.days_to_maturity) : null);
    const out = db.transaction(() => {
      const no = nextSeq(db, 'crop_cycle', 'CC');
      const cid = Number(db.prepare('INSERT INTO crop_cycles(cycle_no,farm_id,field_id,crop_id,season,area_hectares,planting_date,expected_harvest_date,target_yield_per_ha,status,notes,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(no, f.farm_id, b.field_id, b.crop_id, b.season, b.area_hectares, b.planting_date ?? null, expected, b.target_yield_per_ha ?? null, b.status, b.notes, req.user!.id).lastInsertRowid);
      audit(db, ctxOf(req), 'CREATE', 'crop_cycles', cid, { farmId: f.farm_id, after: b }); return { id: cid, cycle_no: no };
    })();
    res.status(201).json(out);
  }));
  r.put('/crops/cycles/:id', requirePerm('crops.write'), w((req, res) => {
    const c = cycleOf(req); const b = parse(cycleBody, req.body); const f = checkCycle(b, req);
    if (f.farm_id !== c.farm_id) throw bad('A crop cycle cannot move to another farm.');
    const closed = ['CLOSED', 'FAILED'].includes(b.status) ? (c.closed_date || today()) : null;
    db.prepare('UPDATE crop_cycles SET field_id=?,crop_id=?,season=?,area_hectares=?,planting_date=?,expected_harvest_date=?,target_yield_per_ha=?,status=?,closed_date=?,notes=? WHERE id=?')
      .run(b.field_id, b.crop_id, b.season, b.area_hectares, b.planting_date ?? null, b.expected_harvest_date ?? null, b.target_yield_per_ha ?? null, b.status, closed, b.notes, c.id);
    audit(db, ctxOf(req), 'UPDATE', 'crop_cycles', c.id, { farmId: c.farm_id, before: c, after: b }); res.json({ ok: true });
  }));
  const openCycle = (c: any) => { if (['CLOSED', 'FAILED'].includes(c.status)) throw conflict(`Crop cycle ${c.cycle_no} is ${c.status.toLowerCase()}. Reopen it before adding records.`); };
  r.post('/crops/cycles/:id/activities', requirePerm('crops.write'), w((req, res) => {
    const c = cycleOf(req); openCycle(c);
    const b = parse(z.object({ activity_date: dateStr, type: z.enum(['LAND_PREPARATION', 'PLANTING', 'GERMINATION_CHECK', 'FERTILISING', 'SPRAYING', 'WEEDING', 'IRRIGATION', 'SCOUTING', 'INSPECTION', 'OTHER']),
      description: z.string().trim().min(2).max(300), labour_hours: n0.default(0), other_cost: n0.default(0), findings: s(500),
      latitude: z.number().min(-90).max(90).nullish(), longitude: z.number().min(-180).max(180).nullish(), gps_accuracy_m: z.number().min(0).max(100000).nullish() }), req.body);
    const aid = db.transaction(() => {
      const x = Number(db.prepare('INSERT INTO crop_activities(cycle_id,activity_date,type,description,labour_hours,other_cost,findings,user_id,latitude,longitude,gps_accuracy_m) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
        .run(c.id, b.activity_date, b.type, b.description, b.labour_hours, toMinor(b.other_cost), b.findings, req.user!.id, b.latitude ?? null, b.longitude ?? null, b.gps_accuracy_m ?? null).lastInsertRowid);
      if (b.type === 'PLANTING' && c.status === 'PLANNED') db.prepare("UPDATE crop_cycles SET status='ACTIVE', planting_date=COALESCE(planting_date,?) WHERE id=?").run(b.activity_date, c.id);
      audit(db, ctxOf(req), 'CREATE', 'crop_activities', x, { farmId: c.farm_id, after: { cycle: c.cycle_no, ...b } }); return x;
    })();
    res.status(201).json({ id: aid });
  }));
  r.post('/crops/cycles/:id/inputs', requirePerm('crops.write'), w((req, res) => {
    const c = cycleOf(req); openCycle(c); const b = parse(issueBody, req.body);
    const out = db.transaction(() => { const o = issueFor(req, c.farm_id, 'CROP:' + c.cycle_no, 'CC-CROP', b); audit(db, ctxOf(req), 'CROP_INPUT', 'crop_cycles', c.id, { farmId: c.farm_id, after: b }); return o; })();
    res.status(201).json(out);
  }));
  r.post('/crops/cycles/:id/harvests', requirePerm('crops.write'), w((req, res) => {
    const c = cycleOf(req); openCycle(c);
    const b = parse(z.object({ harvest_date: dateStr, qty: z.number().positive(), grade: s(40), moisture_pct: z.number().min(0).max(100).nullish(), notes: s(300),
      item_id: z.number().int().nullish(), warehouse_id: z.number().int().nullish(), unit_cost: n0.default(0) }), req.body);
    if (!!b.item_id !== !!b.warehouse_id) throw bad('To put the harvest into stock, choose both the stock item and the store.');
    const out = db.transaction(() => {
      let movement: number | null = null;
      if (b.item_id && b.warehouse_id) {
        need(req, 'inventory.receive'); if (farmOfLocation(db, b.warehouse_id) !== c.farm_id) throw bad('Receive the harvest into a store on the same farm.');
        const it = db.prepare('SELECT category FROM items WHERE id=?').get(b.item_id) as any; if (!it) throw bad('Unknown item.');
        if (it.category !== 'HARVESTED_CROP') throw bad('Harvests go into an item in the HARVESTED_CROP category.');
        movement = inv.receiveStock(db, actor(req), { warehouse_id: b.warehouse_id, item_id: b.item_id, qty: b.qty, unit_cost: b.unit_cost, movement_date: b.harvest_date,
          reference: 'CROP:' + c.cycle_no, related_activity: 'CROP:' + c.cycle_no, credit_account_code: '5000', cost_centre_id: ccId(db, 'CC-CROP'), notes: 'Harvest' }).movement_id;
      }
      const hid = Number(db.prepare('INSERT INTO crop_harvests(cycle_id,harvest_date,qty,grade,moisture_pct,item_id,warehouse_id,movement_id,notes,user_id) VALUES(?,?,?,?,?,?,?,?,?,?)')
        .run(c.id, b.harvest_date, b.qty, b.grade, b.moisture_pct ?? null, b.item_id ?? null, b.warehouse_id ?? null, movement, b.notes, req.user!.id).lastInsertRowid);
      if (c.status !== 'HARVESTING') db.prepare("UPDATE crop_cycles SET status='HARVESTING' WHERE id=?").run(c.id);
      audit(db, ctxOf(req), 'CREATE', 'crop_harvests', hid, { farmId: c.farm_id, after: { cycle: c.cycle_no, ...b } }); return { id: hid, movement_id: movement };
    })();
    res.status(201).json(out);
  }));

  // ======================= POULTRY =======================
  const flockMetrics = (f: any) => {
    const d = db.prepare(`SELECT COALESCE(SUM(mortality),0) mort, COALESCE(SUM(culls),0) culls, COALESCE(SUM(sold),0) sold, COALESCE(SUM(feed_kg),0) feed, COALESCE(SUM(eggs_total),0) eggs,
      COALESCE(SUM(eggs_damaged),0) dmg, MAX(record_date) last FROM flock_daily WHERE flock_id=?`).get(f.id) as any;
    const birds_now = f.opening_count - d.mort - d.culls - d.sold;
    const wk = db.prepare(`SELECT COALESCE(SUM(eggs_total),0) eggs, COUNT(*) days FROM flock_daily WHERE flock_id=? AND record_date > ?`).get(f.id, addDays(d.last || today(), -7)) as any;
    const wt = (db.prepare('SELECT avg_weight_kg w FROM flock_daily WHERE flock_id=? AND avg_weight_kg IS NOT NULL ORDER BY record_date DESC LIMIT 1').get(f.id) as any)?.w ?? null;
    const age_days = daysBetween(f.placed_date, f.closed_date || today()) + f.age_at_placement_days;
    const feed_cost = stockCost(db, 'POULTRY:' + f.flock_no);
    const fcr = f.purpose === 'BROILER' && wt && birds_now > 0 ? Math.round((d.feed / (birds_now * wt)) * 100) / 100 : null;
    return { ...f, chick_cost: fromMinor(f.chick_cost), birds_now, mortality_total: d.mort, culls_total: d.culls, sold_total: d.sold, feed_total_kg: d.feed, eggs_total: d.eggs, eggs_damaged: d.dmg,
      last_record: d.last, age_days, age_weeks: Math.floor(age_days / 7), livability_pct: Math.round(((f.opening_count - d.mort) / f.opening_count) * 1000) / 10,
      mortality_pct: Math.round((d.mort / f.opening_count) * 1000) / 10, hen_day_pct_7d: birds_now > 0 && wk.days ? Math.round((wk.eggs / (birds_now * wk.days)) * 1000) / 10 : null,
      avg_weight_kg: wt, fcr, feed_per_bird_g: birds_now > 0 && d.last ? Math.round((d.feed * 1000) / birds_now) : null, feed_cost,
      total_cost: Math.round((feed_cost + fromMinor(f.chick_cost)) * 100) / 100 };
  };
  const flockSql = 'SELECT fk.*, f.name farm_name, l.name house_name FROM flocks fk JOIN farms f ON f.id=fk.farm_id LEFT JOIN locations l ON l.id=fk.house_id';
  r.get('/poultry/flocks', requirePerm('poultry.read'), w((req, res) => {
    const q = parse(z.object({ farm_id: z.coerce.number().int().optional(), status: z.enum(['ACTIVE', 'CLOSED']).optional() }), req.query);
    res.json((db.prepare(`${flockSql} WHERE ${farmSql(req.user!, 'fk.farm_id')} ${q.farm_id ? 'AND fk.farm_id=' + q.farm_id : ''} ${q.status ? `AND fk.status='${q.status}'` : ''} ORDER BY fk.status, fk.id DESC`).all() as any[]).map(flockMetrics));
  }));
  const flockOf = (req: Request) => { const f = db.prepare(`${flockSql} WHERE fk.id=?`).get(id(req)) as any; if (!f) throw notFound('Flock not found.'); assertFarm(req.user!, f.farm_id); return f; };
  r.get('/poultry/flocks/:id', requirePerm('poultry.read'), w((req, res) => {
    const f = flockOf(req);
    res.json({ ...flockMetrics(f), daily: db.prepare('SELECT d.*, u.name user_name FROM flock_daily d LEFT JOIN users u ON u.id=d.user_id WHERE flock_id=? ORDER BY record_date DESC LIMIT 120').all(f.id),
      inputs: inputsOf('POULTRY:' + f.flock_no),
      treatments: db.prepare('SELECT t.*, i.name item_name FROM treatments t LEFT JOIN items i ON i.id=t.item_id WHERE flock_id=? ORDER BY treat_date DESC').all(f.id) });
  }));
  const flockBody = z.object({ farm_id: z.number().int(), house_id: z.number().int().nullish(), purpose: z.enum(['LAYER', 'BROILER', 'BREEDER', 'COCKEREL', 'OTHER']), breed: s(80),
    placed_date: dateStr, age_at_placement_days: z.number().int().min(0).default(1), opening_count: z.number().int().positive(), chick_cost: n0.default(0), notes: s(500) });
  r.post('/poultry/flocks', requirePerm('poultry.write'), w((req, res) => {
    const b = parse(flockBody, req.body); assertFarm(req.user!, b.farm_id); checkLoc(db, b.house_id, b.farm_id, ['POULTRY_HOUSE']);
    const out = db.transaction(() => {
      const no = nextSeq(db, 'flock', 'FL');
      const fid = Number(db.prepare('INSERT INTO flocks(flock_no,farm_id,house_id,purpose,breed,placed_date,age_at_placement_days,opening_count,chick_cost,notes,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
        .run(no, b.farm_id, b.house_id ?? null, b.purpose, b.breed, b.placed_date, b.age_at_placement_days, b.opening_count, toMinor(b.chick_cost), b.notes, req.user!.id).lastInsertRowid);
      audit(db, ctxOf(req), 'CREATE', 'flocks', fid, { farmId: b.farm_id, after: b }); return { id: fid, flock_no: no };
    })();
    res.status(201).json(out);
  }));
  r.put('/poultry/flocks/:id', requirePerm('poultry.write'), w((req, res) => {
    const f = flockOf(req); const b = parse(flockBody, req.body); if (b.farm_id !== f.farm_id) throw bad('A flock cannot move to another farm.'); checkLoc(db, b.house_id, b.farm_id, ['POULTRY_HOUSE']);
    const lost = (db.prepare('SELECT COALESCE(SUM(mortality+culls+sold),0) n FROM flock_daily WHERE flock_id=?').get(f.id) as any).n;
    if (b.opening_count < lost) throw bad(`Opening count cannot be below the ${lost} birds already recorded as dead, culled or sold.`);
    db.prepare('UPDATE flocks SET house_id=?,purpose=?,breed=?,placed_date=?,age_at_placement_days=?,opening_count=?,chick_cost=?,notes=? WHERE id=?')
      .run(b.house_id ?? null, b.purpose, b.breed, b.placed_date, b.age_at_placement_days, b.opening_count, toMinor(b.chick_cost), b.notes, f.id);
    audit(db, ctxOf(req), 'UPDATE', 'flocks', f.id, { farmId: f.farm_id, before: f, after: b }); res.json({ ok: true });
  }));
  r.post('/poultry/flocks/:id/close', requirePerm('poultry.write'), w((req, res) => {
    const f = flockOf(req); const b = parse(z.object({ closed_date: dateStr, notes: s(300) }), req.body);
    if (f.status === 'CLOSED') throw conflict('This flock is already closed.');
    if (b.closed_date < f.placed_date) throw bad('Close date is before placement.');
    db.prepare("UPDATE flocks SET status='CLOSED', closed_date=?, notes=COALESCE(?, notes) WHERE id=?").run(b.closed_date, b.notes, f.id);
    audit(db, ctxOf(req), 'CLOSE', 'flocks', f.id, { farmId: f.farm_id, after: b }); res.json({ ok: true });
  }));
  const dailyBody = z.object({ record_date: dateStr, mortality: z.number().int().min(0).default(0), culls: z.number().int().min(0).default(0), sold: z.number().int().min(0).default(0),
    feed_kg: n0.default(0), water_l: n0.default(0), eggs_total: z.number().int().min(0).default(0), eggs_damaged: z.number().int().min(0).default(0), avg_weight_kg: z.number().positive().nullish(), notes: s(300) });
  const checkDaily = (f: any, b: z.infer<typeof dailyBody>, exceptId?: number) => {
    if (f.status === 'CLOSED') throw conflict(`Flock ${f.flock_no} is closed.`);
    if (b.record_date < f.placed_date) throw bad('The record date is before the flock was placed.');
    if (b.record_date > today()) throw bad('Daily records cannot be in the future.');
    if (b.eggs_damaged > b.eggs_total) throw bad('Damaged eggs cannot exceed eggs collected.');
    const lost = (db.prepare(`SELECT COALESCE(SUM(mortality+culls+sold),0) n FROM flock_daily WHERE flock_id=? ${exceptId ? 'AND id<>' + exceptId : ''}`).get(f.id) as any).n;
    if (lost + b.mortality + b.culls + b.sold > f.opening_count) throw bad(`Only ${f.opening_count - lost} birds remain in this flock.`);
  };
  r.post('/poultry/flocks/:id/daily', requirePerm('poultry.write'), w((req, res) => {
    const f = flockOf(req); const b = parse(dailyBody, req.body); checkDaily(f, b);
    if (db.prepare('SELECT 1 FROM flock_daily WHERE flock_id=? AND record_date=?').get(f.id, b.record_date)) throw conflict(`There is already a record for ${b.record_date}. Edit that record instead.`);
    const did = Number(db.prepare('INSERT INTO flock_daily(flock_id,record_date,mortality,culls,sold,feed_kg,water_l,eggs_total,eggs_damaged,avg_weight_kg,notes,user_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(f.id, b.record_date, b.mortality, b.culls, b.sold, b.feed_kg, b.water_l, b.eggs_total, b.eggs_damaged, b.avg_weight_kg ?? null, b.notes, req.user!.id).lastInsertRowid);
    audit(db, ctxOf(req), 'CREATE', 'flock_daily', did, { farmId: f.farm_id, after: { flock: f.flock_no, ...b } }); res.status(201).json({ id: did });
  }));
  r.put('/poultry/daily/:id', requirePerm('poultry.write'), w((req, res) => {
    const did = id(req); const before = db.prepare('SELECT * FROM flock_daily WHERE id=?').get(did) as any; if (!before) throw notFound();
    const f = db.prepare(`${flockSql} WHERE fk.id=?`).get(before.flock_id) as any; assertFarm(req.user!, f.farm_id);
    const b = parse(dailyBody, req.body); checkDaily(f, b, did);
    db.prepare('UPDATE flock_daily SET record_date=?,mortality=?,culls=?,sold=?,feed_kg=?,water_l=?,eggs_total=?,eggs_damaged=?,avg_weight_kg=?,notes=? WHERE id=?')
      .run(b.record_date, b.mortality, b.culls, b.sold, b.feed_kg, b.water_l, b.eggs_total, b.eggs_damaged, b.avg_weight_kg ?? null, b.notes, did);
    audit(db, ctxOf(req), 'UPDATE', 'flock_daily', did, { farmId: f.farm_id, before, after: b }); res.json({ ok: true });
  }));
  r.post('/poultry/flocks/:id/feed', requirePerm('poultry.write'), w((req, res) => {
    const f = flockOf(req); if (f.status === 'CLOSED') throw conflict('This flock is closed.'); const b = parse(issueBody, req.body);
    const out = db.transaction(() => { const o = issueFor(req, f.farm_id, 'POULTRY:' + f.flock_no, 'CC-POULTRY', b); audit(db, ctxOf(req), 'FLOCK_INPUT', 'flocks', f.id, { farmId: f.farm_id, after: b }); return o; })();
    res.status(201).json(out);
  }));
  r.post('/poultry/flocks/:id/eggs-to-store', requirePerm('poultry.write'), w((req, res) => {
    const f = flockOf(req); need(req, 'inventory.receive');
    const b = parse(z.object({ movement_date: dateStr, item_id: z.number().int(), warehouse_id: z.number().int(), qty: z.number().positive(), unit_cost: n0.default(0), notes: s(300) }), req.body);
    if (farmOfLocation(db, b.warehouse_id) !== f.farm_id) throw bad('Store the eggs on the same farm.');
    const it = db.prepare('SELECT category FROM items WHERE id=?').get(b.item_id) as any; if (!it || !['EGGS', 'POULTRY_PRODUCT'].includes(it.category)) throw bad('Choose an item in the EGGS or POULTRY_PRODUCT category.');
    const out = db.transaction(() => { const o = inv.receiveStock(db, actor(req), { warehouse_id: b.warehouse_id, item_id: b.item_id, qty: b.qty, unit_cost: b.unit_cost, movement_date: b.movement_date,
      reference: 'POULTRY:' + f.flock_no, related_activity: 'POULTRY:' + f.flock_no, credit_account_code: '5000', cost_centre_id: ccId(db, 'CC-POULTRY'), notes: b.notes ?? 'Eggs from flock' });
      audit(db, ctxOf(req), 'EGGS_TO_STORE', 'flocks', f.id, { farmId: f.farm_id, after: b }); return o; })();
    res.status(201).json(out);
  }));
  const incBody = z.object({ farm_id: z.number().int(), source_flock_id: z.number().int().nullish(), set_date: dateStr, eggs_set: z.number().int().positive(), candling_date: dateStr.nullish(),
    infertile: z.number().int().min(0).nullish(), hatch_date: dateStr.nullish(), chicks_hatched: z.number().int().min(0).nullish(), chicks_grade_a: z.number().int().min(0).nullish(),
    status: z.enum(['INCUBATING', 'HATCHED', 'FAILED']).default('INCUBATING'), notes: s(300) });
  const incCheck = (b: z.infer<typeof incBody>) => {
    if ((b.infertile ?? 0) > b.eggs_set) throw bad('Infertile eggs cannot exceed eggs set.');
    if ((b.chicks_hatched ?? 0) > b.eggs_set - (b.infertile ?? 0)) throw bad('Chicks hatched cannot exceed fertile eggs.');
    if ((b.chicks_grade_a ?? 0) > (b.chicks_hatched ?? 0)) throw bad('Grade A chicks cannot exceed chicks hatched.');
    if (b.source_flock_id) { const sf = db.prepare('SELECT farm_id FROM flocks WHERE id=?').get(b.source_flock_id) as any; if (!sf || sf.farm_id !== b.farm_id) throw bad('Source flock must be on the same farm.'); }
  };
  const incRow = (x: any) => { const fertile = x.eggs_set - (x.infertile ?? 0);
    return { ...x, fertility_pct: x.infertile != null ? Math.round((fertile / x.eggs_set) * 1000) / 10 : null, hatch_of_set_pct: x.chicks_hatched != null ? Math.round((x.chicks_hatched / x.eggs_set) * 1000) / 10 : null,
      hatch_of_fertile_pct: x.chicks_hatched != null && fertile > 0 ? Math.round((x.chicks_hatched / fertile) * 1000) / 10 : null, expected_hatch: addDays(x.set_date, 21) }; };
  r.get('/poultry/incubations', requirePerm('poultry.read'), w((req, res) => {
    res.json((db.prepare(`SELECT i.*, f.name farm_name, fk.flock_no FROM incubations i JOIN farms f ON f.id=i.farm_id LEFT JOIN flocks fk ON fk.id=i.source_flock_id WHERE ${farmSql(req.user!, 'i.farm_id')} ORDER BY i.id DESC`).all() as any[]).map(incRow));
  }));
  r.post('/poultry/incubations', requirePerm('poultry.write'), w((req, res) => {
    const b = parse(incBody, req.body); assertFarm(req.user!, b.farm_id); incCheck(b);
    const out = db.transaction(() => { const no = nextSeq(db, 'incubation', 'HB');
      const x = Number(db.prepare('INSERT INTO incubations(batch_no,farm_id,source_flock_id,set_date,eggs_set,candling_date,infertile,hatch_date,chicks_hatched,chicks_grade_a,status,notes,user_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(no, b.farm_id, b.source_flock_id ?? null, b.set_date, b.eggs_set, b.candling_date ?? null, b.infertile ?? null, b.hatch_date ?? null, b.chicks_hatched ?? null, b.chicks_grade_a ?? null, b.status, b.notes, req.user!.id).lastInsertRowid);
      audit(db, ctxOf(req), 'CREATE', 'incubations', x, { farmId: b.farm_id, after: b }); return { id: x, batch_no: no }; })();
    res.status(201).json(out);
  }));
  r.put('/poultry/incubations/:id', requirePerm('poultry.write'), w((req, res) => {
    const xid = id(req); const before = db.prepare('SELECT * FROM incubations WHERE id=?').get(xid) as any; if (!before) throw notFound(); assertFarm(req.user!, before.farm_id);
    const b = parse(incBody, req.body); if (b.farm_id !== before.farm_id) throw bad('A batch cannot move to another farm.'); incCheck(b);
    db.prepare('UPDATE incubations SET source_flock_id=?,set_date=?,eggs_set=?,candling_date=?,infertile=?,hatch_date=?,chicks_hatched=?,chicks_grade_a=?,status=?,notes=? WHERE id=?')
      .run(b.source_flock_id ?? null, b.set_date, b.eggs_set, b.candling_date ?? null, b.infertile ?? null, b.hatch_date ?? null, b.chicks_hatched ?? null, b.chicks_grade_a ?? null, b.status, b.notes, xid);
    audit(db, ctxOf(req), 'UPDATE', 'incubations', xid, { farmId: b.farm_id, before, after: b }); res.json({ ok: true });
  }));

  // ======================= LIVESTOCK =======================
  const animalSql = `SELECT a.*, f.name farm_name, l.name location_name, d.tag_no dam_tag, s.tag_no sire_tag,
      (SELECT weight_kg FROM animal_weights w WHERE w.animal_id=a.id ORDER BY weigh_date DESC, id DESC LIMIT 1) last_weight_kg,
      (SELECT weigh_date FROM animal_weights w WHERE w.animal_id=a.id ORDER BY weigh_date DESC, id DESC LIMIT 1) last_weigh_date,
      (SELECT MAX(withdrawal_until) FROM treatments t WHERE t.animal_id=a.id) withdrawal_until
    FROM animals a JOIN farms f ON f.id=a.farm_id LEFT JOIN locations l ON l.id=a.location_id LEFT JOIN animals d ON d.id=a.dam_id LEFT JOIN animals s ON s.id=a.sire_id`;
  const animalRow = (a: any) => ({ ...a, purchase_price: fromMinor(a.purchase_price), age_months: a.birth_date ? Math.floor(daysBetween(a.birth_date, a.exit_date || today()) / 30.44) : null,
    on_withdrawal: !!a.withdrawal_until && a.withdrawal_until >= today() });
  r.get('/livestock/animals', requirePerm('livestock.read'), w((req, res) => {
    const q = parse(z.object({ farm_id: z.coerce.number().int().optional(), status: z.enum(['ACTIVE', 'SOLD', 'DIED', 'CULLED', 'SLAUGHTERED', 'ALL']).default('ACTIVE'),
      species: z.enum(['CATTLE', 'GOAT', 'SHEEP', 'PIG', 'RABBIT', 'OTHER']).optional() }), req.query);
    res.json((db.prepare(`${animalSql} WHERE ${farmSql(req.user!, 'a.farm_id')} ${q.farm_id ? 'AND a.farm_id=' + q.farm_id : ''} ${q.status !== 'ALL' ? `AND a.status='${q.status}'` : ''}
      ${q.species ? `AND a.species='${q.species}'` : ''} ORDER BY a.species, a.tag_no`).all() as any[]).map(animalRow));
  }));
  r.get('/livestock/summary', requirePerm('livestock.read'), w((req, res) => {
    res.json(db.prepare(`SELECT species, SUM(sex='F') females, SUM(sex='M') males, COUNT(*) total FROM animals a WHERE status='ACTIVE' AND ${farmSql(req.user!, 'a.farm_id')} GROUP BY species ORDER BY total DESC`).all());
  }));
  const animalOf = (req: Request) => { const a = db.prepare(`${animalSql} WHERE a.id=?`).get(id(req)) as any; if (!a) throw notFound('Animal not found.'); assertFarm(req.user!, a.farm_id); return a; };
  r.get('/livestock/animals/:id', requirePerm('livestock.read'), w((req, res) => {
    const a = animalOf(req);
    res.json({ ...animalRow(a), weights: db.prepare('SELECT * FROM animal_weights WHERE animal_id=? ORDER BY weigh_date DESC, id DESC').all(a.id),
      moves: db.prepare('SELECT m.*, lf.name from_name, lt.name to_name FROM animal_moves m LEFT JOIN locations lf ON lf.id=m.from_location_id JOIN locations lt ON lt.id=m.to_location_id WHERE animal_id=? ORDER BY move_date DESC, m.id DESC').all(a.id),
      breeding: db.prepare('SELECT b.*, m.tag_no male_tag FROM breeding_events b LEFT JOIN animals m ON m.id=b.male_id WHERE female_id=? OR male_id=? ORDER BY event_date DESC, b.id DESC').all(a.id, a.id),
      offspring: db.prepare('SELECT id, tag_no, sex, birth_date, status FROM animals WHERE dam_id=? OR sire_id=? ORDER BY birth_date DESC').all(a.id, a.id),
      treatments: db.prepare('SELECT t.*, i.name item_name FROM treatments t LEFT JOIN items i ON i.id=t.item_id WHERE animal_id=? ORDER BY treat_date DESC').all(a.id) });
  }));
  const animalBody = z.object({ tag_no: z.string().trim().min(1).max(40), name: s(60), farm_id: z.number().int(), location_id: z.number().int().nullish(),
    species: z.enum(['CATTLE', 'GOAT', 'SHEEP', 'PIG', 'RABBIT', 'OTHER']), breed: s(60), sex: z.enum(['M', 'F']), birth_date: dateStr.nullish(),
    source: z.enum(['BORN', 'PURCHASED', 'GIFTED']).default('BORN'), acquired_date: dateStr.nullish(), purchase_price: n0.default(0), dam_id: z.number().int().nullish(), sire_id: z.number().int().nullish(), notes: s(500) });
  const checkAnimal = (b: z.infer<typeof animalBody>, selfId?: number) => {
    checkLoc(db, b.location_id, b.farm_id, ['LIVESTOCK_SECTION', 'LAND_PLOT']);
    if (b.birth_date && b.birth_date > today()) throw bad('Birth date is in the future.');
    for (const [k, sex] of [['dam_id', 'F'], ['sire_id', 'M']] as const) {
      const pid = b[k]; if (!pid) continue; if (pid === selfId) throw bad('An animal cannot be its own parent.');
      const p = db.prepare('SELECT sex, species, birth_date FROM animals WHERE id=?').get(pid) as any;
      if (!p) throw bad(`Unknown ${k === 'dam_id' ? 'dam' : 'sire'}.`); if (p.sex !== sex) throw bad(`The ${k === 'dam_id' ? 'dam must be female' : 'sire must be male'}.`);
      if (p.species !== b.species) throw bad('Parents must be the same species.');
      if (b.birth_date && p.birth_date && p.birth_date >= b.birth_date) throw bad('A parent must be born before its offspring.');
    }
  };
  r.post('/livestock/animals', requirePerm('livestock.write'), w((req, res) => {
    const b = parse(animalBody, req.body); assertFarm(req.user!, b.farm_id); checkAnimal(b);
    const aid = Number(db.prepare('INSERT INTO animals(tag_no,name,farm_id,location_id,species,breed,sex,birth_date,source,acquired_date,purchase_price,dam_id,sire_id,notes,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(b.tag_no, b.name, b.farm_id, b.location_id ?? null, b.species, b.breed, b.sex, b.birth_date ?? null, b.source, b.acquired_date ?? null, toMinor(b.purchase_price), b.dam_id ?? null, b.sire_id ?? null, b.notes, req.user!.id).lastInsertRowid);
    audit(db, ctxOf(req), 'CREATE', 'animals', aid, { farmId: b.farm_id, after: b }); res.status(201).json({ id: aid });
  }));
  r.put('/livestock/animals/:id', requirePerm('livestock.write'), w((req, res) => {
    const a = animalOf(req); const b = parse(animalBody, req.body); if (b.farm_id !== a.farm_id) throw bad('Use a move or exit to change farms.'); checkAnimal(b, a.id);
    db.prepare('UPDATE animals SET tag_no=?,name=?,location_id=?,species=?,breed=?,sex=?,birth_date=?,source=?,acquired_date=?,purchase_price=?,dam_id=?,sire_id=?,notes=? WHERE id=?')
      .run(b.tag_no, b.name, b.location_id ?? null, b.species, b.breed, b.sex, b.birth_date ?? null, b.source, b.acquired_date ?? null, toMinor(b.purchase_price), b.dam_id ?? null, b.sire_id ?? null, b.notes, a.id);
    audit(db, ctxOf(req), 'UPDATE', 'animals', a.id, { farmId: a.farm_id, before: a, after: b }); res.json({ ok: true });
  }));
  const activeAnimal = (a: any) => { if (a.status !== 'ACTIVE') throw conflict(`Animal ${a.tag_no} is ${a.status.toLowerCase()}.`); };
  r.post('/livestock/animals/:id/exit', requirePerm('livestock.write'), w((req, res) => {
    const a = animalOf(req); activeAnimal(a); const b = parse(z.object({ status: z.enum(['SOLD', 'DIED', 'CULLED', 'SLAUGHTERED']), exit_date: dateStr, exit_reason: s(300) }), req.body);
    if (b.status === 'SOLD' || b.status === 'SLAUGHTERED') { const wd = a.withdrawal_until; if (wd && wd >= b.exit_date) throw conflict(`Animal ${a.tag_no} is under a medicine withdrawal period until ${wd}. It cannot be sold or slaughtered before then.`, 'WITHDRAWAL_HOLD'); }
    db.prepare('UPDATE animals SET status=?, exit_date=?, exit_reason=? WHERE id=?').run(b.status, b.exit_date, b.exit_reason, a.id);
    audit(db, ctxOf(req), 'EXIT', 'animals', a.id, { farmId: a.farm_id, after: b }); res.json({ ok: true });
  }));
  r.post('/livestock/animals/:id/weights', requirePerm('livestock.write'), w((req, res) => {
    const a = animalOf(req); activeAnimal(a); const b = parse(z.object({ weigh_date: dateStr, weight_kg: z.number().positive(), body_condition: z.number().min(1).max(5).nullish() }), req.body);
    if (b.weigh_date > today()) throw bad('Weigh date is in the future.');
    const x = Number(db.prepare('INSERT INTO animal_weights(animal_id,weigh_date,weight_kg,body_condition,user_id) VALUES(?,?,?,?,?)').run(a.id, b.weigh_date, b.weight_kg, b.body_condition ?? null, req.user!.id).lastInsertRowid);
    audit(db, ctxOf(req), 'CREATE', 'animal_weights', x, { farmId: a.farm_id, after: { tag: a.tag_no, ...b } }); res.status(201).json({ id: x });
  }));
  r.post('/livestock/animals/:id/moves', requirePerm('livestock.write'), w((req, res) => {
    const a = animalOf(req); activeAnimal(a); const b = parse(z.object({ move_date: dateStr, to_location_id: z.number().int(), reason: s(200) }), req.body);
    checkLoc(db, b.to_location_id, a.farm_id, ['LIVESTOCK_SECTION', 'LAND_PLOT']); if (b.to_location_id === a.location_id) throw bad('The animal is already there.');
    const x = db.transaction(() => { const m = Number(db.prepare('INSERT INTO animal_moves(animal_id,move_date,from_location_id,to_location_id,reason,user_id) VALUES(?,?,?,?,?,?)').run(a.id, b.move_date, a.location_id ?? null, b.to_location_id, b.reason, req.user!.id).lastInsertRowid);
      db.prepare('UPDATE animals SET location_id=? WHERE id=?').run(b.to_location_id, a.id); audit(db, ctxOf(req), 'MOVE', 'animals', a.id, { farmId: a.farm_id, after: b }); return m; })();
    res.status(201).json({ id: x });
  }));
  r.get('/livestock/breeding', requirePerm('livestock.read'), w((req, res) => {
    res.json(db.prepare(`SELECT b.*, f.tag_no female_tag, f.species, m.tag_no male_tag, fa.name farm_name FROM breeding_events b JOIN animals f ON f.id=b.female_id LEFT JOIN animals m ON m.id=b.male_id
      JOIN farms fa ON fa.id=f.farm_id WHERE ${farmSql(req.user!, 'f.farm_id')} ORDER BY b.event_date DESC, b.id DESC LIMIT 500`).all());
  }));
  const GESTATION: Record<string, number> = { CATTLE: 283, GOAT: 150, SHEEP: 147, PIG: 114, RABBIT: 31 };
  r.post('/livestock/breeding', requirePerm('livestock.write'), w((req, res) => {
    const b = parse(z.object({ female_id: z.number().int(), male_id: z.number().int().nullish(), event_type: z.enum(['HEAT', 'MATING', 'INSEMINATION', 'PREGNANCY_CHECK', 'BIRTH', 'ABORTION']),
      event_date: dateStr, result: s(120), expected_due_date: dateStr.nullish(), offspring_count: z.number().int().min(0).nullish(), notes: s(300) }), req.body);
    const f = db.prepare('SELECT * FROM animals WHERE id=?').get(b.female_id) as any; if (!f) throw bad('Unknown female.'); assertFarm(req.user!, f.farm_id);
    if (f.sex !== 'F') throw bad('Breeding events are recorded on the female.'); if (f.status !== 'ACTIVE') throw conflict(`Animal ${f.tag_no} is ${f.status.toLowerCase()}.`);
    if (b.male_id) { const m = db.prepare('SELECT sex, species FROM animals WHERE id=?').get(b.male_id) as any; if (!m || m.sex !== 'M' || m.species !== f.species) throw bad('The male must be a male of the same species.'); }
    const due = b.expected_due_date ?? (['MATING', 'INSEMINATION'].includes(b.event_type) && GESTATION[f.species] ? addDays(b.event_date, GESTATION[f.species]) : null);
    const x = Number(db.prepare('INSERT INTO breeding_events(female_id,male_id,event_type,event_date,result,expected_due_date,offspring_count,notes,user_id) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(b.female_id, b.male_id ?? null, b.event_type, b.event_date, b.result, due, b.offspring_count ?? null, b.notes, req.user!.id).lastInsertRowid);
    audit(db, ctxOf(req), 'CREATE', 'breeding_events', x, { farmId: f.farm_id, after: b }); res.status(201).json({ id: x, expected_due_date: due });
  }));
  r.post('/livestock/animals/:id/feed', requirePerm('livestock.write'), w((req, res) => {
    const a = animalOf(req); activeAnimal(a); const b = parse(issueBody, req.body);
    const out = db.transaction(() => { const o = issueFor(req, a.farm_id, 'ANIMAL:' + a.tag_no, 'CC-LIVESTOCK', b); audit(db, ctxOf(req), 'ANIMAL_INPUT', 'animals', a.id, { farmId: a.farm_id, after: b }); return o; })();
    res.status(201).json(out);
  }));

  // ======================= ANIMAL HEALTH =======================
  const subject = (req: Request, t: 'ANIMAL' | 'FLOCK', animal_id?: number | null, flock_id?: number | null) => {
    if (t === 'ANIMAL') { const a = animal_id ? db.prepare('SELECT * FROM animals WHERE id=?').get(animal_id) as any : null; if (!a) throw bad('Choose the animal.'); assertFarm(req.user!, a.farm_id); return { farm_id: a.farm_id, key: 'ANIMAL:' + a.tag_no, cc: 'CC-LIVESTOCK', label: a.tag_no }; }
    const f = flock_id ? db.prepare('SELECT * FROM flocks WHERE id=?').get(flock_id) as any : null; if (!f) throw bad('Choose the flock.'); assertFarm(req.user!, f.farm_id);
    return { farm_id: f.farm_id, key: 'POULTRY:' + f.flock_no, cc: 'CC-POULTRY', label: f.flock_no };
  };
  const caseSql = `SELECT c.*, f.name farm_name, a.tag_no, fk.flock_no, (SELECT COUNT(*) FROM treatments t WHERE t.case_id=c.id) treatments
    FROM health_cases c JOIN farms f ON f.id=c.farm_id LEFT JOIN animals a ON a.id=c.animal_id LEFT JOIN flocks fk ON fk.id=c.flock_id`;
  r.get('/vet/cases', requirePerm('vet.read'), w((req, res) => {
    const q = parse(z.object({ status: z.enum(['OPEN', 'RECOVERED', 'DIED', 'CLOSED', 'ALL']).default('ALL') }), req.query);
    res.json(db.prepare(`${caseSql} WHERE ${farmSql(req.user!, 'c.farm_id')} ${q.status !== 'ALL' ? `AND c.status='${q.status}'` : ''} ORDER BY c.status='OPEN' DESC, c.opened_date DESC, c.id DESC`).all());
  }));
  const caseBody = z.object({ subject_type: z.enum(['ANIMAL', 'FLOCK']), animal_id: z.number().int().nullish(), flock_id: z.number().int().nullish(), opened_date: dateStr,
    symptoms: z.string().trim().min(2).max(500), diagnosis: s(300), affected_count: z.number().int().min(0).default(1), quarantined: z.boolean().default(false), notifiable: z.boolean().default(false),
    vet_name: s(100), status: z.enum(['OPEN', 'RECOVERED', 'DIED', 'CLOSED']).default('OPEN'), notes: s(500) });
  r.post('/vet/cases', requirePerm('vet.write'), w((req, res) => {
    const b = parse(caseBody, req.body); const sj = subject(req, b.subject_type, b.animal_id, b.flock_id);
    const out = db.transaction(() => { const no = nextSeq(db, 'health_case', 'HC');
      const x = Number(db.prepare('INSERT INTO health_cases(case_no,farm_id,subject_type,animal_id,flock_id,opened_date,symptoms,diagnosis,affected_count,quarantined,notifiable,vet_name,status,closed_date,notes,user_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(no, sj.farm_id, b.subject_type, b.subject_type === 'ANIMAL' ? b.animal_id : null, b.subject_type === 'FLOCK' ? b.flock_id : null, b.opened_date, b.symptoms, b.diagnosis, b.affected_count,
          +b.quarantined, +b.notifiable, b.vet_name, b.status, b.status === 'OPEN' ? null : b.opened_date, b.notes, req.user!.id).lastInsertRowid);
      audit(db, ctxOf(req), 'CREATE', 'health_cases', x, { farmId: sj.farm_id, after: b }); return { id: x, case_no: no }; })();
    res.status(201).json(out);
  }));
  r.put('/vet/cases/:id', requirePerm('vet.write'), w((req, res) => {
    const cid = id(req); const before = db.prepare('SELECT * FROM health_cases WHERE id=?').get(cid) as any; if (!before) throw notFound(); assertFarm(req.user!, before.farm_id);
    const b = parse(caseBody, req.body); const sj = subject(req, b.subject_type, b.animal_id, b.flock_id); if (sj.farm_id !== before.farm_id) throw bad('A case cannot move to another farm.');
    const closed = b.status === 'OPEN' ? null : (before.closed_date || today());
    db.prepare('UPDATE health_cases SET subject_type=?,animal_id=?,flock_id=?,opened_date=?,symptoms=?,diagnosis=?,affected_count=?,quarantined=?,notifiable=?,vet_name=?,status=?,closed_date=?,notes=? WHERE id=?')
      .run(b.subject_type, b.subject_type === 'ANIMAL' ? b.animal_id : null, b.subject_type === 'FLOCK' ? b.flock_id : null, b.opened_date, b.symptoms, b.diagnosis, b.affected_count, +b.quarantined, +b.notifiable, b.vet_name, b.status, closed, b.notes, cid);
    audit(db, ctxOf(req), 'UPDATE', 'health_cases', cid, { farmId: before.farm_id, before, after: b }); res.json({ ok: true });
  }));
  r.get('/vet/treatments', requirePerm('vet.read'), w((req, res) => {
    res.json(db.prepare(`SELECT t.*, f.name farm_name, a.tag_no, fk.flock_no, i.name item_name, i.unit, c.case_no FROM treatments t JOIN farms f ON f.id=t.farm_id LEFT JOIN animals a ON a.id=t.animal_id
      LEFT JOIN flocks fk ON fk.id=t.flock_id LEFT JOIN items i ON i.id=t.item_id LEFT JOIN health_cases c ON c.id=t.case_id WHERE ${farmSql(req.user!, 't.farm_id')} ORDER BY t.treat_date DESC, t.id DESC LIMIT 500`).all());
  }));
  r.post('/vet/treatments', requirePerm('vet.write'), w((req, res) => {
    const b = parse(z.object({ subject_type: z.enum(['ANIMAL', 'FLOCK']), animal_id: z.number().int().nullish(), flock_id: z.number().int().nullish(), case_id: z.number().int().nullish(), plan_id: z.number().int().nullish(),
      kind: z.enum(['TREATMENT', 'VACCINATION', 'DEWORMING', 'SUPPLEMENT']).default('TREATMENT'), treat_date: dateStr, item_id: z.number().int().nullish(), warehouse_id: z.number().int().nullish(),
      qty: z.number().positive().nullish(), batch_id: z.number().int().nullish(), dose_note: s(200), administered_by: s(100), notes: s(300) }), req.body);
    const sj = subject(req, b.subject_type, b.animal_id, b.flock_id);
    if (b.case_id) { const c = db.prepare('SELECT farm_id FROM health_cases WHERE id=?').get(b.case_id) as any; if (!c || c.farm_id !== sj.farm_id) throw bad('Unknown health case for this farm.'); }
    const useStock = !!(b.item_id && b.warehouse_id && b.qty);
    if ((b.item_id || b.warehouse_id || b.qty) && !useStock) throw bad('To use medicine from stock, choose the item, the store and the quantity.');
    const out = db.transaction(() => {
      let movement: number | null = null, withdrawal: string | null = null;
      if (useStock) {
        const it = db.prepare('SELECT * FROM items WHERE id=?').get(b.item_id) as any; if (!it) throw bad('Unknown item.');
        if (!['VET_MEDICINE', 'VACCINE', 'LIVESTOCK_FEED', 'POULTRY_FEED'].includes(it.category)) throw bad('Choose a medicine, vaccine or feed supplement item.');
        movement = issueFor(req, sj.farm_id, sj.key, sj.cc, { warehouse_id: b.warehouse_id!, item_id: b.item_id!, qty: b.qty!, movement_date: b.treat_date, batch_id: b.batch_id ?? null, notes: `${b.kind.toLowerCase()} ${sj.label}` }).movement_ids[0];
        if (it.withdrawal_days > 0) withdrawal = addDays(b.treat_date, it.withdrawal_days);
      }
      const tid = Number(db.prepare('INSERT INTO treatments(farm_id,case_id,subject_type,animal_id,flock_id,kind,treat_date,item_id,warehouse_id,qty,dose_note,administered_by,withdrawal_until,movement_id,notes,user_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(sj.farm_id, b.case_id ?? null, b.subject_type, b.subject_type === 'ANIMAL' ? b.animal_id : null, b.subject_type === 'FLOCK' ? b.flock_id : null, b.kind, b.treat_date,
          b.item_id ?? null, b.warehouse_id ?? null, b.qty ?? null, b.dose_note, b.administered_by, withdrawal, movement, b.notes, req.user!.id).lastInsertRowid);
      if (b.plan_id) {
        const p = db.prepare('SELECT * FROM vaccination_plans WHERE id=?').get(b.plan_id) as any; if (!p || p.farm_id !== sj.farm_id) throw bad('Unknown vaccination plan.');
        db.prepare("UPDATE vaccination_plans SET status='DONE', done_treatment_id=? WHERE id=?").run(tid, b.plan_id);
      }
      audit(db, ctxOf(req), 'CREATE', 'treatments', tid, { farmId: sj.farm_id, after: b }); return { id: tid, movement_id: movement, withdrawal_until: withdrawal };
    })();
    res.status(201).json(out);
  }));
  r.get('/vet/withdrawals', requirePerm('vet.read'), w((req, res) => {
    res.json(db.prepare(`SELECT t.subject_type, a.tag_no, fk.flock_no, f.name farm_name, MAX(t.withdrawal_until) withdrawal_until, GROUP_CONCAT(DISTINCT i.name) medicines
      FROM treatments t JOIN farms f ON f.id=t.farm_id LEFT JOIN animals a ON a.id=t.animal_id LEFT JOIN flocks fk ON fk.id=t.flock_id LEFT JOIN items i ON i.id=t.item_id
      WHERE t.withdrawal_until >= ? AND ${farmSql(req.user!, 't.farm_id')} GROUP BY t.subject_type, t.animal_id, t.flock_id ORDER BY withdrawal_until`).all(today()));
  }));
  r.get('/vet/vaccinations', requirePerm('vet.read'), w((req, res) => {
    res.json(db.prepare(`SELECT p.*, f.name farm_name, a.tag_no, fk.flock_no, CASE WHEN p.status='DUE' AND p.due_date < ? THEN 1 ELSE 0 END overdue FROM vaccination_plans p JOIN farms f ON f.id=p.farm_id
      LEFT JOIN animals a ON a.id=p.animal_id LEFT JOIN flocks fk ON fk.id=p.flock_id WHERE ${farmSql(req.user!, 'p.farm_id')} ORDER BY p.status='DUE' DESC, p.due_date`).all(today()));
  }));
  r.post('/vet/vaccinations', requirePerm('vet.write'), w((req, res) => {
    const b = parse(z.object({ subject_type: z.enum(['ANIMAL', 'FLOCK']), animal_id: z.number().int().nullish(), flock_id: z.number().int().nullish(), vaccine: z.string().trim().min(2).max(120),
      due_date: dateStr, notes: s(300) }), req.body);
    const sj = subject(req, b.subject_type, b.animal_id, b.flock_id);
    const x = Number(db.prepare('INSERT INTO vaccination_plans(farm_id,subject_type,animal_id,flock_id,vaccine,due_date,notes) VALUES(?,?,?,?,?,?,?)')
      .run(sj.farm_id, b.subject_type, b.subject_type === 'ANIMAL' ? b.animal_id : null, b.subject_type === 'FLOCK' ? b.flock_id : null, b.vaccine, b.due_date, b.notes).lastInsertRowid);
    audit(db, ctxOf(req), 'CREATE', 'vaccination_plans', x, { farmId: sj.farm_id, after: b }); res.status(201).json({ id: x });
  }));
  r.post('/vet/vaccinations/:id/skip', requirePerm('vet.write'), w((req, res) => {
    const pid = id(req); const p = db.prepare('SELECT * FROM vaccination_plans WHERE id=?').get(pid) as any; if (!p) throw notFound(); assertFarm(req.user!, p.farm_id);
    if (p.status !== 'DUE') throw conflict('Only due vaccinations can be skipped.');
    const b = parse(z.object({ reason: z.string().trim().min(3).max(300) }), req.body);
    db.prepare("UPDATE vaccination_plans SET status='SKIPPED', notes=TRIM(COALESCE(notes,'') || ' Skipped: ' || ?) WHERE id=?").run(b.reason, pid);
    audit(db, ctxOf(req), 'SKIP', 'vaccination_plans', pid, { farmId: p.farm_id, after: b }); res.json({ ok: true });
  }));

  // ---------- production summary for the dashboard ----------
  r.get('/production/summary', w((req, res) => {
    const u = req.user!; const out: any = {};
    if (u.permissions.has('crops.read')) out.crops = db.prepare(`SELECT COUNT(*) open_cycles, COALESCE(SUM(area_hectares),0) area_ha FROM crop_cycles cc WHERE status IN ('PLANNED','ACTIVE','HARVESTING') AND ${farmSql(u, 'cc.farm_id')}`).get();
    if (u.permissions.has('poultry.read')) {
      const fl = (db.prepare(`SELECT * FROM flocks fk WHERE status='ACTIVE' AND ${farmSql(u, 'fk.farm_id')}`).all() as any[]).map(flockMetrics);
      out.poultry = { active_flocks: fl.length, birds: fl.reduce((a, f) => a + f.birds_now, 0), eggs_7d: (db.prepare(`SELECT COALESCE(SUM(eggs_total),0) e FROM flock_daily d JOIN flocks fk ON fk.id=d.flock_id WHERE d.record_date > ? AND ${farmSql(u, 'fk.farm_id')}`).get(addDays(today(), -7)) as any).e };
    }
    if (u.permissions.has('livestock.read')) out.livestock = db.prepare(`SELECT COUNT(*) animals, COALESCE(SUM(sex='F'),0) females FROM animals a WHERE status='ACTIVE' AND ${farmSql(u, 'a.farm_id')}`).get();
    if (u.permissions.has('vet.read')) out.vet = { open_cases: (db.prepare(`SELECT COUNT(*) c FROM health_cases c WHERE status='OPEN' AND ${farmSql(u, 'c.farm_id')}`).get() as any).c,
      overdue_vaccinations: (db.prepare(`SELECT COUNT(*) c FROM vaccination_plans p WHERE status='DUE' AND due_date < ? AND ${farmSql(u, 'p.farm_id')}`).get(today()) as any).c,
      on_withdrawal: (db.prepare(`SELECT COUNT(DISTINCT COALESCE(animal_id,-flock_id)) c FROM treatments t WHERE withdrawal_until >= ? AND ${farmSql(u, 't.farm_id')}`).get(today()) as any).c };
    res.json(out);
  }));
  return r;
}
