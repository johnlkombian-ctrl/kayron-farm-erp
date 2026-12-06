import { Router } from 'express';
import { z } from 'zod';
import { DB } from '../db';
import { audit, ctxOf } from '../audit';
import { bad, conflict, notFound } from '../errors';
import { dateStr, id, parse, w } from '../http';
import { assertFarm, farmSql, requirePerm } from '../security';
import { fromMinor, today } from '../money';
import * as inv from '../services/inventory';
import { nextSeq } from '../money';

const CATS = ['SEED', 'FERTILIZER', 'AGROCHEMICAL', 'POULTRY_FEED', 'LIVESTOCK_FEED', 'VET_MEDICINE', 'VACCINE', 'EQUIPMENT', 'SPARE_PART', 'FUEL', 'PACKAGING', 'HARVESTED_CROP', 'EGGS', 'POULTRY_PRODUCT', 'LIVESTOCK_PRODUCT'] as const;
const itemBody = z.object({ sku: z.string().trim().max(40).optional(), name: z.string().trim().min(2).max(150), category: z.enum(CATS), unit: z.string().trim().min(1).max(20).default('unit'),
  barcode: z.string().max(60).nullish(), track_batch: z.boolean().default(false), track_expiry: z.boolean().default(false), is_medicine: z.boolean().default(false),
  withdrawal_days: z.number().int().min(0).default(0), reorder_level: z.number().min(0).default(0), min_stock: z.number().min(0).default(0), max_stock: z.number().min(0).default(0),
  active: z.boolean().default(true), notes: z.string().max(300).nullish() });
const num = z.number().finite();

export function inventoryRoutes(db: DB) {
  const r = Router();
  const whFarm = (wid: number): number => { const x = db.prepare('SELECT farm_id FROM locations WHERE id=?').get(wid) as any; if (!x) throw notFound('Warehouse not found.'); return x.farm_id; };
  const actor = (req: any) => ({ id: req.user.id, username: req.user.username });
  const scopeWh = (req: any) => farmSql(req.user, 'l.farm_id');

  r.get('/items', requirePerm('inventory.read'), w((req, res) => {
    const q = parse(z.object({ q: z.string().optional(), category: z.string().optional(), include_inactive: z.string().optional() }), req.query);
    const rows = db.prepare(`SELECT i.*, COALESCE((SELECT SUM(v.qty) FROM stock_valuation v JOIN locations l ON l.id=v.warehouse_id WHERE v.item_id=i.id AND ${scopeWh(req)}),0) total_qty,
      COALESCE((SELECT SUM(v.value) FROM stock_valuation v JOIN locations l ON l.id=v.warehouse_id WHERE v.item_id=i.id AND ${scopeWh(req)}),0) total_value
      FROM items i WHERE (${q.include_inactive ? '1=1' : 'i.active=1'}) AND (@q IS NULL OR i.name LIKE '%'||@q||'%' OR i.sku LIKE '%'||@q||'%' OR i.barcode=@q) AND (@cat IS NULL OR i.category=@cat) ORDER BY i.name`)
      .all({ q: q.q ?? null, cat: q.category ?? null }) as any[];
    res.json(rows.map(x => ({ ...x, total_value: fromMinor(x.total_value), low_stock: x.reorder_level > 0 && x.total_qty <= x.reorder_level })));
  }));
  r.post('/items', requirePerm('inventory.items'), w((req, res) => {
    const b = parse(itemBody, req.body);
    const sku = b.sku || nextSeq(db, 'sku_' + b.category, b.category.slice(0, 3), 4);
    const iid = Number(db.prepare(`INSERT INTO items(sku,name,category,unit,barcode,track_batch,track_expiry,is_medicine,withdrawal_days,reorder_level,min_stock,max_stock,active,notes) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(sku, b.name, b.category, b.unit, b.barcode ?? null, +b.track_batch, +(b.track_expiry), +b.is_medicine, b.withdrawal_days, b.reorder_level, b.min_stock, b.max_stock, +b.active, b.notes ?? null).lastInsertRowid);
    audit(db, ctxOf(req), 'CREATE', 'items', iid, { after: { ...b, sku } }); res.status(201).json({ id: iid, sku });
  }));
  r.put('/items/:id', requirePerm('inventory.items'), w((req, res) => {
    const iid = id(req); const b = parse(itemBody.extend({ sku: z.string().trim().min(1).max(40) }), req.body);
    const before = db.prepare('SELECT * FROM items WHERE id=?').get(iid) as any; if (!before) throw notFound('Item not found.');
    if (before.category !== b.category && (db.prepare('SELECT COUNT(*) c FROM stock_movements WHERE item_id=?').get(iid) as any).c) throw conflict('Category cannot change after stock movements exist (it controls the accounting accounts).');
    db.prepare(`UPDATE items SET sku=?,name=?,category=?,unit=?,barcode=?,track_batch=?,track_expiry=?,is_medicine=?,withdrawal_days=?,reorder_level=?,min_stock=?,max_stock=?,active=?,notes=? WHERE id=?`)
      .run(b.sku, b.name, b.category, b.unit, b.barcode ?? null, +b.track_batch, +b.track_expiry, +b.is_medicine, b.withdrawal_days, b.reorder_level, b.min_stock, b.max_stock, +b.active, b.notes ?? null, iid);
    audit(db, ctxOf(req), 'UPDATE', 'items', iid, { before, after: b }); res.json({ ok: true });
  }));

  r.get('/stock', requirePerm('inventory.read'), w((req, res) => {
    const q = parse(z.object({ warehouse_id: z.coerce.number().int().optional(), item_id: z.coerce.number().int().optional(), farm_id: z.coerce.number().int().optional() }), req.query);
    if (q.farm_id) assertFarm(req.user!, q.farm_id);
    const rows = db.prepare(`SELECT sb.item_id,i.sku,i.name item_name,i.unit,i.category,sb.warehouse_id,l.name warehouse_name,l.farm_id,f.name farm_name,sb.batch_id,b.batch_no,b.expiry_date,b.recalled,sb.qty
      FROM stock_balances sb JOIN items i ON i.id=sb.item_id JOIN locations l ON l.id=sb.warehouse_id JOIN farms f ON f.id=l.farm_id JOIN batches b ON b.id=sb.batch_id
      WHERE sb.qty>0 AND ${scopeWh(req)} AND (@w IS NULL OR sb.warehouse_id=@w) AND (@i IS NULL OR sb.item_id=@i) AND (@f IS NULL OR l.farm_id=@f) ORDER BY i.name, b.expiry_date`)
      .all({ w: q.warehouse_id ?? null, i: q.item_id ?? null, f: q.farm_id ?? null }) as any[];
    const t = today();
    res.json(rows.map(x => ({ ...x, recalled: !!x.recalled, expired: !!x.expiry_date && x.expiry_date < t, status: x.recalled ? 'RECALLED' : (x.expiry_date && x.expiry_date < t) ? 'EXPIRED' : 'OK' })));
  }));
  r.get('/valuation', requirePerm('inventory.read'), w((req, res) => {
    const rows = db.prepare(`SELECT v.item_id,i.sku,i.name item_name,i.category,i.unit,v.warehouse_id,l.name warehouse_name,l.farm_id,f.name farm_name,v.qty,v.value FROM stock_valuation v
      JOIN items i ON i.id=v.item_id JOIN locations l ON l.id=v.warehouse_id JOIN farms f ON f.id=l.farm_id WHERE v.qty>0 AND ${scopeWh(req)} ORDER BY f.name,i.name`).all() as any[];
    const out = rows.map(x => ({ ...x, value: fromMinor(x.value), avg_cost: x.qty ? fromMinor(x.value) / x.qty : 0 }));
    res.json({ method: inv.method(db), total_value: Math.round(out.reduce((s, x) => s + x.value * 100, 0)) / 100, rows: out });
  }));
  r.get('/ledger', requirePerm('inventory.read'), w((req, res) => {
    const q = parse(z.object({ item_id: z.coerce.number().int().optional(), warehouse_id: z.coerce.number().int().optional(), from: dateStr.optional(), to: dateStr.optional(), limit: z.coerce.number().int().min(1).max(1000).default(200) }), req.query);
    const rows = db.prepare(`SELECT m.*, i.sku, i.name item_name, l.name warehouse_name, b.batch_no, u.username FROM stock_movements m JOIN items i ON i.id=m.item_id JOIN locations l ON l.id=m.warehouse_id
      JOIN batches b ON b.id=m.batch_id LEFT JOIN users u ON u.id=m.user_id WHERE ${farmSql(req.user!, 'm.farm_id')} AND (@i IS NULL OR m.item_id=@i) AND (@w IS NULL OR m.warehouse_id=@w)
      AND (@from IS NULL OR m.movement_date>=@from) AND (@to IS NULL OR m.movement_date<=@to) ORDER BY m.id DESC LIMIT @limit`)
      .all({ i: q.item_id ?? null, w: q.warehouse_id ?? null, from: q.from ?? null, to: q.to ?? null, limit: q.limit }) as any[];
    res.json(rows.map(x => ({ ...x, unit_cost: fromMinor(x.unit_cost), value: fromMinor(x.value) })));
  }));
  r.get('/batches', requirePerm('inventory.read'), w((req, res) => {
    const q = parse(z.object({ item_id: z.coerce.number().int().optional() }), req.query);
    res.json(db.prepare(`SELECT b.*, i.sku, i.name item_name FROM batches b JOIN items i ON i.id=b.item_id WHERE (@i IS NULL OR b.item_id=@i) ORDER BY b.expiry_date IS NULL, b.expiry_date LIMIT 500`).all({ i: q.item_id ?? null }));
  }));
  r.post('/batches/:id/recall', requirePerm('inventory.recall'), w((req, res) => {
    const b = parse(z.object({ recalled: z.boolean(), reason: z.string().max(300).optional() }), req.body); const bid = id(req);
    const before = inv.setRecall(db, bid, b.recalled, b.reason);
    audit(db, ctxOf(req), b.recalled ? 'RECALL_BATCH' : 'RELEASE_BATCH', 'batches', bid, { before: { recalled: before.recalled }, after: b }); res.json({ ok: true });
  }));
  r.get('/alerts', requirePerm('inventory.read'), w((req, res) => {
    const t = today(); const limit = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
    const low = db.prepare(`SELECT i.id,i.sku,i.name,i.unit,i.reorder_level,COALESCE(SUM(v.qty),0) qty FROM items i LEFT JOIN stock_valuation v ON v.item_id=i.id AND v.warehouse_id IN (SELECT l.id FROM locations l WHERE ${scopeWh(req)})
      WHERE i.active=1 AND i.reorder_level>0 GROUP BY i.id HAVING qty<=i.reorder_level ORDER BY qty`).all();
    const expiring = db.prepare(`SELECT i.sku,i.name item_name,b.batch_no,b.expiry_date,sb.qty,l.name warehouse_name FROM stock_balances sb JOIN batches b ON b.id=sb.batch_id JOIN items i ON i.id=sb.item_id JOIN locations l ON l.id=sb.warehouse_id
      WHERE sb.qty>0 AND b.expiry_date IS NOT NULL AND b.expiry_date BETWEEN ? AND ? AND ${scopeWh(req)} ORDER BY b.expiry_date`).all(t, limit);
    const expired = db.prepare(`SELECT i.sku,i.name item_name,b.batch_no,b.expiry_date,sb.qty,l.name warehouse_name FROM stock_balances sb JOIN batches b ON b.id=sb.batch_id JOIN items i ON i.id=sb.item_id JOIN locations l ON l.id=sb.warehouse_id
      WHERE sb.qty>0 AND b.expiry_date IS NOT NULL AND b.expiry_date<? AND ${scopeWh(req)} ORDER BY b.expiry_date`).all(t);
    const recalled = db.prepare(`SELECT i.sku,i.name item_name,b.batch_no,b.recall_reason,sb.qty,l.name warehouse_name FROM stock_balances sb JOIN batches b ON b.id=sb.batch_id JOIN items i ON i.id=sb.item_id JOIN locations l ON l.id=sb.warehouse_id
      WHERE sb.qty>0 AND b.recalled=1 AND ${scopeWh(req)}`).all();
    res.json({ low_stock: low, expiring_soon: expiring, expired_on_hand: expired, recalled_on_hand: recalled });
  }));

  // ----- operations -----
  const common = { warehouse_id: z.number().int(), item_id: z.number().int(), qty: num, movement_date: dateStr.default(() => today()), reference: z.string().max(100).nullish(), notes: z.string().max(300).nullish() };
  r.post('/receive', requirePerm('inventory.receive'), w((req, res) => {
    const b = parse(z.object({ ...common, unit_cost: num.min(0), batch_no: z.string().max(60).nullish(), expiry_date: dateStr.nullish(), manufacture_date: dateStr.nullish(), supplier_name: z.string().max(120).nullish(),
      credit_account_code: z.string().max(10).optional(), type: z.enum(['RECEIPT', 'OPENING', 'RETURN_IN']).default('RECEIPT'), related_activity: z.string().max(100).nullish(), cost_centre_id: z.number().int().nullish() }), req.body);
    assertFarm(req.user!, whFarm(b.warehouse_id));
    const out = db.transaction(() => { const o = inv.receiveStock(db, actor(req), b as any); audit(db, ctxOf(req), 'STOCK_RECEIVE', 'stock_movements', o.movement_id, { farmId: whFarm(b.warehouse_id), after: b }); return o; })();
    res.status(201).json(out);
  }));
  r.post('/issue', requirePerm('inventory.issue'), w((req, res) => {
    const b = parse(z.object({ ...common, batch_id: z.number().int().nullish(), type: z.enum(['ISSUE', 'DAMAGE', 'SPOILAGE', 'EXPIRED']).default('ISSUE'), related_activity: z.string().max(100).nullish(),
      cost_account_code: z.string().max(10).optional(), cost_centre_id: z.number().int().nullish() }), req.body);
    assertFarm(req.user!, whFarm(b.warehouse_id));
    if (b.type !== 'ISSUE' && !req.user!.permissions.has('inventory.adjust')) throw bad('Write-offs (damage, spoilage, expired) need the stock adjustment permission.');
    const out = db.transaction(() => { const o = inv.issueStock(db, actor(req), b as any); audit(db, ctxOf(req), 'STOCK_' + b.type, 'stock_movements', o.movement_ids[0], { farmId: whFarm(b.warehouse_id), after: b }); return o; })();
    res.status(201).json(out);
  }));
  const adjBody = z.object({ warehouse_id: z.number().int(), reason_type: z.enum(['COUNT_VARIANCE', 'DAMAGE', 'SPOILAGE', 'EXPIRED', 'CORRECTION', 'FOUND']), notes: z.string().max(300).nullish(),
    lines: z.array(z.object({ item_id: z.number().int(), batch_id: z.number().int().nullish(), qty_delta: num, unit_cost: num.min(0).nullish() })).min(1) });
  r.post('/adjustments', requirePerm('inventory.adjust'), w((req, res) => {
    const b = parse(adjBody, req.body); assertFarm(req.user!, whFarm(b.warehouse_id));
    const out = db.transaction(() => { const o = inv.createAdjustment(db, actor(req), b, true); audit(db, ctxOf(req), 'ADJUSTMENT_' + o.status, 'stock_adjustments', o.id, { farmId: whFarm(b.warehouse_id), after: b }); return o; })();
    res.status(201).json(out);
  }));
  r.get('/adjustments', requirePerm('inventory.read'), w((req, res) => {
    const rows = db.prepare(`SELECT a.*, l.name warehouse_name, ru.username requested_by_name, au.username approved_by_name FROM stock_adjustments a JOIN locations l ON l.id=a.warehouse_id
      JOIN users ru ON ru.id=a.requested_by LEFT JOIN users au ON au.id=a.approved_by WHERE ${farmSql(req.user!, 'a.farm_id')} ORDER BY a.id DESC LIMIT 200`).all() as any[];
    res.json(rows.map(a => ({ ...a, total_value: fromMinor(a.total_value), lines: db.prepare('SELECT sl.*, i.sku, i.name item_name FROM stock_adjustment_lines sl JOIN items i ON i.id=sl.item_id WHERE adjustment_id=?').all(a.id) })));
  }));
  r.post('/adjustments/:id/decide', requirePerm('inventory.approve'), w((req, res) => {
    const aid = id(req); const b = parse(z.object({ approve: z.boolean(), reason: z.string().max(300).optional() }), req.body);
    const a = db.prepare('SELECT * FROM stock_adjustments WHERE id=?').get(aid) as any; if (!a) throw notFound('Adjustment not found.'); assertFarm(req.user!, a.farm_id);
    const out = db.transaction(() => { const o = inv.decideAdjustment(db, actor(req), aid, b.approve, b.reason); audit(db, ctxOf(req), 'ADJUSTMENT_' + o.status, 'stock_adjustments', aid, { farmId: a.farm_id, after: b }); return o; })();
    res.json(out);
  }));
  r.post('/stocktake/preview', requirePerm('inventory.adjust'), w((req, res) => {
    const b = parse(z.object({ warehouse_id: z.number().int(), counts: z.array(z.object({ item_id: z.number().int(), batch_id: z.number().int(), counted_qty: num.min(0) })).min(1) }), req.body);
    assertFarm(req.user!, whFarm(b.warehouse_id)); res.json(inv.stocktakeVariances(db, b.warehouse_id, b.counts));
  }));
  r.post('/stocktake/submit', requirePerm('inventory.adjust'), w((req, res) => {
    const b = parse(z.object({ warehouse_id: z.number().int(), notes: z.string().max(300).optional(), counts: z.array(z.object({ item_id: z.number().int(), batch_id: z.number().int(), counted_qty: num.min(0) })).min(1) }), req.body);
    assertFarm(req.user!, whFarm(b.warehouse_id));
    const lines = inv.stocktakeVariances(db, b.warehouse_id, b.counts).filter(v => v.variance !== 0).map(v => ({ item_id: v.item_id, batch_id: v.batch_id, qty_delta: v.variance }));
    if (!lines.length) return void res.json({ status: 'NO_VARIANCE' });
    const out = db.transaction(() => { const o = inv.createAdjustment(db, actor(req), { warehouse_id: b.warehouse_id, reason_type: 'COUNT_VARIANCE', notes: b.notes ?? 'Stocktake', lines }, true); audit(db, ctxOf(req), 'STOCKTAKE_' + o.status, 'stock_adjustments', o.id, { farmId: whFarm(b.warehouse_id), after: b }); return o; })();
    res.status(201).json(out);
  }));

  // ----- transfers -----
  r.get('/transfers', requirePerm('inventory.read'), w((req, res) => {
    const u = req.user!; const scope = u.allFarms ? '1=1' : `(t.from_farm_id IN (${u.farmIds.join(',') || '0'}) OR t.to_farm_id IN (${u.farmIds.join(',') || '0'}))`;
    const rows = db.prepare(`SELECT t.*, fw.name from_warehouse, tw.name to_warehouse, ff.name from_farm, tf.name to_farm, ru.username requested_by_name FROM stock_transfers t JOIN locations fw ON fw.id=t.from_warehouse_id JOIN locations tw ON tw.id=t.to_warehouse_id
      JOIN farms ff ON ff.id=t.from_farm_id JOIN farms tf ON tf.id=t.to_farm_id JOIN users ru ON ru.id=t.requested_by WHERE ${scope} ORDER BY t.id DESC LIMIT 200`).all() as any[];
    res.json(rows.map(t => ({ ...t, lines: (db.prepare('SELECT tl.*, i.sku, i.name item_name FROM stock_transfer_lines tl JOIN items i ON i.id=tl.item_id WHERE transfer_id=?').all(t.id) as any[]).map(l => ({ ...l, dispatched_value: l.dispatched_value == null ? null : fromMinor(l.dispatched_value), received_value: l.received_value == null ? null : fromMinor(l.received_value) })) })));
  }));
  const getT = (tid: number) => { const t = db.prepare('SELECT * FROM stock_transfers WHERE id=?').get(tid) as any; if (!t) throw notFound('Transfer not found.'); return t; };
  r.post('/transfers', requirePerm('inventory.transfer'), w((req, res) => {
    const b = parse(z.object({ from_warehouse_id: z.number().int(), to_warehouse_id: z.number().int(), reason: z.string().max(200).optional(), notes: z.string().max(300).optional(),
      lines: z.array(z.object({ item_id: z.number().int(), batch_id: z.number().int().nullish(), qty: num.positive() })).min(1) }), req.body);
    assertFarm(req.user!, whFarm(b.from_warehouse_id)); whFarm(b.to_warehouse_id);
    const keys = b.lines.map(l => `${l.item_id}|${l.batch_id ?? ''}`); if (new Set(b.lines.map(l => l.item_id)).size !== b.lines.length) throw bad('Each item may appear once per transfer; combine quantities into one line.');
    void keys;
    const out = db.transaction(() => { const o = inv.createTransfer(db, actor(req), b); audit(db, ctxOf(req), 'TRANSFER_CREATE', 'stock_transfers', o.id, { farmId: whFarm(b.from_warehouse_id), after: b }); return o; })();
    res.status(201).json(out);
  }));
  r.post('/transfers/:id/decide', requirePerm('inventory.approve'), w((req, res) => {
    const tid = id(req); const b = parse(z.object({ approve: z.boolean(), reason: z.string().max(300).optional() }), req.body); const t = getT(tid); assertFarm(req.user!, t.from_farm_id);
    const out = db.transaction(() => { const o = inv.decideTransfer(db, actor(req), tid, b.approve, b.reason); audit(db, ctxOf(req), 'TRANSFER_' + o.status, 'stock_transfers', tid, { farmId: t.from_farm_id, after: b }); return o; })();
    res.json(out);
  }));
  r.post('/transfers/:id/dispatch', requirePerm('inventory.transfer'), w((req, res) => {
    const tid = id(req); const t = getT(tid); assertFarm(req.user!, t.from_farm_id);
    const out = db.transaction(() => { const o = inv.dispatchTransfer(db, actor(req), tid); audit(db, ctxOf(req), 'TRANSFER_DISPATCH', 'stock_transfers', tid, { farmId: t.from_farm_id }); return o; })();
    res.json(out);
  }));
  r.post('/transfers/:id/receive', requirePerm('inventory.transfer'), w((req, res) => {
    const tid = id(req); const b = parse(z.object({ lines: z.array(z.object({ line_id: z.number().int(), received_qty: num.min(0) })).optional() }), req.body ?? {}); const t = getT(tid); assertFarm(req.user!, t.to_farm_id);
    const out = db.transaction(() => { const o = inv.receiveTransfer(db, actor(req), tid, b.lines); audit(db, ctxOf(req), 'TRANSFER_RECEIVE', 'stock_transfers', tid, { farmId: t.to_farm_id, after: b }); return o; })();
    res.json(out);
  }));
  return r;
}
