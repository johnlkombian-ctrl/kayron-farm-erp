import { Router, Request } from 'express';
import { z } from 'zod';
import { DB } from '../db';
import { audit, ctxOf } from '../audit';
import { bad, conflict, forbidden, notFound } from '../errors';
import { dateStr, id, parse, w } from '../http';
import { assertFarm, farmSql, requirePerm } from '../security';
import { fromMinor, nextSeq, round3, toMinor, today } from '../money';
import { postNew } from '../services/accounting';
import * as inv from '../services/inventory';

/* Equipment (Release 11) and quality (Release 12). Parts and fuel come out of real stock, tagged 'ASSET:<asset_no>',
   so each machine's running cost comes from the stock ledger. */

const s = (max = 200) => z.string().trim().max(max).nullish().transform(v => (v ? v : null));
const period = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use the format YYYY-MM');
const actor = (req: Request) => ({ id: req.user!.id, username: req.user!.username });
const need = (req: Request, p: string) => { if (!req.user!.permissions.has(p)) throw forbidden(`Requires permission: ${p}`); };
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const monthEnd = (p: string) => new Date(Date.UTC(Number(p.slice(0, 4)), Number(p.slice(5, 7)), 0)).toISOString().slice(0, 10);
const AREAS = ['CROP', 'POULTRY', 'LIVESTOCK', 'STORE', 'PACKHOUSE', 'BIOSECURITY', 'EQUIPMENT', 'OTHER'] as const;

export function assetRoutes(db: DB) {
  const r = Router();
  const assetOf = (req: Request, aid: number) => { const a = db.prepare('SELECT * FROM assets WHERE id=?').get(aid) as any; if (!a) throw notFound('Equipment not found.'); assertFarm(req.user!, a.farm_id); return a; };
  const storeOnFarm = (wid: number, farm: number) => { const l = db.prepare('SELECT * FROM locations WHERE id=?').get(wid) as any;
    if (!l || !['WAREHOUSE', 'STORE'].includes(l.type)) throw bad('Choose a store.'); if (l.farm_id !== farm) throw bad('Use a store on the same farm as the machine.'); };
  const running = (no: string) => fromMinor(-(db.prepare("SELECT COALESCE(SUM(value),0) v FROM stock_movements WHERE related_activity=? AND type IN ('ISSUE','RETURN_IN')").get('ASSET:' + no) as any).v);

  // ================= ASSETS =================
  const planDue = (p: any, a: any) => {
    const nextDate = p.every_days ? addDays(p.last_done_date || a.purchase_date || a.created_at.slice(0, 10), p.every_days) : null;
    const nextMeter = p.every_meter ? (p.last_done_meter ?? 0) + p.every_meter : null;
    const dueByDate = nextDate ? nextDate <= today() : false, dueByMeter = nextMeter != null ? a.meter_reading >= nextMeter : false;
    const soon = !dueByDate && !dueByMeter && ((nextDate && nextDate <= addDays(today(), 14)) || (nextMeter != null && a.meter_reading >= nextMeter - p.every_meter * 0.1));
    return { ...p, next_date: nextDate, next_meter: nextMeter, state: dueByDate || dueByMeter ? 'DUE' : soon ? 'SOON' : 'OK' };
  };
  const assetRow = (a: any) => {
    const plans = (db.prepare('SELECT * FROM maintenance_plans WHERE asset_id=? AND active=1').all(a.id) as any[]).map(p => planDue(p, a));
    return { ...a, cost: fromMinor(a.cost), residual_value: fromMinor(a.residual_value), accumulated_depreciation: fromMinor(a.accumulated_depreciation), book_value: fromMinor(a.cost - a.accumulated_depreciation),
      due: plans.filter(p => p.state === 'DUE').length, due_soon: plans.filter(p => p.state === 'SOON').length, open_work: (db.prepare("SELECT COUNT(*) c FROM work_orders WHERE asset_id=? AND status IN ('OPEN','IN_PROGRESS')").get(a.id) as any).c,
      running_cost: running(a.asset_no) };
  };
  const assetBody = z.object({ farm_id: z.number().int(), name: z.string().trim().min(2).max(120), category: z.enum(['TRACTOR', 'VEHICLE', 'IMPLEMENT', 'PUMP', 'GENERATOR', 'BUILDING', 'IRRIGATION', 'PROCESSING', 'OTHER']),
    make: s(60), model: s(60), serial_no: s(60), registration_no: s(30), location_id: z.number().int().nullish(), purchase_date: dateStr.nullish(), cost: z.number().min(0).default(0), residual_value: z.number().min(0).default(0),
    useful_life_months: z.number().int().min(1).max(600).nullish(), meter_unit: z.enum(['NONE', 'HOURS', 'KM']).default('NONE'), meter_reading: z.number().min(0).default(0), condition: z.enum(['GOOD', 'FAIR', 'POOR']).default('GOOD'), notes: s(500) });
  const checkAsset = (b: z.infer<typeof assetBody>) => { if (b.residual_value > b.cost) throw bad('The residual value cannot be more than the cost.');
    if (b.location_id) { const l = db.prepare('SELECT farm_id FROM locations WHERE id=?').get(b.location_id) as any; if (!l || l.farm_id !== b.farm_id) throw bad('That location is on another farm.'); } };
  r.get('/equipment/assets', requirePerm('equipment.read'), w((req, res) => {
    res.json((db.prepare(`SELECT a.*, f.name farm_name, l.name location_name FROM assets a JOIN farms f ON f.id=a.farm_id LEFT JOIN locations l ON l.id=a.location_id WHERE ${farmSql(req.user!, 'a.farm_id')} ORDER BY a.status='DISPOSED', a.name`).all() as any[]).map(assetRow));
  }));
  r.post('/equipment/assets', requirePerm('equipment.write'), w((req, res) => {
    const b = parse(assetBody, req.body); assertFarm(req.user!, b.farm_id); checkAsset(b);
    const out = db.transaction(() => { const no = nextSeq(db, 'asset', 'EQ', 4);
      const x = Number(db.prepare(`INSERT INTO assets(asset_no,farm_id,name,category,make,model,serial_no,registration_no,location_id,purchase_date,cost,residual_value,useful_life_months,asset_account_code,meter_unit,meter_reading,condition,notes,created_by)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(no, b.farm_id, b.name, b.category, b.make, b.model, b.serial_no, b.registration_no, b.location_id ?? null, b.purchase_date ?? null, toMinor(b.cost), toMinor(b.residual_value), b.useful_life_months ?? null,
          b.category === 'BUILDING' ? '1410' : '1400', b.meter_unit, b.meter_reading, b.condition, b.notes, req.user!.id).lastInsertRowid);
      audit(db, ctxOf(req), 'CREATE', 'assets', x, { farmId: b.farm_id, after: b }); return { id: x, asset_no: no }; })();
    res.status(201).json(out);
  }));
  r.put('/equipment/assets/:id', requirePerm('equipment.write'), w((req, res) => {
    const a = assetOf(req, id(req)); const b = parse(assetBody, req.body); assertFarm(req.user!, b.farm_id); checkAsset(b);
    if (a.accumulated_depreciation > 0 && (toMinor(b.cost) !== a.cost || toMinor(b.residual_value) !== a.residual_value || b.farm_id !== a.farm_id)) throw conflict('Cost, residual value and farm cannot change once the machine has been depreciated.');
    if (b.meter_reading < a.meter_reading) throw bad(`The meter cannot go backwards (now ${a.meter_reading}).`);
    db.prepare(`UPDATE assets SET farm_id=?,name=?,category=?,make=?,model=?,serial_no=?,registration_no=?,location_id=?,purchase_date=?,cost=?,residual_value=?,useful_life_months=?,meter_unit=?,meter_reading=?,condition=?,notes=? WHERE id=?`)
      .run(b.farm_id, b.name, b.category, b.make, b.model, b.serial_no, b.registration_no, b.location_id ?? null, b.purchase_date ?? null, toMinor(b.cost), toMinor(b.residual_value), b.useful_life_months ?? null, b.meter_unit, b.meter_reading, b.condition, b.notes, a.id);
    audit(db, ctxOf(req), 'UPDATE', 'assets', a.id, { farmId: b.farm_id, before: a, after: b }); res.json({ ok: true });
  }));
  r.post('/equipment/assets/:id/status', requirePerm('equipment.write'), w((req, res) => {
    const a = assetOf(req, id(req)); const b = parse(z.object({ status: z.enum(['IN_SERVICE', 'UNDER_REPAIR', 'IDLE', 'DISPOSED']), date: dateStr.nullish(), note: s(300) }), req.body);
    if (a.status === 'DISPOSED') throw conflict('This machine has been disposed of.');
    if (b.status === 'DISPOSED' && !b.note) throw bad('Say how it was disposed of (sold, scrapped, stolen…). Record any sale money with a receipt voucher.');
    db.prepare('UPDATE assets SET status=?, disposed_date=?, notes=TRIM(COALESCE(notes,\'\')||COALESCE(\' \'||?,\'\')) WHERE id=?').run(b.status, b.status === 'DISPOSED' ? (b.date || today()) : null, b.note, a.id);
    audit(db, ctxOf(req), 'STATUS', 'assets', a.id, { farmId: a.farm_id, before: { status: a.status }, after: b }); res.json({ ok: true });
  }));
  r.get('/equipment/assets/:id', requirePerm('equipment.read'), w((req, res) => {
    const a = assetOf(req, id(req));
    res.json({ ...assetRow(db.prepare('SELECT a.*, f.name farm_name, l.name location_name FROM assets a JOIN farms f ON f.id=a.farm_id LEFT JOIN locations l ON l.id=a.location_id WHERE a.id=?').get(a.id)),
      plans: (db.prepare('SELECT * FROM maintenance_plans WHERE asset_id=? AND active=1').all(a.id) as any[]).map(p => planDue(p, a)),
      work_orders: (db.prepare('SELECT * FROM work_orders WHERE asset_id=? ORDER BY id DESC').all(a.id) as any[]).map(x => ({ ...x, parts_cost: fromMinor(x.parts_cost), outside_cost: fromMinor(x.outside_cost), total_cost: fromMinor(x.parts_cost + x.outside_cost) })),
      fuel: (db.prepare('SELECT * FROM fuel_logs WHERE asset_id=? ORDER BY log_date DESC, id DESC LIMIT 100').all(a.id) as any[]).map(x => ({ ...x, value: fromMinor(x.value) })),
      depreciation: (db.prepare('SELECT r.period, l.amount FROM depreciation_lines l JOIN depreciation_runs r ON r.id=l.run_id WHERE l.asset_id=? ORDER BY r.period DESC').all(a.id) as any[]).map(x => ({ ...x, amount: fromMinor(x.amount) })) });
  }));

  // ================= MAINTENANCE PLANS =================
  r.get('/equipment/due', requirePerm('equipment.read'), w((req, res) => {
    const rows = db.prepare(`SELECT p.*, a.asset_no, a.name asset_name, a.meter_unit, a.meter_reading, a.purchase_date, a.created_at, f.name farm_name FROM maintenance_plans p JOIN assets a ON a.id=p.asset_id JOIN farms f ON f.id=a.farm_id
      WHERE p.active=1 AND a.status<>'DISPOSED' AND ${farmSql(req.user!, 'a.farm_id')}`).all() as any[];
    res.json(rows.map(p => ({ ...planDue(p, p), open_wo: (db.prepare("SELECT wo_no FROM work_orders WHERE plan_id=? AND status IN ('OPEN','IN_PROGRESS')").get(p.id) as any)?.wo_no ?? null }))
      .sort((a, b) => ['DUE', 'SOON', 'OK'].indexOf(a.state) - ['DUE', 'SOON', 'OK'].indexOf(b.state)));
  }));
  r.post('/equipment/assets/:id/plans', requirePerm('equipment.write'), w((req, res) => {
    const a = assetOf(req, id(req)); const b = parse(z.object({ task: z.string().trim().min(3).max(150), every_days: z.number().int().positive().nullish(), every_meter: z.number().positive().nullish(), last_done_date: dateStr.nullish(), last_done_meter: z.number().min(0).nullish() }), req.body);
    if (!b.every_days && !b.every_meter) throw bad('Set how often: every so many days, or every so many hours/km.'); if (b.every_meter && a.meter_unit === 'NONE') throw bad('This machine has no hour meter or odometer.');
    const x = Number(db.prepare('INSERT INTO maintenance_plans(asset_id,task,every_days,every_meter,last_done_date,last_done_meter) VALUES(?,?,?,?,?,?)').run(a.id, b.task, b.every_days ?? null, b.every_meter ?? null, b.last_done_date ?? null, b.last_done_meter ?? (b.every_meter ? a.meter_reading : null)).lastInsertRowid);
    audit(db, ctxOf(req), 'CREATE', 'maintenance_plans', x, { farmId: a.farm_id, after: b }); res.status(201).json({ id: x });
  }));
  r.post('/equipment/plans/:id/deactivate', requirePerm('equipment.write'), w((req, res) => {
    const p = db.prepare('SELECT * FROM maintenance_plans WHERE id=?').get(id(req)) as any; if (!p) throw notFound(); const a = assetOf(req, p.asset_id);
    db.prepare('UPDATE maintenance_plans SET active=0 WHERE id=?').run(p.id); audit(db, ctxOf(req), 'DEACTIVATE', 'maintenance_plans', p.id, { farmId: a.farm_id }); res.json({ ok: true });
  }));

  // ================= WORK ORDERS =================
  const woSql = 'SELECT w.*, a.asset_no, a.name asset_name, a.meter_unit, f.name farm_name, a.farm_id, p.task plan_task FROM work_orders w JOIN assets a ON a.id=w.asset_id JOIN farms f ON f.id=a.farm_id LEFT JOIN maintenance_plans p ON p.id=w.plan_id';
  const woRow = (x: any) => ({ ...x, parts_cost: fromMinor(x.parts_cost), outside_cost: fromMinor(x.outside_cost), total_cost: fromMinor(x.parts_cost + x.outside_cost) });
  r.get('/equipment/work-orders', requirePerm('equipment.read'), w((req, res) => {
    const q = parse(z.object({ open: z.coerce.number().optional() }), req.query);
    res.json((db.prepare(`${woSql} WHERE ${farmSql(req.user!, 'a.farm_id')} ${q.open ? "AND w.status IN ('OPEN','IN_PROGRESS')" : ''} ORDER BY w.status IN ('DONE','CANCELLED'), CASE w.priority WHEN 'URGENT' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'NORMAL' THEN 2 ELSE 3 END, w.id DESC LIMIT 500`).all() as any[]).map(woRow));
  }));
  r.post('/equipment/work-orders', requirePerm('equipment.write'), w((req, res) => {
    const b = parse(z.object({ asset_id: z.number().int(), plan_id: z.number().int().nullish(), type: z.enum(['PREVENTIVE', 'BREAKDOWN', 'INSPECTION']), reported_date: dateStr, description: z.string().trim().min(3).max(500),
      priority: z.enum(['LOW', 'NORMAL', 'HIGH', 'URGENT']).default('NORMAL'), assigned_to: s(80) }), req.body);
    const a = assetOf(req, b.asset_id); if (a.status === 'DISPOSED') throw conflict('This machine has been disposed of.');
    if (b.plan_id) { const p = db.prepare('SELECT * FROM maintenance_plans WHERE id=? AND asset_id=?').get(b.plan_id, a.id); if (!p) throw bad('That maintenance plan is for another machine.');
      if (db.prepare("SELECT 1 FROM work_orders WHERE plan_id=? AND status IN ('OPEN','IN_PROGRESS')").get(b.plan_id)) throw conflict('There is already an open work order for this service.'); }
    const out = db.transaction(() => { const no = nextSeq(db, 'work_order', 'WO');
      const x = Number(db.prepare('INSERT INTO work_orders(wo_no,asset_id,plan_id,type,reported_date,description,priority,assigned_to,created_by) VALUES(?,?,?,?,?,?,?,?,?)').run(no, a.id, b.plan_id ?? null, b.type, b.reported_date, b.description, b.priority, b.assigned_to, req.user!.id).lastInsertRowid);
      if (b.type === 'BREAKDOWN' && a.status === 'IN_SERVICE') db.prepare("UPDATE assets SET status='UNDER_REPAIR' WHERE id=?").run(a.id);
      audit(db, ctxOf(req), 'CREATE', 'work_orders', x, { farmId: a.farm_id, after: b }); return { id: x, wo_no: no }; })();
    res.status(201).json(out);
  }));
  const woOf = (req: Request) => { const x = db.prepare(`${woSql} WHERE w.id=?`).get(id(req)) as any; if (!x) throw notFound('Work order not found.'); assertFarm(req.user!, x.farm_id); return x; };
  r.post('/equipment/work-orders/:id/start', requirePerm('equipment.write'), w((req, res) => {
    const x = woOf(req); if (x.status !== 'OPEN') throw conflict('This work order is not open.'); db.prepare("UPDATE work_orders SET status='IN_PROGRESS' WHERE id=?").run(x.id);
    audit(db, ctxOf(req), 'START', 'work_orders', x.id, { farmId: x.farm_id }); res.json({ ok: true });
  }));
  r.post('/equipment/work-orders/:id/parts', requirePerm('equipment.write'), w((req, res) => {
    const x = woOf(req); if (!['OPEN', 'IN_PROGRESS'].includes(x.status)) throw conflict('Parts can only be added to an open work order.'); need(req, 'inventory.issue');
    const b = parse(z.object({ warehouse_id: z.number().int(), item_id: z.number().int(), qty: z.number().positive(), date: dateStr }), req.body); storeOnFarm(b.warehouse_id, x.farm_id);
    const out = db.transaction(() => { const o = inv.issueStock(db, actor(req), { warehouse_id: b.warehouse_id, item_id: b.item_id, qty: b.qty, movement_date: b.date, related_activity: 'ASSET:' + x.asset_no, reference: x.wo_no, cost_account_code: '5500', notes: 'Parts for ' + x.wo_no });
      db.prepare('UPDATE work_orders SET parts_cost=parts_cost+? WHERE id=?').run(toMinor(o.value), x.id); audit(db, ctxOf(req), 'PARTS', 'work_orders', x.id, { farmId: x.farm_id, after: b }); return { value: o.value }; })();
    res.status(201).json(out);
  }));
  r.post('/equipment/work-orders/:id/complete', requirePerm('equipment.write'), w((req, res) => {
    const x = woOf(req); if (!['OPEN', 'IN_PROGRESS'].includes(x.status)) throw conflict('This work order is already closed.');
    const b = parse(z.object({ completed_date: dateStr, work_done: z.string().trim().min(3).max(1000), meter_at_completion: z.number().min(0).nullish(), downtime_hours: z.number().min(0).nullish(),
      outside_cost: z.number().min(0).default(0), outside_account_code: z.enum(['1000', '1010', '1020', '2200']).nullish(), outside_reference: s(80), asset_condition: z.enum(['GOOD', 'FAIR', 'POOR']).nullish() }), req.body);
    if (b.completed_date < x.reported_date) throw bad('Completion date is before the date it was reported.');
    const a = db.prepare('SELECT * FROM assets WHERE id=?').get(x.asset_id) as any;
    if (b.meter_at_completion != null && b.meter_at_completion < a.meter_reading) throw bad(`The meter cannot go backwards (now ${a.meter_reading}).`);
    if (b.outside_cost > 0 && !b.outside_account_code) throw bad('Say how the mechanic or workshop was paid (cash, bank, mobile money or still owed).');
    db.transaction(() => {
      let jid: number | null = null;
      if (b.outside_cost > 0) jid = postNew(db, { date: b.completed_date, description: `Repairs ${x.wo_no} — ${x.asset_name}${b.outside_reference ? ' (' + b.outside_reference + ')' : ''}`, source_type: 'MAINTENANCE', farm_id: x.farm_id, reference: x.wo_no, user_id: req.user!.id,
        lines: [{ account_code: '5500', debit: toMinor(b.outside_cost), farm_id: x.farm_id }, { account_code: b.outside_account_code!, credit: toMinor(b.outside_cost), farm_id: x.farm_id }] });
      db.prepare("UPDATE work_orders SET status='DONE', completed_date=?, work_done=?, meter_at_completion=?, downtime_hours=?, outside_cost=?, outside_journal_id=?, completed_by=? WHERE id=?")
        .run(b.completed_date, b.work_done, b.meter_at_completion ?? null, b.downtime_hours ?? null, toMinor(b.outside_cost), jid, req.user!.id, x.id);
      if (b.meter_at_completion != null) db.prepare('UPDATE assets SET meter_reading=? WHERE id=?').run(b.meter_at_completion, a.id);
      if (x.plan_id) db.prepare('UPDATE maintenance_plans SET last_done_date=?, last_done_meter=? WHERE id=?').run(b.completed_date, b.meter_at_completion ?? a.meter_reading, x.plan_id);
      const stillOpen = (db.prepare("SELECT COUNT(*) c FROM work_orders WHERE asset_id=? AND type='BREAKDOWN' AND status IN ('OPEN','IN_PROGRESS')").get(a.id) as any).c;
      if (a.status === 'UNDER_REPAIR' && !stillOpen) db.prepare("UPDATE assets SET status='IN_SERVICE' WHERE id=?").run(a.id);
      if (b.asset_condition) db.prepare('UPDATE assets SET condition=? WHERE id=?').run(b.asset_condition, a.id);
      audit(db, ctxOf(req), 'COMPLETE', 'work_orders', x.id, { farmId: x.farm_id, after: b });
    })();
    res.json({ ok: true });
  }));
  r.post('/equipment/work-orders/:id/cancel', requirePerm('equipment.write'), w((req, res) => {
    const x = woOf(req); if (!['OPEN', 'IN_PROGRESS'].includes(x.status)) throw conflict('This work order is already closed.'); if (x.parts_cost > 0) throw conflict('Parts have been used on this work order. Complete it instead.');
    const b = parse(z.object({ reason: z.string().trim().min(3).max(300) }), req.body);
    db.prepare("UPDATE work_orders SET status='CANCELLED', work_done=? WHERE id=?").run('Cancelled: ' + b.reason, x.id); audit(db, ctxOf(req), 'CANCEL', 'work_orders', x.id, { farmId: x.farm_id, after: b }); res.json({ ok: true });
  }));

  // ================= FUEL =================
  r.post('/equipment/assets/:id/fuel', requirePerm('equipment.write'), w((req, res) => {
    const a = assetOf(req, id(req)); need(req, 'inventory.issue'); if (a.status === 'DISPOSED') throw conflict('This machine has been disposed of.');
    const b = parse(z.object({ warehouse_id: z.number().int(), item_id: z.number().int(), litres: z.number().positive(), log_date: dateStr, meter_reading: z.number().min(0).nullish(), operator: s(80) }), req.body);
    storeOnFarm(b.warehouse_id, a.farm_id); const it = db.prepare('SELECT category, name FROM items WHERE id=?').get(b.item_id) as any; if (!it || it.category !== 'FUEL') throw bad('Choose a fuel item.');
    if (b.meter_reading != null && b.meter_reading < a.meter_reading) throw bad(`The meter cannot go backwards (now ${a.meter_reading}).`);
    const out = db.transaction(() => { const o = inv.issueStock(db, actor(req), { warehouse_id: b.warehouse_id, item_id: b.item_id, qty: b.litres, movement_date: b.log_date, related_activity: 'ASSET:' + a.asset_no, reference: a.asset_no, cost_account_code: '5400', notes: `Fuel for ${a.name}${b.operator ? ' (' + b.operator + ')' : ''}` });
      const x = Number(db.prepare('INSERT INTO fuel_logs(asset_id,log_date,litres,meter_reading,value,operator,user_id) VALUES(?,?,?,?,?,?,?)').run(a.id, b.log_date, b.litres, b.meter_reading ?? null, toMinor(o.value), b.operator, req.user!.id).lastInsertRowid);
      if (b.meter_reading != null) db.prepare('UPDATE assets SET meter_reading=? WHERE id=?').run(b.meter_reading, a.id);
      audit(db, ctxOf(req), 'FUEL', 'assets', a.id, { farmId: a.farm_id, after: b }); return { id: x, value: o.value }; })();
    res.status(201).json(out);
  }));
  r.get('/equipment/fuel', requirePerm('equipment.read'), w((req, res) => {
    const rows = db.prepare(`SELECT l.*, a.asset_no, a.name asset_name, a.meter_unit FROM fuel_logs l JOIN assets a ON a.id=l.asset_id WHERE ${farmSql(req.user!, 'a.farm_id')} ORDER BY l.asset_id, l.log_date, l.id`).all() as any[];
    const prev = new Map<number, any>(); const out: any[] = [];
    for (const x of rows) { const p = prev.get(x.asset_id); let usage: number | null = null;
      if (p && p.meter_reading != null && x.meter_reading != null && x.meter_reading > p.meter_reading) usage = round3(x.meter_unit === 'KM' ? (x.meter_reading - p.meter_reading) / x.litres : x.litres / (x.meter_reading - p.meter_reading));
      out.push({ ...x, value: fromMinor(x.value), usage, usage_unit: usage == null ? null : x.meter_unit === 'KM' ? 'km per litre' : 'litres per hour' }); if (x.meter_reading != null) prev.set(x.asset_id, x); }
    res.json(out.reverse().slice(0, 500));
  }));

  // ================= DEPRECIATION =================
  r.get('/equipment/depreciation', requirePerm('equipment.read'), w((req, res) => {
    res.json((db.prepare('SELECT d.*, u.name created_by_name, (SELECT COUNT(*) FROM depreciation_lines l WHERE l.run_id=d.id) assets FROM depreciation_runs d LEFT JOIN users u ON u.id=d.created_by ORDER BY period DESC').all() as any[]).map(x => ({ ...x, amount: fromMinor(x.amount) })));
  }));
  r.post('/equipment/depreciation', requirePerm('equipment.depreciate'), w((req, res) => {
    if (!req.user!.allFarms) throw forbidden('Depreciation covers every farm, so it must be run by someone with access to all farms.');
    const b = parse(z.object({ period }), req.body); if (monthEnd(b.period) > today()) throw bad('Depreciation can only be run once the month has ended.');
    if (db.prepare('SELECT 1 FROM depreciation_runs WHERE period=?').get(b.period)) throw conflict(`Depreciation for ${b.period} has already been run.`, 'DUPLICATE_RUN');
    const later = db.prepare('SELECT period FROM depreciation_runs WHERE period>? LIMIT 1').get(b.period) as any; if (later) throw conflict(`Depreciation for ${later.period} has already been run. Months must be run in order.`);
    const end = monthEnd(b.period);
    const out = db.transaction(() => {
      const assets = db.prepare("SELECT * FROM assets WHERE useful_life_months IS NOT NULL AND purchase_date IS NOT NULL AND purchase_date<=? AND (status<>'DISPOSED' OR disposed_date>?) AND cost - residual_value - accumulated_depreciation > 0").all(end, end) as any[];
      if (!assets.length) throw bad('No machines need depreciating for this month (each needs a cost, purchase date and useful life).');
      const rid = Number(db.prepare('INSERT INTO depreciation_runs(period,amount,created_by) VALUES(?,0,?)').run(b.period, req.user!.id).lastInsertRowid);
      const byFarm = new Map<number, { code: string; amt: number }[]>(); let total = 0;
      for (const a of assets) { const amt = Math.min(Math.round((a.cost - a.residual_value) / a.useful_life_months), a.cost - a.residual_value - a.accumulated_depreciation); if (amt <= 0) continue;
        db.prepare('INSERT INTO depreciation_lines(run_id,asset_id,amount) VALUES(?,?,?)').run(rid, a.id, amt); db.prepare('UPDATE assets SET accumulated_depreciation=accumulated_depreciation+? WHERE id=?').run(amt, a.id);
        (byFarm.get(a.farm_id) || byFarm.set(a.farm_id, []).get(a.farm_id)!).push({ code: a.asset_account_code, amt }); total += amt; }
      const lines: any[] = []; for (const [f, xs] of byFarm) { const t = xs.reduce((a, x) => a + x.amt, 0); lines.push({ account_code: '5600', debit: t, farm_id: f }, { account_code: '1490', credit: t, farm_id: f }); }
      const jid = postNew(db, { date: end, description: `Depreciation for ${b.period}`, source_type: 'DEPRECIATION', reference: 'DEP-' + b.period, user_id: req.user!.id, lines });
      db.prepare('UPDATE depreciation_runs SET amount=?, journal_id=? WHERE id=?').run(total, jid, rid);
      audit(db, ctxOf(req), 'DEPRECIATE', 'depreciation_runs', rid, { after: { period: b.period, total: fromMinor(total) } }); return { id: rid, amount: fromMinor(total), journal_id: jid };
    })();
    res.status(201).json(out);
  }));

  // ================= QUALITY =================
  r.get('/quality/checklists', requirePerm('quality.read'), w((_req, res) => res.json((db.prepare('SELECT * FROM qa_checklists ORDER BY active DESC, area, name').all() as any[]).map(c => ({ ...c, items: JSON.parse(c.items), active: !!c.active })))));
  r.post('/quality/checklists', requirePerm('quality.close'), w((req, res) => {
    const b = parse(z.object({ name: z.string().trim().min(3).max(120), area: z.enum(AREAS), items: z.array(z.string().trim().min(3).max(200)).min(1).max(60) }), req.body);
    if (db.prepare('SELECT 1 FROM qa_checklists WHERE name=?').get(b.name)) throw conflict('A checklist with that name already exists.');
    const x = Number(db.prepare('INSERT INTO qa_checklists(name,area,items) VALUES(?,?,?)').run(b.name, b.area, JSON.stringify(b.items)).lastInsertRowid);
    audit(db, ctxOf(req), 'CREATE', 'qa_checklists', x, { after: b }); res.status(201).json({ id: x });
  }));
  r.post('/quality/checklists/:id/active', requirePerm('quality.close'), w((req, res) => {
    const c = db.prepare('SELECT * FROM qa_checklists WHERE id=?').get(id(req)) as any; if (!c) throw notFound(); const b = parse(z.object({ active: z.boolean() }), req.body);
    db.prepare('UPDATE qa_checklists SET active=? WHERE id=?').run(+b.active, c.id); audit(db, ctxOf(req), b.active ? 'ACTIVATE' : 'DEACTIVATE', 'qa_checklists', c.id, {}); res.json({ ok: true });
  }));
  r.get('/quality/inspections', requirePerm('quality.read'), w((req, res) => {
    res.json((db.prepare(`SELECT i.*, f.name farm_name, c.name checklist_name, u.name inspector_name, (SELECT COUNT(*) FROM qa_ncrs n WHERE n.inspection_id=i.id) ncrs FROM qa_inspections i JOIN farms f ON f.id=i.farm_id LEFT JOIN qa_checklists c ON c.id=i.checklist_id LEFT JOIN users u ON u.id=i.inspector_id
      WHERE ${farmSql(req.user!, 'i.farm_id')} ORDER BY i.insp_date DESC, i.id DESC LIMIT 500`).all() as any[]).map(x => ({ ...x, answers: JSON.parse(x.answers) })));
  }));
  r.post('/quality/inspections', requirePerm('quality.write'), w((req, res) => {
    const b = parse(z.object({ farm_id: z.number().int(), checklist_id: z.number().int(), subject: s(150), insp_date: dateStr, notes: s(1000), raise_ncrs: z.boolean().default(true),
      answers: z.array(z.object({ q: z.string().max(200), ok: z.boolean(), note: s(300) })).min(1) }), req.body);
    assertFarm(req.user!, b.farm_id); if (b.insp_date > today()) throw bad('An inspection cannot be dated in the future.');
    const c = db.prepare('SELECT * FROM qa_checklists WHERE id=? AND active=1').get(b.checklist_id) as any; if (!c) throw bad('Unknown or inactive checklist.');
    const qs: string[] = JSON.parse(c.items); if (b.answers.length !== qs.length || b.answers.some((a, i) => a.q !== qs[i])) throw bad('Answer every question on the checklist.');
    const fails = b.answers.filter(a => !a.ok); if (fails.some(f => !f.note)) throw bad('Add a note for every item that failed, saying what was found.');
    const score = Math.round((b.answers.length - fails.length) / b.answers.length * 1000) / 10;
    const out = db.transaction(() => { const no = nextSeq(db, 'qa_inspection', 'INS');
      const x = Number(db.prepare('INSERT INTO qa_inspections(insp_no,farm_id,checklist_id,area,subject,insp_date,answers,score,result,notes,inspector_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
        .run(no, b.farm_id, c.id, c.area, b.subject, b.insp_date, JSON.stringify(b.answers), score, fails.length ? 'FAIL' : 'PASS', b.notes, req.user!.id).lastInsertRowid);
      const ncrs: string[] = [];
      if (b.raise_ncrs) for (const f of fails) { const nn = nextSeq(db, 'qa_ncr', 'NCR');
        db.prepare("INSERT INTO qa_ncrs(ncr_no,farm_id,inspection_id,raised_date,area,description,severity,due_date,raised_by) VALUES(?,?,?,?,?,?,'MINOR',?,?)").run(nn, b.farm_id, x, b.insp_date, c.area, `${f.q} — ${f.note}`, addDays(b.insp_date, 7), req.user!.id); ncrs.push(nn); }
      audit(db, ctxOf(req), 'CREATE', 'qa_inspections', x, { farmId: b.farm_id, after: { no, score, ncrs } }); return { id: x, insp_no: no, score, result: fails.length ? 'FAIL' : 'PASS', ncrs }; })();
    res.status(201).json(out);
  }));
  const ncrSql = 'SELECT n.*, f.name farm_name, i.insp_no, u.name raised_by_name, ab.name action_by_name, cb.name closed_by_name FROM qa_ncrs n JOIN farms f ON f.id=n.farm_id LEFT JOIN qa_inspections i ON i.id=n.inspection_id LEFT JOIN users u ON u.id=n.raised_by LEFT JOIN users ab ON ab.id=n.action_by LEFT JOIN users cb ON cb.id=n.closed_by';
  const ncrRow = (n: any) => ({ ...n, overdue: n.status !== 'CLOSED' && !!n.due_date && n.due_date < today() });
  r.get('/quality/ncrs', requirePerm('quality.read'), w((req, res) => {
    const q = parse(z.object({ open: z.coerce.number().optional() }), req.query);
    res.json((db.prepare(`${ncrSql} WHERE ${farmSql(req.user!, 'n.farm_id')} ${q.open ? "AND n.status<>'CLOSED'" : ''} ORDER BY n.status='CLOSED', CASE n.severity WHEN 'CRITICAL' THEN 0 WHEN 'MAJOR' THEN 1 ELSE 2 END, n.due_date, n.id DESC LIMIT 500`).all() as any[]).map(ncrRow));
  }));
  r.post('/quality/ncrs', requirePerm('quality.write'), w((req, res) => {
    const b = parse(z.object({ farm_id: z.number().int(), area: z.enum(AREAS), raised_date: dateStr, description: z.string().trim().min(5).max(1000), severity: z.enum(['MINOR', 'MAJOR', 'CRITICAL']), owner: s(80), due_date: dateStr.nullish() }), req.body);
    assertFarm(req.user!, b.farm_id); if (b.due_date && b.due_date < b.raised_date) throw bad('The due date is before the date raised.');
    const out = db.transaction(() => { const no = nextSeq(db, 'qa_ncr', 'NCR');
      const x = Number(db.prepare('INSERT INTO qa_ncrs(ncr_no,farm_id,raised_date,area,description,severity,owner,due_date,raised_by) VALUES(?,?,?,?,?,?,?,?,?)').run(no, b.farm_id, b.raised_date, b.area, b.description, b.severity, b.owner,
        b.due_date ?? addDays(b.raised_date, b.severity === 'CRITICAL' ? 1 : b.severity === 'MAJOR' ? 3 : 7), req.user!.id).lastInsertRowid);
      audit(db, ctxOf(req), 'CREATE', 'qa_ncrs', x, { farmId: b.farm_id, after: b }); return { id: x, ncr_no: no }; })();
    res.status(201).json(out);
  }));
  const ncrOf = (req: Request) => { const n = db.prepare(`${ncrSql} WHERE n.id=?`).get(id(req)) as any; if (!n) throw notFound('NCR not found.'); assertFarm(req.user!, n.farm_id); return n; };
  r.post('/quality/ncrs/:id/action', requirePerm('quality.write'), w((req, res) => {
    const n = ncrOf(req); if (n.status === 'CLOSED') throw conflict('This NCR is closed.');
    const b = parse(z.object({ root_cause: z.string().trim().min(3).max(1000), corrective_action: z.string().trim().min(3).max(1000), action_date: dateStr, owner: s(80) }), req.body);
    if (b.action_date < n.raised_date) throw bad('The action date is before the NCR was raised.');
    db.prepare("UPDATE qa_ncrs SET root_cause=?, corrective_action=?, action_date=?, action_by=?, owner=COALESCE(?,owner), status='ACTION_TAKEN' WHERE id=?").run(b.root_cause, b.corrective_action, b.action_date, req.user!.id, b.owner, n.id);
    audit(db, ctxOf(req), 'ACTION', 'qa_ncrs', n.id, { farmId: n.farm_id, after: b }); res.json({ ok: true });
  }));
  r.post('/quality/ncrs/:id/close', requirePerm('quality.close'), w((req, res) => {
    const n = ncrOf(req); const b = parse(z.object({ effective: z.boolean(), verification_note: z.string().trim().min(3).max(1000) }), req.body);
    if (n.status !== 'ACTION_TAKEN') throw conflict(n.status === 'CLOSED' ? 'This NCR is already closed.' : 'Record the corrective action before closing.');
    if (n.action_by === req.user!.id) throw forbidden('Someone other than the person who took the corrective action must verify and close it.');
    if (b.effective) db.prepare("UPDATE qa_ncrs SET status='CLOSED', closed_by=?, closed_at=CURRENT_TIMESTAMP, verification_note=? WHERE id=?").run(req.user!.id, b.verification_note, n.id);
    else db.prepare("UPDATE qa_ncrs SET status='OPEN', verification_note=? WHERE id=?").run('Not effective: ' + b.verification_note, n.id);
    audit(db, ctxOf(req), b.effective ? 'CLOSE' : 'REOPEN', 'qa_ncrs', n.id, { farmId: n.farm_id, after: b }); res.json({ ok: true });
  }));

  // ================= SUMMARY (dashboard) =================
  r.get('/people-assets/summary', w((req, res) => {
    const u = req.user!; const out: any = {};
    if (u.permissions.has('hr.read')) { const t = today();
      out.people = { active: (db.prepare(`SELECT COUNT(*) c FROM employees e WHERE status='ACTIVE' AND ${farmSql(u, 'e.farm_id')}`).get() as any).c,
        present_today: (db.prepare(`SELECT COUNT(*) c FROM attendance a JOIN employees e ON e.id=a.employee_id WHERE a.work_date=? AND a.status IN ('PRESENT','HALF_DAY') AND ${farmSql(u, 'e.farm_id')}`).get(t) as any).c,
        on_leave: (db.prepare(`SELECT COUNT(*) c FROM leave_requests l JOIN employees e ON e.id=l.employee_id WHERE l.status='APPROVED' AND l.from_date<=? AND l.to_date>=? AND ${farmSql(u, 'e.farm_id')}`).get(t, t) as any).c,
        leave_pending: (db.prepare(`SELECT COUNT(*) c FROM leave_requests l JOIN employees e ON e.id=l.employee_id WHERE l.status='PENDING' AND ${farmSql(u, 'e.farm_id')}`).get() as any).c };
    }
    if (u.permissions.has('payroll.read')) out.payroll = { to_approve: (db.prepare(`SELECT COUNT(*) c FROM payroll_runs p WHERE status='DRAFT' AND ${farmSql(u, 'p.farm_id')}`).get() as any).c,
      to_pay: (db.prepare(`SELECT COUNT(*) c FROM payroll_runs p WHERE status='APPROVED' AND ${farmSql(u, 'p.farm_id')}`).get() as any).c,
      configured: (db.prepare('SELECT ssnit_employee_rate IS NOT NULL AND (SELECT COUNT(*) FROM paye_bands)>0 c FROM payroll_settings WHERE id=1').get() as any).c === 1 };
    if (u.permissions.has('equipment.read')) { const assets = (db.prepare(`SELECT a.* FROM assets a WHERE status<>'DISPOSED' AND ${farmSql(u, 'a.farm_id')}`).all() as any[]);
      let due = 0; for (const a of assets) for (const p of db.prepare('SELECT * FROM maintenance_plans WHERE asset_id=? AND active=1').all(a.id) as any[]) if (planDue(p, a).state === 'DUE') due++;
      out.equipment = { total: assets.length, under_repair: assets.filter(a => a.status === 'UNDER_REPAIR').length, service_due: due,
        open_work: (db.prepare(`SELECT COUNT(*) c FROM work_orders w JOIN assets a ON a.id=w.asset_id WHERE w.status IN ('OPEN','IN_PROGRESS') AND ${farmSql(u, 'a.farm_id')}`).get() as any).c }; }
    if (u.permissions.has('quality.read')) { const n = (db.prepare(`SELECT * FROM qa_ncrs n WHERE status<>'CLOSED' AND ${farmSql(u, 'n.farm_id')}`).all() as any[]).map(ncrRow);
      out.quality = { open_ncrs: n.length, overdue_ncrs: n.filter(x => x.overdue).length, critical: n.filter(x => x.severity === 'CRITICAL').length,
        last_score: (db.prepare(`SELECT ROUND(AVG(score),1) s FROM qa_inspections i WHERE insp_date>=? AND ${farmSql(u, 'i.farm_id')}`).get(addDays(today(), -30)) as any).s }; }
    res.json(out);
  }));
  return r;
}
