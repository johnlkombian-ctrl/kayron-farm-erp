import { DB } from '../db';
import { bad, conflict, notFound } from '../errors';
import { EPS, fromMinor, isDate, nextSeq, round3, toMinor, today } from '../money';
import { postNew } from './accounting';

export const CATEGORY_ACCOUNTS: Record<string, { inv: string; exp: string }> = {
  SEED: { inv: '1210', exp: '5010' }, FERTILIZER: { inv: '1210', exp: '5020' }, AGROCHEMICAL: { inv: '1210', exp: '5020' },
  POULTRY_FEED: { inv: '1220', exp: '5100' }, LIVESTOCK_FEED: { inv: '1220', exp: '5100' },
  VET_MEDICINE: { inv: '1230', exp: '5200' }, VACCINE: { inv: '1230', exp: '5200' },
  EQUIPMENT: { inv: '1240', exp: '5500' }, SPARE_PART: { inv: '1240', exp: '5500' }, FUEL: { inv: '1240', exp: '5400' }, PACKAGING: { inv: '1240', exp: '5700' },
  HARVESTED_CROP: { inv: '1250', exp: '5000' }, EGGS: { inv: '1250', exp: '5000' }, POULTRY_PRODUCT: { inv: '1250', exp: '5000' }, LIVESTOCK_PRODUCT: { inv: '1250', exp: '5000' },
};
export const LOSS_ACCOUNT = '5900', GAIN_ACCOUNT = '4310', IN_TRANSIT = '1160';
export interface Actor { id: number; username: string }
export const method = (db: DB): 'FIFO' | 'WAC' => (db.prepare('SELECT valuation_method m FROM company WHERE id=1').get() as any).m;

function warehouse(db: DB, id: number) {
  const w = db.prepare('SELECT * FROM locations WHERE id=?').get(id) as any;
  if (!w) throw notFound('Warehouse not found.');
  if (!['WAREHOUSE', 'STORE'].includes(w.type)) throw bad('Stock can only be held in a warehouse or store.');
  if (!w.active) throw bad(`Warehouse ${w.name} is inactive.`);
  return w;
}
function item(db: DB, id: number) {
  const i = db.prepare('SELECT * FROM items WHERE id=?').get(id) as any;
  if (!i) throw notFound('Item not found.');
  if (!i.active) throw bad(`Item ${i.sku} is inactive.`);
  return i;
}
function qtyOf(q: unknown): number {
  const n = round3(Number(q));
  if (!isFinite(n) || n <= 0) throw bad('Quantity must be greater than zero.');
  return n;
}
function checkDate(d: string) { if (!isDate(d)) throw bad('Invalid date (use YYYY-MM-DD).'); }

export function ensureBatch(db: DB, it: any, batchNo?: string | null, expiry?: string | null, mfg?: string | null, supplier?: string | null) {
  if (it.track_batch && !batchNo) throw bad(`Item ${it.sku} is batch-tracked: a batch number is required.`);
  if (it.track_expiry && !expiry) throw bad(`Item ${it.sku} is expiry-tracked: an expiry date is required.`);
  const no = (batchNo || '-').trim();
  let b = db.prepare('SELECT * FROM batches WHERE item_id=? AND batch_no=?').get(it.id, no) as any;
  if (b) {
    if (expiry && b.expiry_date && b.expiry_date !== expiry) throw conflict(`Batch ${no} already exists with a different expiry date (${b.expiry_date}).`);
    return b;
  }
  const r = db.prepare('INSERT INTO batches(item_id,batch_no,expiry_date,manufacture_date,supplier_name) VALUES(?,?,?,?,?)').run(it.id, no, expiry || null, mfg || null, supplier || null);
  return db.prepare('SELECT * FROM batches WHERE id=?').get(r.lastInsertRowid) as any;
}

export interface Pending {
  type: string; item_id: number; warehouse_id: number; batch_id: number; farm_id: number; qty: number; unit_cost: number; value: number;
  date: string; reference?: string | null; related_activity?: string | null; cost_centre_id?: number | null; notes?: string | null;
  approval_id?: number | null; transfer_id?: number | null; adjustment_id?: number | null;
}
function applyIn(db: DB, p: { it: any; w: any; batchId: number; qty: number; unitCostMinor: number; date: string; type: string } & Partial<Pending>): Pending {
  const value = Math.round(p.qty * p.unitCostMinor);
  db.prepare(`INSERT INTO stock_balances(item_id,warehouse_id,batch_id,qty) VALUES(?,?,?,?)
    ON CONFLICT(item_id,warehouse_id,batch_id) DO UPDATE SET qty=ROUND(qty+excluded.qty,3)`).run(p.it.id, p.w.id, p.batchId, p.qty);
  db.prepare('INSERT INTO stock_layers(item_id,warehouse_id,batch_id,received_date,qty_remaining,unit_cost) VALUES(?,?,?,?,?,?)')
    .run(p.it.id, p.w.id, p.batchId, p.date, p.qty, p.unitCostMinor);
  db.prepare(`INSERT INTO stock_valuation(item_id,warehouse_id,qty,value) VALUES(?,?,?,?)
    ON CONFLICT(item_id,warehouse_id) DO UPDATE SET qty=ROUND(qty+excluded.qty,3), value=value+excluded.value`).run(p.it.id, p.w.id, p.qty, value);
  return { type: p.type, item_id: p.it.id, warehouse_id: p.w.id, batch_id: p.batchId, farm_id: p.w.farm_id, qty: p.qty, unit_cost: p.unitCostMinor, value,
    date: p.date, reference: p.reference, related_activity: p.related_activity, cost_centre_id: p.cost_centre_id, notes: p.notes,
    approval_id: p.approval_id, transfer_id: p.transfer_id, adjustment_id: p.adjustment_id };
}
interface OutOpts { it: any; w: any; qty: number; batchId?: number | null; date: string; type: string; allowExpired?: boolean; allowRecalled?: boolean } 
function applyOut(db: DB, o: OutOpts & Partial<Pending>): Pending[] {
  const m = method(db);
  const rows = db.prepare(`SELECT sb.batch_id, sb.qty, b.expiry_date, b.recalled, b.batch_no, b.recall_reason FROM stock_balances sb JOIN batches b ON b.id=sb.batch_id
    WHERE sb.item_id=? AND sb.warehouse_id=? AND sb.qty>0 ${o.batchId ? 'AND sb.batch_id=?' : ''}
    ORDER BY (b.expiry_date IS NULL), b.expiry_date, b.id`).all(...(o.batchId ? [o.it.id, o.w.id, o.batchId] : [o.it.id, o.w.id])) as any[];
  const expired = (r: any) => !!r.expiry_date && r.expiry_date < o.date;
  const eligible: any[] = []; let blockedQty = 0; let blockedWhy = '';
  for (const r of rows) {
    if (expired(r) && !o.allowExpired) { blockedQty += r.qty; blockedWhy = `batch ${r.batch_no} expired on ${r.expiry_date}`; continue; }
    if (r.recalled && !o.allowRecalled) { blockedQty += r.qty; blockedWhy = `batch ${r.batch_no} is recalled${r.recall_reason ? ' (' + r.recall_reason + ')' : ''}`; continue; }
    eligible.push(r);
  }
  const avail = round3(eligible.reduce((s, r) => s + r.qty, 0));
  if (o.qty - avail > EPS) {
    if (o.batchId && blockedQty > 0) throw conflict(`Cannot issue: ${blockedWhy}.`, 'BATCH_BLOCKED');
    throw conflict(`Insufficient stock for ${o.it.sku} in ${o.w.name}: requested ${o.qty}, available ${avail}` +
      (blockedQty > 0 ? ` (${round3(blockedQty)} more is blocked: ${blockedWhy})` : '') + '.', blockedQty > 0 ? 'BATCH_BLOCKED' : 'INSUFFICIENT_STOCK');
  }
  const out: Pending[] = []; let need = o.qty;
  for (const r of eligible) {
    if (need <= EPS) break;
    const take = round3(Math.min(need, r.qty)); need = round3(need - take);
    const pool = db.prepare('SELECT qty,value FROM stock_valuation WHERE item_id=? AND warehouse_id=?').get(o.it.id, o.w.id) as any;
    // consume layers FIFO within the batch (quantity tracking for both methods)
    const layers = db.prepare('SELECT id,qty_remaining,unit_cost FROM stock_layers WHERE item_id=? AND warehouse_id=? AND batch_id=? AND qty_remaining>0 ORDER BY received_date,id')
      .all(o.it.id, o.w.id, r.batch_id) as any[];
    let left = take, raw = 0;
    for (const L of layers) {
      if (left <= EPS) break;
      const t = round3(Math.min(left, L.qty_remaining)); left = round3(left - t); raw += t * L.unit_cost;
      db.prepare('UPDATE stock_layers SET qty_remaining=? WHERE id=?').run(round3(L.qty_remaining - t), L.id);
    }
    let value: number;
    if (round3(pool.qty - take) <= EPS) value = pool.value;                       // last units carry the remainder exactly
    else if (m === 'WAC') value = Math.round(take * pool.value / pool.qty);
    else value = Math.round(raw);
    value = Math.max(0, Math.min(value, pool.value));
    db.prepare('UPDATE stock_balances SET qty=? WHERE item_id=? AND warehouse_id=? AND batch_id=?').run(round3(r.qty - take), o.it.id, o.w.id, r.batch_id);
    db.prepare('UPDATE stock_valuation SET qty=?, value=? WHERE item_id=? AND warehouse_id=?').run(round3(pool.qty - take), pool.value - value, o.it.id, o.w.id);
    out.push({ type: o.type, item_id: o.it.id, warehouse_id: o.w.id, batch_id: r.batch_id, farm_id: o.w.farm_id, qty: -take, unit_cost: value / take, value: -value,
      date: o.date, reference: o.reference, related_activity: o.related_activity, cost_centre_id: o.cost_centre_id, notes: o.notes,
      approval_id: o.approval_id, transfer_id: o.transfer_id, adjustment_id: o.adjustment_id });
  }
  return out;
}
function flush(db: DB, actor: Actor, rows: Pending[], journalId: number | null): number[] {
  const ins = db.prepare(`INSERT INTO stock_movements(movement_no,movement_date,type,item_id,warehouse_id,batch_id,farm_id,qty,unit_cost,value,reference,related_activity,cost_centre_id,notes,user_id,approval_id,transfer_id,adjustment_id,journal_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  return rows.map(r => Number(ins.run(nextSeq(db, 'movement', 'MV'), r.date, r.type, r.item_id, r.warehouse_id, r.batch_id, r.farm_id, r.qty, r.unit_cost, r.value,
    r.reference ?? null, r.related_activity ?? null, r.cost_centre_id ?? null, r.notes ?? null, actor.id, r.approval_id ?? null, r.transfer_id ?? null, r.adjustment_id ?? null, journalId).lastInsertRowid));
}
const invAcct = (it: any) => CATEGORY_ACCOUNTS[it.category].inv;
function checkCostCentre(db: DB, id?: number | null) { if (id && !db.prepare('SELECT 1 FROM cost_centres WHERE id=? AND active=1').get(id)) throw bad('Unknown cost centre.'); }
const mergeLines = (ls: { account_code: string; debit?: number; credit?: number; farm_id?: number | null; cost_centre_id?: number | null; memo?: string }[]) => {
  const m = new Map<string, any>();
  for (const l of ls) { const k = `${l.account_code}|${l.farm_id ?? ''}|${l.cost_centre_id ?? ''}|${l.debit ? 'D' : 'C'}`; const e = m.get(k); if (e) { e.debit += l.debit || 0; e.credit += l.credit || 0; } else m.set(k, { ...l, debit: l.debit || 0, credit: l.credit || 0 }); }
  return [...m.values()].filter(l => l.debit > 0 || l.credit > 0);
};

// ---------------- receive ----------------
export interface ReceiveInput {
  warehouse_id: number; item_id: number; qty: number; unit_cost: number; movement_date: string; batch_no?: string | null; expiry_date?: string | null;
  manufacture_date?: string | null; supplier_name?: string | null; reference?: string | null; notes?: string | null; credit_account_code?: string;
  type?: 'RECEIPT' | 'OPENING' | 'RETURN_IN'; related_activity?: string | null; cost_centre_id?: number | null;
}
export function receiveStock(db: DB, actor: Actor, i: ReceiveInput) {
  checkDate(i.movement_date);
  const w = warehouse(db, i.warehouse_id), it = item(db, i.item_id), qty = qtyOf(i.qty);
  const type = i.type || 'RECEIPT';
  if (!(Number(i.unit_cost) >= 0)) throw bad('Unit cost cannot be negative.');
  if (i.expiry_date && !isDate(i.expiry_date)) throw bad('Invalid expiry date.');
  if (i.expiry_date && i.expiry_date < i.movement_date && type !== 'OPENING') throw conflict('Cannot receive stock that is already expired.', 'BATCH_BLOCKED');
  checkCostCentre(db, i.cost_centre_id);
  const b = ensureBatch(db, it, i.batch_no, i.expiry_date, i.manufacture_date, i.supplier_name);
  if (b.recalled) throw conflict(`Batch ${b.batch_no} is recalled and cannot receive stock.`, 'BATCH_BLOCKED');
  const unitMinor = Number(i.unit_cost) * 100;
  const credit = i.credit_account_code || (type === 'OPENING' ? '3200' : type === 'RETURN_IN' ? CATEGORY_ACCOUNTS[it.category].exp : '2000');
  if (Object.values(CATEGORY_ACCOUNTS).some(a => a.inv === credit)) throw bad('The credit account cannot be an inventory account.');
  const pend = applyIn(db, { it, w, batchId: b.id, qty, unitCostMinor: unitMinor, date: i.movement_date, type, reference: i.reference, notes: i.notes,
    related_activity: i.related_activity, cost_centre_id: i.cost_centre_id });
  let jid: number | null = null;
  if (pend.value > 0) jid = postNew(db, { date: i.movement_date, description: `Stock ${type.toLowerCase()}: ${it.sku} ${it.name} x ${qty} into ${w.name}`, source_type: 'STOCK', farm_id: w.farm_id,
    reference: i.reference ?? null, user_id: actor.id, lines: [
      { account_code: invAcct(it), debit: pend.value, farm_id: w.farm_id }, { account_code: credit, credit: pend.value, farm_id: w.farm_id, cost_centre_id: i.cost_centre_id }] });
  const [mid] = flush(db, actor, [pend], jid);
  return { movement_id: mid, journal_id: jid, value: fromMinor(pend.value), batch_id: b.id };
}

// ---------------- issue / write-off ----------------
export interface IssueInput {
  warehouse_id: number; item_id: number; qty: number; movement_date: string; batch_id?: number | null; type?: 'ISSUE' | 'DAMAGE' | 'SPOILAGE' | 'EXPIRED';
  reference?: string | null; related_activity?: string | null; cost_account_code?: string; cost_centre_id?: number | null; notes?: string | null;
}
export function issueStock(db: DB, actor: Actor, i: IssueInput) {
  checkDate(i.movement_date);
  const w = warehouse(db, i.warehouse_id), it = item(db, i.item_id), qty = qtyOf(i.qty), type = i.type || 'ISSUE';
  checkCostCentre(db, i.cost_centre_id);
  const writeOff = type !== 'ISSUE';
  const rows = applyOut(db, { it, w, qty, batchId: i.batch_id, date: i.movement_date, type, allowExpired: type === 'EXPIRED', allowRecalled: writeOff,
    reference: i.reference, related_activity: i.related_activity, cost_centre_id: i.cost_centre_id, notes: i.notes });
  const total = rows.reduce((s, r) => s - r.value, 0);
  const expense = writeOff ? LOSS_ACCOUNT : (i.cost_account_code || CATEGORY_ACCOUNTS[it.category].exp);
  let jid: number | null = null;
  if (total > 0) jid = postNew(db, { date: i.movement_date, description: `Stock ${type.toLowerCase()}: ${it.sku} ${it.name} x ${qty} from ${w.name}${i.related_activity ? ' for ' + i.related_activity : ''}`,
    source_type: 'STOCK', farm_id: w.farm_id, reference: i.reference ?? null, user_id: actor.id,
    lines: [{ account_code: expense, debit: total, farm_id: w.farm_id, cost_centre_id: i.cost_centre_id }, { account_code: invAcct(it), credit: total, farm_id: w.farm_id }] });
  const ids = flush(db, actor, rows, jid);
  return { movement_ids: ids, journal_id: jid, value: fromMinor(total), unit_cost: fromMinor(total) / qty };
}

// ---------------- adjustments (with approval) ----------------
export interface AdjLine { item_id: number; batch_id?: number | null; qty_delta: number; unit_cost?: number | null }
export interface AdjInput { warehouse_id: number; reason_type: string; notes?: string | null; lines: AdjLine[] }
function avgCostMinor(db: DB, itemId: number, whId: number): number {
  const p = db.prepare('SELECT qty,value FROM stock_valuation WHERE item_id=? AND warehouse_id=?').get(itemId, whId) as any;
  return p && p.qty > EPS ? p.value / p.qty : 0;
}
export function createAdjustment(db: DB, actor: Actor, i: AdjInput, canAutoPost: boolean) {
  const w = warehouse(db, i.warehouse_id);
  if (!i.lines?.length) throw bad('Add at least one line.');
  if (!['COUNT_VARIANCE', 'DAMAGE', 'SPOILAGE', 'EXPIRED', 'CORRECTION', 'FOUND'].includes(i.reason_type)) throw bad('Invalid reason type.');
  let est = 0;
  for (const l of i.lines) {
    const it = item(db, l.item_id); const d = round3(Number(l.qty_delta));
    if (!d) throw bad('Quantity change cannot be zero.');
    if (d > 0 && it.track_batch && !l.batch_id) throw bad(`Item ${it.sku} is batch-tracked: choose the batch.`);
    est += Math.round(Math.abs(d) * (l.unit_cost != null ? l.unit_cost * 100 : avgCostMinor(db, it.id, w.id)));
  }
  const threshold = (db.prepare('SELECT adjustment_approval_threshold t FROM company WHERE id=1').get() as any).t;
  const now = new Date().toISOString();
  const no = nextSeq(db, 'adjustment', 'ADJ');
  const aid = Number(db.prepare(`INSERT INTO stock_adjustments(adj_no,warehouse_id,farm_id,reason_type,status,total_value,notes,requested_by,requested_at) VALUES(?,?,?,?,?,?,?,?,?)`)
    .run(no, w.id, w.farm_id, i.reason_type, 'PENDING_APPROVAL', est, i.notes ?? null, actor.id, now).lastInsertRowid);
  const insL = db.prepare('INSERT INTO stock_adjustment_lines(adjustment_id,item_id,batch_id,qty_delta,unit_cost) VALUES(?,?,?,?,?)');
  for (const l of i.lines) insL.run(aid, l.item_id, l.batch_id ?? null, round3(Number(l.qty_delta)), l.unit_cost != null ? l.unit_cost * 100 : null);
  if (est <= threshold && canAutoPost) { postAdjustment(db, actor, aid, null); return { id: aid, adj_no: no, status: 'POSTED', estimated_value: fromMinor(est) }; }
  const ap = db.prepare('INSERT INTO approvals(entity,entity_id,farm_id,requested_by) VALUES(?,?,?,?)').run('stock_adjustment', aid, w.farm_id, actor.id);
  db.prepare('UPDATE stock_adjustments SET approval_id=? WHERE id=?').run(ap.lastInsertRowid, aid);
  return { id: aid, adj_no: no, status: 'PENDING_APPROVAL', estimated_value: fromMinor(est) };
}
export function decideAdjustment(db: DB, approver: Actor, id: number, approve: boolean, reason?: string) {
  const a = db.prepare('SELECT * FROM stock_adjustments WHERE id=?').get(id) as any;
  if (!a) throw notFound('Adjustment not found.');
  if (a.status !== 'PENDING_APPROVAL') throw conflict(`Adjustment is already ${a.status}.`);
  if (a.requested_by === approver.id) throw conflict('The requester cannot approve their own adjustment (segregation of duties).', 'SEGREGATION');
  if (!approve && !reason?.trim()) throw bad('Please give a reason for rejection.');
  const now = new Date().toISOString();
  db.prepare('UPDATE approvals SET approver_id=?, decision=?, decided_at=?, reason=? WHERE id=?').run(approver.id, approve ? 'APPROVED' : 'REJECTED', now, reason ?? null, a.approval_id);
  if (!approve) { db.prepare("UPDATE stock_adjustments SET status='REJECTED', approved_by=?, decided_at=?, decision_reason=? WHERE id=?").run(approver.id, now, reason, id); return { status: 'REJECTED' }; }
  postAdjustment(db, approver, id, a.approval_id);
  db.prepare('UPDATE stock_adjustments SET approved_by=?, decided_at=?, decision_reason=? WHERE id=?').run(approver.id, now, reason ?? null, id);
  return { status: 'POSTED' };
}
function postAdjustment(db: DB, actor: Actor, id: number, approvalId: number | null) {
  const a = db.prepare('SELECT * FROM stock_adjustments WHERE id=?').get(id) as any;
  const w = warehouse(db, a.warehouse_id);
  const lines = db.prepare('SELECT * FROM stock_adjustment_lines WHERE adjustment_id=?').all(id) as any[];
  const date = today(); const pend: Pending[] = []; const jl: any[] = [];
  const outType = a.reason_type === 'DAMAGE' ? 'DAMAGE' : a.reason_type === 'SPOILAGE' ? 'SPOILAGE' : a.reason_type === 'EXPIRED' ? 'EXPIRED' : 'ADJUST_OUT';
  for (const l of lines) {
    const it = item(db, l.item_id);
    if (l.qty_delta < 0) {
      const rows = applyOut(db, { it, w, qty: round3(-l.qty_delta), batchId: l.batch_id, date, type: outType, allowExpired: true, allowRecalled: true, adjustment_id: id, approval_id: approvalId, notes: a.notes, reference: a.adj_no });
      const v = rows.reduce((s, r) => s - r.value, 0); pend.push(...rows);
      if (v > 0) jl.push({ account_code: LOSS_ACCOUNT, debit: v, farm_id: w.farm_id }, { account_code: invAcct(it), credit: v, farm_id: w.farm_id });
    } else {
      const b = ensureBatch(db, it, l.batch_id ? (db.prepare('SELECT batch_no FROM batches WHERE id=?').get(l.batch_id) as any).batch_no : null,
        l.batch_id ? (db.prepare('SELECT expiry_date FROM batches WHERE id=?').get(l.batch_id) as any).expiry_date : null);
      const uc = l.unit_cost != null ? l.unit_cost : avgCostMinor(db, it.id, w.id);
      const p = applyIn(db, { it, w, batchId: b.id, qty: l.qty_delta, unitCostMinor: uc, date, type: 'ADJUST_IN', adjustment_id: id, approval_id: approvalId, notes: a.notes, reference: a.adj_no });
      pend.push(p);
      if (p.value > 0) jl.push({ account_code: invAcct(it), debit: p.value, farm_id: w.farm_id }, { account_code: GAIN_ACCOUNT, credit: p.value, farm_id: w.farm_id });
    }
  }
  const lines2 = mergeLines(jl); let jid: number | null = null;
  if (lines2.length) jid = postNew(db, { date, description: `Stock adjustment ${a.adj_no} (${a.reason_type}) at ${w.name}`, source_type: 'STOCK_ADJUSTMENT', source_id: id, farm_id: w.farm_id, reference: a.adj_no, user_id: actor.id, lines: lines2 });
  flush(db, actor, pend, jid);
  db.prepare("UPDATE stock_adjustments SET status='POSTED', total_value=? WHERE id=?").run(pend.reduce((s, r) => s + Math.abs(r.value), 0), id);
}
/** Stocktake helper: compare counted quantities with system balances and propose an adjustment. */
export function stocktakeVariances(db: DB, warehouseId: number, counts: { item_id: number; batch_id: number; counted_qty: number }[]) {
  warehouse(db, warehouseId);
  return counts.map(c => {
    const sys = (db.prepare('SELECT qty FROM stock_balances WHERE item_id=? AND warehouse_id=? AND batch_id=?').get(c.item_id, warehouseId, c.batch_id) as any)?.qty ?? 0;
    return { item_id: c.item_id, batch_id: c.batch_id, system_qty: sys, counted_qty: round3(c.counted_qty), variance: round3(c.counted_qty - sys) };
  });
}

// ---------------- transfers ----------------
export function createTransfer(db: DB, actor: Actor, i: { from_warehouse_id: number; to_warehouse_id: number; reason?: string; notes?: string; lines: { item_id: number; batch_id?: number | null; qty: number }[] }) {
  if (i.from_warehouse_id === i.to_warehouse_id) throw bad('Source and destination must differ.');
  const f = warehouse(db, i.from_warehouse_id), t = warehouse(db, i.to_warehouse_id);
  if (!i.lines?.length) throw bad('Add at least one line.');
  for (const l of i.lines) { item(db, l.item_id); qtyOf(l.qty); }
  const same = f.farm_id === t.farm_id; const now = new Date().toISOString();
  const no = nextSeq(db, 'transfer', 'TR');
  const tid = Number(db.prepare(`INSERT INTO stock_transfers(transfer_no,from_warehouse_id,to_warehouse_id,from_farm_id,to_farm_id,status,reason,notes,requested_by,requested_at) VALUES(?,?,?,?,?,?,?,?,?,?)`)
    .run(no, f.id, t.id, f.farm_id, t.farm_id, same ? 'APPROVED' : 'DRAFT', i.reason ?? null, i.notes ?? null, actor.id, now).lastInsertRowid);
  const ins = db.prepare('INSERT INTO stock_transfer_lines(transfer_id,item_id,batch_id,qty) VALUES(?,?,?,?)');
  for (const l of i.lines) ins.run(tid, l.item_id, l.batch_id ?? null, round3(l.qty));
  if (!same) { const ap = db.prepare('INSERT INTO approvals(entity,entity_id,farm_id,requested_by) VALUES(?,?,?,?)').run('stock_transfer', tid, f.farm_id, actor.id); db.prepare('UPDATE stock_transfers SET approval_id=? WHERE id=?').run(ap.lastInsertRowid, tid); }
  return { id: tid, transfer_no: no, status: same ? 'APPROVED' : 'DRAFT' };
}
export function decideTransfer(db: DB, approver: Actor, id: number, approve: boolean, reason?: string) {
  const t = db.prepare('SELECT * FROM stock_transfers WHERE id=?').get(id) as any;
  if (!t) throw notFound('Transfer not found.');
  if (t.status !== 'DRAFT') throw conflict(`Transfer is ${t.status}; it is not awaiting approval.`);
  if (t.requested_by === approver.id) throw conflict('The requester cannot approve their own transfer (segregation of duties).', 'SEGREGATION');
  if (!approve && !reason?.trim()) throw bad('Please give a reason for rejection.');
  const now = new Date().toISOString();
  db.prepare('UPDATE approvals SET approver_id=?, decision=?, decided_at=?, reason=? WHERE id=?').run(approver.id, approve ? 'APPROVED' : 'REJECTED', now, reason ?? null, t.approval_id);
  db.prepare('UPDATE stock_transfers SET status=?, approved_by=?, approved_at=? WHERE id=?').run(approve ? 'APPROVED' : 'REJECTED', approver.id, now, id);
  return { status: approve ? 'APPROVED' : 'REJECTED' };
}
export function dispatchTransfer(db: DB, actor: Actor, id: number) {
  const t = db.prepare('SELECT * FROM stock_transfers WHERE id=?').get(id) as any;
  if (!t) throw notFound('Transfer not found.');
  if (t.status !== 'APPROVED') throw conflict(`Transfer is ${t.status}; only approved transfers can be dispatched.`);
  const w = warehouse(db, t.from_warehouse_id); const date = today(); const cross = t.from_farm_id !== t.to_farm_id;
  const lines = db.prepare('SELECT * FROM stock_transfer_lines WHERE transfer_id=?').all(id) as any[];
  const pend: Pending[] = []; const jl: any[] = [];
  for (const l of lines) {
    const it = item(db, l.item_id);
    const rows = applyOut(db, { it, w, qty: l.qty, batchId: l.batch_id, date, type: 'TRANSFER_OUT', transfer_id: id, reference: t.transfer_no, approval_id: t.approval_id });
    const v = rows.reduce((s, r) => s - r.value, 0), q = rows.reduce((s, r) => s - r.qty, 0);
    db.prepare('UPDATE stock_transfer_lines SET dispatched_qty=?, dispatched_value=? WHERE id=?').run(round3(q), v, l.id);
    pend.push(...rows);
    if (cross && v > 0) jl.push({ account_code: IN_TRANSIT, debit: v, farm_id: t.to_farm_id }, { account_code: invAcct(it), credit: v, farm_id: t.from_farm_id });
  }
  let jid: number | null = null;
  if (cross && jl.length) jid = postNew(db, { date, description: `Inter-farm transfer ${t.transfer_no} dispatched (internal movement, not a sale)`, source_type: 'TRANSFER_DISPATCH', source_id: id, farm_id: t.from_farm_id, reference: t.transfer_no, user_id: actor.id, lines: mergeLines(jl) });
  flush(db, actor, pend, jid);
  db.prepare("UPDATE stock_transfers SET status='DISPATCHED', dispatched_by=?, dispatched_at=?, dispatch_journal_id=? WHERE id=?").run(actor.id, new Date().toISOString(), jid, id);
  return { status: 'DISPATCHED', journal_id: jid };
}
export function receiveTransfer(db: DB, actor: Actor, id: number, received?: { line_id: number; received_qty: number }[]) {
  const t = db.prepare('SELECT * FROM stock_transfers WHERE id=?').get(id) as any;
  if (!t) throw notFound('Transfer not found.');
  if (t.status !== 'DISPATCHED') throw conflict(`Transfer is ${t.status}; only dispatched transfers can be received.`);
  const w = warehouse(db, t.to_warehouse_id); const date = today(); const cross = t.from_farm_id !== t.to_farm_id;
  const lines = db.prepare('SELECT * FROM stock_transfer_lines WHERE transfer_id=?').all(id) as any[];
  const pend: Pending[] = []; const jl: any[] = [];
  for (const l of lines) {
    const it = item(db, l.item_id);
    const want = round3(received?.find(r => r.line_id === l.id)?.received_qty ?? l.dispatched_qty);
    if (want < 0 || want - l.dispatched_qty > EPS) throw bad(`Received quantity for ${it.sku} must be between 0 and the dispatched quantity (${l.dispatched_qty}).`);
    const chunks = db.prepare("SELECT * FROM stock_movements WHERE transfer_id=? AND item_id=? AND type='TRANSFER_OUT' ORDER BY id").all(id, l.item_id) as any[];
    let remaining = want, recvValue = 0;
    for (const c of chunks) {
      const cq = -c.qty, cv = -c.value; if (remaining <= EPS) break;
      const take = round3(Math.min(cq, remaining)); remaining = round3(remaining - take);
      const v = take === cq ? cv : Math.round(cv * take / cq); recvValue += v;
      pend.push(applyIn(db, { it, w, batchId: c.batch_id, qty: take, unitCostMinor: v / take, date, type: 'TRANSFER_IN', transfer_id: id, reference: t.transfer_no, approval_id: t.approval_id }));
    }
    db.prepare('UPDATE stock_transfer_lines SET received_qty=?, received_value=? WHERE id=?').run(want, recvValue, l.id);
    const shortage = l.dispatched_value - recvValue;
    if (cross) {
      if (recvValue > 0) jl.push({ account_code: invAcct(it), debit: recvValue, farm_id: t.to_farm_id });
      if (shortage > 0) jl.push({ account_code: LOSS_ACCOUNT, debit: shortage, farm_id: t.to_farm_id });
      if (l.dispatched_value > 0) jl.push({ account_code: IN_TRANSIT, credit: l.dispatched_value, farm_id: t.to_farm_id });
    }
  }
  let jid: number | null = null;
  if (cross && jl.length) jid = postNew(db, { date, description: `Inter-farm transfer ${t.transfer_no} received`, source_type: 'TRANSFER_RECEIPT', source_id: id, farm_id: t.to_farm_id, reference: t.transfer_no, user_id: actor.id, lines: mergeLines(jl) });
  flush(db, actor, pend, jid);
  db.prepare("UPDATE stock_transfers SET status='RECEIVED', received_by=?, received_at=?, receive_journal_id=? WHERE id=?").run(actor.id, new Date().toISOString(), jid, id);
  return { status: 'RECEIVED', journal_id: jid };
}
export function setRecall(db: DB, batchId: number, recalled: boolean, reason?: string) {
  const b = db.prepare('SELECT * FROM batches WHERE id=?').get(batchId) as any;
  if (!b) throw notFound('Batch not found.');
  if (recalled && !reason?.trim()) throw bad('A recall reason is required.');
  db.prepare('UPDATE batches SET recalled=?, recall_reason=? WHERE id=?').run(recalled ? 1 : 0, recalled ? reason : null, batchId);
  return b;
}
export { toMinor };
