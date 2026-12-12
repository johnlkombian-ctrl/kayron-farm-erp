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

/* Procurement (Release 7) and Sales (Release 8). All money in the database is integer pesewas; the API speaks cedis. */

const s = (max = 200) => z.string().trim().max(max).nullish().transform(v => (v ? v : null));
const money = z.number().min(0);
const actor = (req: Request) => ({ id: req.user!.id, username: req.user!.username });
const need = (req: Request, p: string) => { if (!req.user!.permissions.has(p)) throw forbidden(`Requires permission: ${p}`); };
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const METHODS = ['CASH', 'BANK', 'MOBILE_MONEY', 'CHEQUE'] as const;
const INCOME_BY_CATEGORY: Record<string, string> = { HARVESTED_CROP: '4000', EGGS: '4100', POULTRY_PRODUCT: '4100', LIVESTOCK_PRODUCT: '4200' };
const age = (due: string) => { const d = Math.round((Date.parse(today() + 'T00:00:00Z') - Date.parse(due + 'T00:00:00Z')) / 864e5); return d <= 0 ? 'current' : d <= 30 ? 'd1_30' : d <= 60 ? 'd31_60' : d <= 90 ? 'd61_90' : 'd90_plus'; };

export function tradeRoutes(db: DB) {
  const r = Router();
  const whFarm = (wid: number) => { const l = db.prepare('SELECT * FROM locations WHERE id=?').get(wid) as any; if (!l) throw bad('Unknown store.'); if (!['WAREHOUSE', 'STORE'].includes(l.type)) throw bad('Choose a warehouse or store.'); return l.farm_id as number; };
  const cashAccount = (code: string) => { const a = db.prepare('SELECT * FROM accounts WHERE code=?').get(code) as any; if (!a || !a.is_cash || !a.active) throw bad('Pay from or into a cash, bank or mobile money account.'); return a; };
  const farmOk = (req: Request, fid: number) => { if (!db.prepare('SELECT 1 FROM farms WHERE id=?').get(fid)) throw bad('Unknown farm.'); assertFarm(req.user!, fid); };

  // ================= SUPPLIERS =================
  const partyBody = z.object({ code: z.string().trim().max(20).nullish(), name: z.string().trim().min(2).max(120), contact_person: s(80), phone: s(40), email: s(120), momo_number: s(40), address: s(200), tin: s(40),
    payment_terms_days: z.number().int().min(0).max(365).default(30), credit_limit: money.default(0), active: z.boolean().default(true), notes: s(300) });
  const billBalanceSql = `(b.total - COALESCE((SELECT SUM(amount) FROM supplier_allocations a WHERE a.invoice_id=b.id),0))`;
  r.get('/procurement/suppliers', requirePerm('procurement.read', 'procurement.pay'), w((req, res) => {
    res.json((db.prepare(`SELECT sp.*, COALESCE((SELECT SUM(${billBalanceSql}) FROM supplier_invoices b WHERE b.supplier_id=sp.id AND ${farmSql(req.user!, 'b.farm_id')}),0) balance,
      (SELECT COUNT(*) FROM purchase_orders p WHERE p.supplier_id=sp.id AND p.status IN ('APPROVED','PARTLY_RECEIVED')) open_orders FROM suppliers sp ORDER BY sp.active DESC, sp.name`).all() as any[]).map(x => ({ ...x, balance: fromMinor(x.balance) })));
  }));
  r.post('/procurement/suppliers', requirePerm('procurement.write'), w((req, res) => {
    const b = parse(partyBody, req.body);
    const sid = db.transaction(() => { const code = b.code || nextSeq(db, 'supplier', 'SUP', 4);
      const x = Number(db.prepare('INSERT INTO suppliers(code,name,contact_person,phone,email,momo_number,address,tin,payment_terms_days,active,notes) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
        .run(code, b.name, b.contact_person, b.phone, b.email, b.momo_number, b.address, b.tin, b.payment_terms_days, +b.active, b.notes).lastInsertRowid);
      audit(db, ctxOf(req), 'CREATE', 'suppliers', x, { after: b }); return x; })();
    res.status(201).json({ id: sid });
  }));
  r.put('/procurement/suppliers/:id', requirePerm('procurement.write'), w((req, res) => {
    const sid = id(req); const before = db.prepare('SELECT * FROM suppliers WHERE id=?').get(sid) as any; if (!before) throw notFound(); const b = parse(partyBody, req.body);
    db.prepare('UPDATE suppliers SET code=?,name=?,contact_person=?,phone=?,email=?,momo_number=?,address=?,tin=?,payment_terms_days=?,active=?,notes=? WHERE id=?')
      .run(b.code || before.code, b.name, b.contact_person, b.phone, b.email, b.momo_number, b.address, b.tin, b.payment_terms_days, +b.active, b.notes, sid);
    audit(db, ctxOf(req), 'UPDATE', 'suppliers', sid, { before, after: b }); res.json({ ok: true });
  }));

  // ================= REQUISITIONS AND QUOTATIONS =================
  r.get('/procurement/requisitions', requirePerm('procurement.read'), w((req, res) => {
    const rows = db.prepare(`SELECT rq.*, f.name farm_name, u.name requested_by_name, d.name decided_by_name,
        (SELECT SUM(qty*est_unit_cost) FROM requisition_lines l WHERE l.requisition_id=rq.id) est_total, (SELECT COUNT(*) FROM quotations q WHERE q.requisition_id=rq.id) quotes
      FROM requisitions rq JOIN farms f ON f.id=rq.farm_id JOIN users u ON u.id=rq.requested_by LEFT JOIN users d ON d.id=rq.decided_by WHERE ${farmSql(req.user!, 'rq.farm_id')} ORDER BY rq.id DESC`).all() as any[];
    const lines = db.prepare('SELECT l.*, i.sku, i.name item_name, i.unit FROM requisition_lines l JOIN items i ON i.id=l.item_id WHERE requisition_id=?');
    const quotes = db.prepare('SELECT q.*, sp.name supplier_name FROM quotations q JOIN suppliers sp ON sp.id=q.supplier_id WHERE requisition_id=? ORDER BY q.total');
    res.json(rows.map(x => ({ ...x, est_total: fromMinor(x.est_total || 0), lines: (lines.all(x.id) as any[]).map(l => ({ ...l, est_unit_cost: fromMinor(l.est_unit_cost) })),
      quotations: (quotes.all(x.id) as any[]).map(q => ({ ...q, total: fromMinor(q.total) })) })));
  }));
  r.post('/procurement/requisitions', requirePerm('procurement.write'), w((req, res) => {
    const b = parse(z.object({ farm_id: z.number().int(), req_date: dateStr, needed_by: dateStr.nullish(), reason: z.string().trim().min(3).max(300),
      lines: z.array(z.object({ item_id: z.number().int(), qty: z.number().positive(), est_unit_cost: money.default(0) })).min(1) }), req.body);
    farmOk(req, b.farm_id);
    const out = db.transaction(() => { const no = nextSeq(db, 'requisition', 'PR');
      const rid = Number(db.prepare('INSERT INTO requisitions(req_no,farm_id,req_date,needed_by,reason,requested_by) VALUES(?,?,?,?,?,?)').run(no, b.farm_id, b.req_date, b.needed_by ?? null, b.reason, req.user!.id).lastInsertRowid);
      const ins = db.prepare('INSERT INTO requisition_lines(requisition_id,item_id,qty,est_unit_cost) VALUES(?,?,?,?)');
      for (const l of b.lines) { if (!db.prepare('SELECT 1 FROM items WHERE id=?').get(l.item_id)) throw bad('Unknown item.'); ins.run(rid, l.item_id, l.qty, toMinor(l.est_unit_cost)); }
      audit(db, ctxOf(req), 'CREATE', 'requisitions', rid, { farmId: b.farm_id, after: b }); return { id: rid, req_no: no }; })();
    res.status(201).json(out);
  }));
  const reqOf = (req: Request) => { const x = db.prepare('SELECT * FROM requisitions WHERE id=?').get(id(req)) as any; if (!x) throw notFound('Requisition not found.'); assertFarm(req.user!, x.farm_id); return x; };
  r.post('/procurement/requisitions/:id/decide', requirePerm('procurement.approve'), w((req, res) => {
    const x = reqOf(req); const b = parse(z.object({ approve: z.boolean(), note: s(300) }), req.body);
    if (x.status !== 'SUBMITTED') throw conflict('This requisition has already been decided.');
    if (x.requested_by === req.user!.id) throw forbidden('You cannot approve your own requisition.');
    if (!b.approve && !b.note) throw bad('Give a reason for rejecting.');
    db.prepare("UPDATE requisitions SET status=?, decided_by=?, decided_at=CURRENT_TIMESTAMP, decision_note=? WHERE id=?").run(b.approve ? 'APPROVED' : 'REJECTED', req.user!.id, b.note, x.id);
    audit(db, ctxOf(req), b.approve ? 'APPROVE' : 'REJECT', 'requisitions', x.id, { farmId: x.farm_id, after: b }); res.json({ ok: true });
  }));
  r.post('/procurement/requisitions/:id/quotations', requirePerm('procurement.write'), w((req, res) => {
    const x = reqOf(req); if (!['SUBMITTED', 'APPROVED'].includes(x.status)) throw conflict('Quotations can only be added to open requisitions.');
    const b = parse(z.object({ supplier_id: z.number().int(), quote_date: dateStr, quote_ref: s(60), total: money, delivery_days: z.number().int().min(0).nullish(), valid_until: dateStr.nullish(), notes: s(300) }), req.body);
    if (!db.prepare('SELECT 1 FROM suppliers WHERE id=? AND active=1').get(b.supplier_id)) throw bad('Unknown or inactive supplier.');
    const qid = Number(db.prepare('INSERT INTO quotations(requisition_id,supplier_id,quote_date,quote_ref,total,delivery_days,valid_until,notes) VALUES(?,?,?,?,?,?,?,?)')
      .run(x.id, b.supplier_id, b.quote_date, b.quote_ref, toMinor(b.total), b.delivery_days ?? null, b.valid_until ?? null, b.notes).lastInsertRowid);
    audit(db, ctxOf(req), 'CREATE', 'quotations', qid, { farmId: x.farm_id, after: b }); res.status(201).json({ id: qid });
  }));
  r.post('/procurement/quotations/:id/select', requirePerm('procurement.write'), w((req, res) => {
    const q = db.prepare('SELECT q.*, r.farm_id FROM quotations q JOIN requisitions r ON r.id=q.requisition_id WHERE q.id=?').get(id(req)) as any; if (!q) throw notFound(); assertFarm(req.user!, q.farm_id);
    db.transaction(() => { db.prepare('UPDATE quotations SET selected=0 WHERE requisition_id=?').run(q.requisition_id); db.prepare('UPDATE quotations SET selected=1 WHERE id=?').run(q.id); })();
    audit(db, ctxOf(req), 'SELECT', 'quotations', q.id, { farmId: q.farm_id }); res.json({ ok: true });
  }));

  // ================= PURCHASE ORDERS =================
  const poSql = `SELECT p.*, f.name farm_name, sp.name supplier_name, l.name warehouse_name, u.name created_by_name, a.name approved_by_name, rq.req_no
    FROM purchase_orders p JOIN farms f ON f.id=p.farm_id JOIN suppliers sp ON sp.id=p.supplier_id JOIN locations l ON l.id=p.warehouse_id JOIN users u ON u.id=p.created_by
    LEFT JOIN users a ON a.id=p.approved_by LEFT JOIN requisitions rq ON rq.id=p.requisition_id`;
  const poLines = (pid: number) => (db.prepare('SELECT pl.*, i.sku, i.name item_name, i.unit FROM po_lines pl JOIN items i ON i.id=pl.item_id WHERE po_id=?').all(pid) as any[])
    .map(l => ({ ...l, unit_cost: fromMinor(l.unit_cost), value_received: fromMinor(l.value_received), value_invoiced: fromMinor(l.value_invoiced), amount: fromMinor(Math.round(l.qty * l.unit_cost)) }));
  const poRow = (p: any) => ({ ...p, total: fromMinor(p.total), lines: poLines(p.id) });
  r.get('/procurement/orders', requirePerm('procurement.read', 'procurement.receive', 'procurement.pay'), w((req, res) => {
    const q = parse(z.object({ status: z.string().max(40).optional(), supplier_id: z.coerce.number().int().optional() }), req.query);
    const st = q.status === 'OPEN' ? "AND p.status IN ('APPROVED','PARTLY_RECEIVED')" : q.status === 'TO_BILL' ? "AND EXISTS(SELECT 1 FROM po_lines x WHERE x.po_id=p.id AND x.qty_received > x.qty_invoiced + 0.0005)" : '';
    res.json((db.prepare(`${poSql} WHERE ${farmSql(req.user!, 'p.farm_id')} ${st} ${q.supplier_id ? 'AND p.supplier_id=' + q.supplier_id : ''} ORDER BY p.id DESC`).all() as any[]).map(poRow));
  }));
  r.post('/procurement/orders', requirePerm('procurement.write'), w((req, res) => {
    const b = parse(z.object({ supplier_id: z.number().int(), warehouse_id: z.number().int(), order_date: dateStr, expected_date: dateStr.nullish(), requisition_id: z.number().int().nullish(),
      quotation_id: z.number().int().nullish(), notes: s(300), lines: z.array(z.object({ item_id: z.number().int(), qty: z.number().positive(), unit_cost: money })).min(1) }), req.body);
    const farm = whFarm(b.warehouse_id); assertFarm(req.user!, farm);
    if (!db.prepare('SELECT 1 FROM suppliers WHERE id=? AND active=1').get(b.supplier_id)) throw bad('Unknown or inactive supplier.');
    if (b.requisition_id) { const rq = db.prepare('SELECT * FROM requisitions WHERE id=?').get(b.requisition_id) as any; if (!rq || rq.farm_id !== farm) throw bad('The requisition must be for the same farm.'); if (rq.status !== 'APPROVED') throw conflict('Only an approved requisition can be ordered.'); }
    const total = b.lines.reduce((a, l) => a + Math.round(l.qty * toMinor(l.unit_cost)), 0);
    const threshold = (db.prepare('SELECT po_approval_threshold t FROM company WHERE id=1').get() as any).t;
    const status = total > threshold ? 'PENDING_APPROVAL' : 'APPROVED';
    const out = db.transaction(() => { const no = nextSeq(db, 'purchase_order', 'PO');
      const pid = Number(db.prepare('INSERT INTO purchase_orders(po_no,farm_id,supplier_id,requisition_id,quotation_id,warehouse_id,order_date,expected_date,status,total,created_by,approved_by,approved_at,notes) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(no, farm, b.supplier_id, b.requisition_id ?? null, b.quotation_id ?? null, b.warehouse_id, b.order_date, b.expected_date ?? null, status, total, req.user!.id,
          status === 'APPROVED' ? req.user!.id : null, status === 'APPROVED' ? new Date().toISOString() : null, b.notes).lastInsertRowid);
      const ins = db.prepare('INSERT INTO po_lines(po_id,item_id,qty,unit_cost) VALUES(?,?,?,?)');
      for (const l of b.lines) { if (!db.prepare('SELECT 1 FROM items WHERE id=? AND active=1').get(l.item_id)) throw bad('Unknown or inactive item.'); ins.run(pid, l.item_id, l.qty, toMinor(l.unit_cost)); }
      if (b.requisition_id) db.prepare("UPDATE requisitions SET status='ORDERED' WHERE id=?").run(b.requisition_id);
      audit(db, ctxOf(req), 'CREATE', 'purchase_orders', pid, { farmId: farm, after: { ...b, status } }); return { id: pid, po_no: no, status, total: fromMinor(total) }; })();
    res.status(201).json(out);
  }));
  const poOf = (req: Request) => { const p = db.prepare(`${poSql} WHERE p.id=?`).get(id(req)) as any; if (!p) throw notFound('Purchase order not found.'); assertFarm(req.user!, p.farm_id); return p; };
  r.post('/procurement/orders/:id/decide', requirePerm('procurement.approve'), w((req, res) => {
    const p = poOf(req); const b = parse(z.object({ approve: z.boolean(), note: s(300) }), req.body);
    if (p.status !== 'PENDING_APPROVAL') throw conflict('This order is not waiting for approval.');
    if (p.created_by === req.user!.id) throw forbidden('You cannot approve an order you raised.');
    if (!b.approve && !b.note) throw bad('Give a reason for rejecting.');
    db.prepare('UPDATE purchase_orders SET status=?, approved_by=?, approved_at=CURRENT_TIMESTAMP, decision_note=? WHERE id=?').run(b.approve ? 'APPROVED' : 'REJECTED', req.user!.id, b.note, p.id);
    audit(db, ctxOf(req), b.approve ? 'APPROVE' : 'REJECT', 'purchase_orders', p.id, { farmId: p.farm_id, after: b }); res.json({ ok: true });
  }));
  r.post('/procurement/orders/:id/cancel', requirePerm('procurement.write'), w((req, res) => {
    const p = poOf(req); const b = parse(z.object({ reason: z.string().trim().min(3).max(300) }), req.body);
    const recv = (db.prepare('SELECT COALESCE(SUM(qty_received),0) q FROM po_lines WHERE po_id=?').get(p.id) as any).q;
    if (recv > 0) { if (p.status !== 'PARTLY_RECEIVED') throw conflict('Received orders cannot be cancelled.'); db.prepare("UPDATE purchase_orders SET status='CLOSED', notes=TRIM(COALESCE(notes,'')||' Closed short: '||?) WHERE id=?").run(b.reason, p.id); }
    else { if (!['PENDING_APPROVAL', 'APPROVED'].includes(p.status)) throw conflict('This order cannot be cancelled.'); db.prepare("UPDATE purchase_orders SET status='CANCELLED', notes=TRIM(COALESCE(notes,'')||' Cancelled: '||?) WHERE id=?").run(b.reason, p.id); }
    audit(db, ctxOf(req), 'CANCEL', 'purchase_orders', p.id, { farmId: p.farm_id, after: b }); res.json({ ok: true });
  }));
  r.post('/procurement/orders/:id/receive', requirePerm('procurement.receive'), w((req, res) => {
    const p = poOf(req); if (!['APPROVED', 'PARTLY_RECEIVED'].includes(p.status)) throw conflict(p.status === 'PENDING_APPROVAL' ? 'This order must be approved before goods can be received.' : 'This order is not open for receiving.');
    const b = parse(z.object({ receipt_date: dateStr, delivery_note: s(60), notes: s(300), lines: z.array(z.object({ po_line_id: z.number().int(), qty: z.number().min(0), batch_no: s(60), expiry_date: dateStr.nullish() })).min(1) }), req.body);
    if (b.receipt_date < p.order_date) throw bad('Goods cannot be received before the order date.');
    const lines = b.lines.filter(l => l.qty > 0); if (!lines.length) throw bad('Enter the quantity received on at least one line.');
    const out = db.transaction(() => {
      const no = nextSeq(db, 'goods_receipt', 'GRN');
      const gid = Number(db.prepare('INSERT INTO goods_receipts(grn_no,po_id,receipt_date,warehouse_id,delivery_note,received_by,notes) VALUES(?,?,?,?,?,?,?)').run(no, p.id, b.receipt_date, p.warehouse_id, b.delivery_note, req.user!.id, b.notes).lastInsertRowid);
      let value = 0;
      for (const l of lines) {
        const pl = db.prepare('SELECT * FROM po_lines WHERE id=? AND po_id=?').get(l.po_line_id, p.id) as any; if (!pl) throw bad('That line is not on this order.');
        const left = round3(pl.qty - pl.qty_received); if (l.qty > left + 0.0005) throw bad(`Only ${left} left to receive on one of the lines.`);
        const o = inv.receiveStock(db, actor(req), { warehouse_id: p.warehouse_id, item_id: pl.item_id, qty: l.qty, unit_cost: fromMinor(pl.unit_cost), movement_date: b.receipt_date, batch_no: l.batch_no, expiry_date: l.expiry_date ?? null,
          supplier_name: p.supplier_name, reference: `${p.po_no} / ${no}`, credit_account_code: '2210', notes: b.delivery_note ? 'Delivery note ' + b.delivery_note : null });
        const v = toMinor(o.value); value += v;
        db.prepare('INSERT INTO grn_lines(grn_id,po_line_id,qty,value,movement_id) VALUES(?,?,?,?,?)').run(gid, pl.id, l.qty, v, o.movement_id);
        db.prepare('UPDATE po_lines SET qty_received=?, value_received=value_received+? WHERE id=?').run(round3(pl.qty_received + l.qty), v, pl.id);
      }
      const open = (db.prepare('SELECT COUNT(*) c FROM po_lines WHERE po_id=? AND qty_received < qty - 0.0005').get(p.id) as any).c;
      db.prepare('UPDATE purchase_orders SET status=? WHERE id=?').run(open ? 'PARTLY_RECEIVED' : 'RECEIVED', p.id);
      audit(db, ctxOf(req), 'RECEIVE', 'purchase_orders', p.id, { farmId: p.farm_id, after: { grn: no, ...b } }); return { id: gid, grn_no: no, value: fromMinor(value) };
    })();
    res.status(201).json(out);
  }));
  r.get('/procurement/receipts', requirePerm('procurement.read', 'procurement.receive'), w((req, res) => {
    res.json((db.prepare(`SELECT g.*, p.po_no, sp.name supplier_name, l.name warehouse_name, u.name received_by_name, (SELECT SUM(value) FROM grn_lines x WHERE x.grn_id=g.id) value
      FROM goods_receipts g JOIN purchase_orders p ON p.id=g.po_id JOIN suppliers sp ON sp.id=p.supplier_id JOIN locations l ON l.id=g.warehouse_id JOIN users u ON u.id=g.received_by
      WHERE ${farmSql(req.user!, 'p.farm_id')} ORDER BY g.id DESC LIMIT 500`).all() as any[]).map(x => ({ ...x, value: fromMinor(x.value || 0) })));
  }));

  // ================= SUPPLIER BILLS AND PAYMENTS =================
  const billRow = (b: any) => { const paid = (db.prepare('SELECT COALESCE(SUM(amount),0) p FROM supplier_allocations WHERE invoice_id=?').get(b.id) as any).p;
    const bal = b.total - paid; return { ...b, total: fromMinor(b.total), price_variance: fromMinor(b.price_variance), paid: fromMinor(paid), balance: fromMinor(bal),
      status: bal <= 0 ? 'PAID' : paid > 0 ? 'PART_PAID' : b.due_date < today() ? 'OVERDUE' : 'OPEN' }; };
  r.get('/procurement/bills', requirePerm('procurement.read', 'procurement.pay'), w((req, res) => {
    const q = parse(z.object({ supplier_id: z.coerce.number().int().optional(), open: z.coerce.number().optional() }), req.query);
    let rows = (db.prepare(`SELECT b.*, sp.name supplier_name, f.name farm_name, p.po_no FROM supplier_invoices b JOIN suppliers sp ON sp.id=b.supplier_id JOIN farms f ON f.id=b.farm_id LEFT JOIN purchase_orders p ON p.id=b.po_id
      WHERE ${farmSql(req.user!, 'b.farm_id')} ${q.supplier_id ? 'AND b.supplier_id=' + q.supplier_id : ''} ORDER BY b.id DESC`).all() as any[]).map(billRow);
    if (q.open) rows = rows.filter(x => x.balance > 0); res.json(rows);
  }));
  r.post('/procurement/bills', requirePerm('procurement.pay'), w((req, res) => {
    const b = parse(z.object({ supplier_id: z.number().int(), supplier_invoice_no: z.string().trim().min(1).max(60), invoice_date: dateStr, due_date: dateStr.nullish(), po_id: z.number().int().nullish(),
      farm_id: z.number().int().nullish(), notes: s(300), lines: z.array(z.object({ po_line_id: z.number().int().nullish(), description: z.string().trim().max(200).nullish(), qty: z.number().positive(), amount: money,
        expense_account_code: z.string().max(10).nullish() })).min(1) }), req.body);
    const sp = db.prepare('SELECT * FROM suppliers WHERE id=?').get(b.supplier_id) as any; if (!sp) throw bad('Unknown supplier.');
    if (db.prepare('SELECT 1 FROM supplier_invoices WHERE supplier_id=? AND supplier_invoice_no=?').get(b.supplier_id, b.supplier_invoice_no)) throw conflict(`Bill ${b.supplier_invoice_no} from ${sp.name} is already recorded. This looks like a duplicate.`, 'DUPLICATE_BILL');
    let po: any = null; let farm = b.farm_id ?? null;
    if (b.po_id) { po = db.prepare('SELECT * FROM purchase_orders WHERE id=?').get(b.po_id); if (!po || po.supplier_id !== b.supplier_id) throw bad('That order is not from this supplier.'); farm = po.farm_id; }
    if (!farm) throw bad('Choose the farm the bill belongs to.'); farmOk(req, farm);
    const out = db.transaction(() => {
      const jl: any[] = []; let total = 0, variance = 0; const rows: any[] = [];
      for (const l of b.lines) {
        const amt = toMinor(l.amount); total += amt;
        if (l.po_line_id) {
          if (!po) throw bad('Matching an order line needs the order.');
          const pl = db.prepare('SELECT pl.*, i.name item_name FROM po_lines pl JOIN items i ON i.id=pl.item_id WHERE pl.id=? AND pl.po_id=?').get(l.po_line_id, po.id) as any; if (!pl) throw bad('That line is not on this order.');
          const open = round3(pl.qty_received - pl.qty_invoiced); if (l.qty > open + 0.0005) throw conflict(`Only ${open} of ${pl.item_name} has been received and not yet billed. Receive the goods first.`, 'NOT_RECEIVED');
          const matched = Math.round(((pl.value_received - pl.value_invoiced) * l.qty) / open);
          jl.push({ account_code: '2210', debit: matched, farm_id: farm }); const v = amt - matched; variance += v;
          if (v > 0) jl.push({ account_code: '5000', debit: v, farm_id: farm, memo: 'Purchase price variance' }); else if (v < 0) jl.push({ account_code: '5000', credit: -v, farm_id: farm, memo: 'Purchase price variance' });
          db.prepare('UPDATE po_lines SET qty_invoiced=?, value_invoiced=value_invoiced+? WHERE id=?').run(round3(pl.qty_invoiced + l.qty), matched, pl.id);
          rows.push([l.po_line_id, l.description || pl.item_name, l.qty, amt, null]);
        } else {
          const code = l.expense_account_code; if (!code) throw bad('Choose the expense account for lines not on an order.');
          const a = db.prepare('SELECT * FROM accounts WHERE code=?').get(code) as any; if (!a || !['EXPENSE', 'ASSET'].includes(a.type) || a.is_cash || a.subtype === 'INVENTORY') throw bad(`Account ${code} cannot be used on a supplier bill.`);
          if (!l.description) throw bad('Describe each line that is not on an order.');
          if (amt > 0) jl.push({ account_code: code, debit: amt, farm_id: farm }); rows.push([null, l.description, l.qty, amt, code]);
        }
      }
      if (total <= 0) throw bad('The bill total must be more than zero.');
      jl.push({ account_code: '2000', credit: total, farm_id: farm });
      const no = nextSeq(db, 'supplier_bill', 'BILL');
      const jid = postNew(db, { date: b.invoice_date, description: `Supplier bill ${b.supplier_invoice_no} from ${sp.name}`, source_type: 'SUPPLIER_BILL', farm_id: farm, reference: no, user_id: req.user!.id, lines: jl.filter(x => (x.debit || 0) + (x.credit || 0) > 0) });
      const bid = Number(db.prepare('INSERT INTO supplier_invoices(bill_no,supplier_id,supplier_invoice_no,farm_id,po_id,invoice_date,due_date,total,price_variance,journal_id,notes,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(no, b.supplier_id, b.supplier_invoice_no, farm, b.po_id ?? null, b.invoice_date, b.due_date ?? addDays(b.invoice_date, sp.payment_terms_days), total, variance, jid, b.notes, req.user!.id).lastInsertRowid);
      const ins = db.prepare('INSERT INTO supplier_invoice_lines(invoice_id,po_line_id,description,qty,amount,expense_account_code) VALUES(?,?,?,?,?,?)'); for (const x of rows) ins.run(bid, ...x);
      audit(db, ctxOf(req), 'CREATE', 'supplier_invoices', bid, { farmId: farm, after: b }); return { id: bid, bill_no: no, total: fromMinor(total), price_variance: fromMinor(variance), journal_id: jid };
    })();
    res.status(201).json(out);
  }));
  r.get('/procurement/payments', requirePerm('procurement.read', 'procurement.pay'), w((req, res) => {
    res.json((db.prepare(`SELECT p.*, sp.name supplier_name, f.name farm_name, (SELECT GROUP_CONCAT(b.supplier_invoice_no, ', ') FROM supplier_allocations a JOIN supplier_invoices b ON b.id=a.invoice_id WHERE a.payment_id=p.id) bills
      FROM supplier_payments p JOIN suppliers sp ON sp.id=p.supplier_id JOIN farms f ON f.id=p.farm_id WHERE ${farmSql(req.user!, 'p.farm_id')} ORDER BY p.id DESC LIMIT 500`).all() as any[]).map(x => ({ ...x, amount: fromMinor(x.amount) })));
  }));
  r.post('/procurement/payments', requirePerm('procurement.pay'), w((req, res) => {
    const b = parse(z.object({ supplier_id: z.number().int(), pay_date: dateStr, method: z.enum(METHODS), account_code: z.string().max(10), reference: s(80), notes: s(300),
      allocations: z.array(z.object({ invoice_id: z.number().int(), amount: z.number().positive() })).min(1) }), req.body);
    const sp = db.prepare('SELECT * FROM suppliers WHERE id=?').get(b.supplier_id) as any; if (!sp) throw bad('Unknown supplier.'); cashAccount(b.account_code);
    const out = db.transaction(() => {
      let total = 0; const farms = new Set<number>(); const al: [number, number][] = [];
      for (const a of b.allocations) {
        const bill = db.prepare('SELECT * FROM supplier_invoices WHERE id=?').get(a.invoice_id) as any; if (!bill || bill.supplier_id !== b.supplier_id) throw bad('That bill is not from this supplier.');
        assertFarm(req.user!, bill.farm_id); farms.add(bill.farm_id);
        const bal = bill.total - (db.prepare('SELECT COALESCE(SUM(amount),0) p FROM supplier_allocations WHERE invoice_id=?').get(bill.id) as any).p;
        const amt = toMinor(a.amount); if (amt > bal) throw conflict(`Bill ${bill.supplier_invoice_no} only has ${fromMinor(bal).toFixed(2)} left to pay. Overpayment refused.`, 'OVERPAYMENT');
        total += amt; al.push([bill.id, amt]);
      }
      if (farms.size !== 1) throw bad('Pay bills for one farm at a time.'); const farm = [...farms][0];
      const no = nextSeq(db, 'supplier_payment', 'PAY');
      const jid = postNew(db, { date: b.pay_date, description: `Payment to ${sp.name}${b.reference ? ' (' + b.reference + ')' : ''}`, source_type: 'SUPPLIER_PAYMENT', farm_id: farm, reference: no, user_id: req.user!.id,
        lines: [{ account_code: '2000', debit: total, farm_id: farm }, { account_code: b.account_code, credit: total, farm_id: farm }] });
      const pid = Number(db.prepare('INSERT INTO supplier_payments(pay_no,supplier_id,farm_id,pay_date,amount,method,account_code,reference,journal_id,notes,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
        .run(no, b.supplier_id, farm, b.pay_date, total, b.method, b.account_code, b.reference, jid, b.notes, req.user!.id).lastInsertRowid);
      const ins = db.prepare('INSERT INTO supplier_allocations(payment_id,invoice_id,amount) VALUES(?,?,?)'); for (const [i, a] of al) ins.run(pid, i, a);
      audit(db, ctxOf(req), 'CREATE', 'supplier_payments', pid, { farmId: farm, after: b }); return { id: pid, pay_no: no, amount: fromMinor(total), journal_id: jid };
    })();
    res.status(201).json(out);
  }));
  r.get('/procurement/ageing', requirePerm('procurement.read', 'procurement.pay'), w((req, res) => {
    const rows = (db.prepare(`SELECT b.*, sp.name supplier_name FROM supplier_invoices b JOIN suppliers sp ON sp.id=b.supplier_id WHERE ${farmSql(req.user!, 'b.farm_id')}`).all() as any[]).map(billRow).filter(x => x.balance > 0);
    const by = new Map<string, any>();
    for (const x of rows) { const e = by.get(x.supplier_name) || { name: x.supplier_name, current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0, total: 0 }; e[age(x.due_date)] += x.balance; e.total += x.balance; by.set(x.supplier_name, e); }
    res.json([...by.values()].map(e => Object.fromEntries(Object.entries(e).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v * 100) / 100 : v]))).sort((a: any, b: any) => b.total - a.total));
  }));

  // ================= CUSTOMERS AND PRICES =================
  const invBalanceSql = `(i.total - COALESCE((SELECT SUM(amount) FROM receipt_allocations a WHERE a.invoice_id=i.id),0) - COALESCE((SELECT SUM(amount) FROM credit_notes c WHERE c.invoice_id=i.id),0))`;
  const custBalance = (cid: number) => (db.prepare(`SELECT COALESCE(SUM(${invBalanceSql}),0) b FROM sales_invoices i WHERE i.customer_id=?`).get(cid) as any).b as number;
  r.get('/sales/customers', requirePerm('sales.read', 'sales.receive'), w((req, res) => {
    res.json((db.prepare(`SELECT c.*, COALESCE((SELECT SUM(${invBalanceSql}) FROM sales_invoices i WHERE i.customer_id=c.id AND ${farmSql(req.user!, 'i.farm_id')}),0) balance,
      (SELECT MAX(invoice_date) FROM sales_invoices i WHERE i.customer_id=c.id) last_sale FROM customers c ORDER BY c.active DESC, c.name`).all() as any[]).map(x => ({ ...x, credit_limit: fromMinor(x.credit_limit), balance: fromMinor(x.balance) })));
  }));
  r.post('/sales/customers', requirePerm('sales.write'), w((req, res) => {
    const b = parse(partyBody.extend({ payment_terms_days: z.number().int().min(0).max(365).default(0) }), req.body);
    const cid = db.transaction(() => { const code = b.code || nextSeq(db, 'customer', 'CUS', 4);
      const x = Number(db.prepare('INSERT INTO customers(code,name,contact_person,phone,email,momo_number,address,tin,credit_limit,payment_terms_days,active,notes) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(code, b.name, b.contact_person, b.phone, b.email, b.momo_number, b.address, b.tin, toMinor(b.credit_limit), b.payment_terms_days, +b.active, b.notes).lastInsertRowid);
      audit(db, ctxOf(req), 'CREATE', 'customers', x, { after: b }); return x; })();
    res.status(201).json({ id: cid });
  }));
  r.put('/sales/customers/:id', requirePerm('sales.write'), w((req, res) => {
    const cid = id(req); const before = db.prepare('SELECT * FROM customers WHERE id=?').get(cid) as any; if (!before) throw notFound(); const b = parse(partyBody.extend({ payment_terms_days: z.number().int().min(0).max(365).default(0) }), req.body);
    db.prepare('UPDATE customers SET code=?,name=?,contact_person=?,phone=?,email=?,momo_number=?,address=?,tin=?,credit_limit=?,payment_terms_days=?,active=?,notes=? WHERE id=?')
      .run(b.code || before.code, b.name, b.contact_person, b.phone, b.email, b.momo_number, b.address, b.tin, toMinor(b.credit_limit), b.payment_terms_days, +b.active, b.notes, cid);
    audit(db, ctxOf(req), 'UPDATE', 'customers', cid, { before, after: b }); res.json({ ok: true });
  }));
  r.get('/sales/customers/:id/statement', requirePerm('sales.read', 'sales.receive'), w((req, res) => {
    const c = db.prepare('SELECT * FROM customers WHERE id=?').get(id(req)) as any; if (!c) throw notFound();
    const sc = farmSql(req.user!, 'farm_id');
    const ev = [...(db.prepare(`SELECT invoice_date d, 'Invoice ' || inv_no ref, total debit, 0 credit FROM sales_invoices WHERE customer_id=? AND ${sc}`).all(c.id) as any[]),
      ...(db.prepare(`SELECT receipt_date d, 'Payment ' || rcpt_no || COALESCE(' ' || reference,'') ref, 0 debit, amount credit FROM customer_receipts WHERE customer_id=? AND ${sc}`).all(c.id) as any[]),
      ...(db.prepare(`SELECT cn.cn_date d, 'Credit note ' || cn.cn_no || ' — ' || cn.reason ref, 0 debit, cn.amount credit FROM credit_notes cn JOIN sales_invoices i ON i.id=cn.invoice_id WHERE i.customer_id=? AND ${farmSql(req.user!, 'i.farm_id')}`).all(c.id) as any[])]
      .sort((a, b) => a.d.localeCompare(b.d));
    let bal = 0; res.json({ customer: { ...c, credit_limit: fromMinor(c.credit_limit) }, lines: ev.map(e => { bal += e.debit - e.credit; return { ...e, debit: fromMinor(e.debit), credit: fromMinor(e.credit), balance: fromMinor(bal) }; }), balance: fromMinor(bal) });
  }));
  r.get('/sales/prices', requirePerm('sales.read'), w((req, res) => {
    res.json((db.prepare(`SELECT i.id item_id, i.sku, i.name, i.unit, i.category, sp.unit_price, sp.updated_at, (SELECT COALESCE(SUM(v.qty),0) FROM stock_valuation v JOIN locations l ON l.id=v.warehouse_id WHERE v.item_id=i.id AND ${farmSql(req.user!, 'l.farm_id')}) on_hand
      FROM items i LEFT JOIN sale_prices sp ON sp.item_id=i.id WHERE i.active=1 ORDER BY (sp.unit_price IS NULL), i.category IN ('HARVESTED_CROP','EGGS','POULTRY_PRODUCT','LIVESTOCK_PRODUCT') DESC, i.name`).all() as any[])
      .map(x => ({ ...x, unit_price: x.unit_price == null ? null : fromMinor(x.unit_price) })));
  }));
  r.put('/sales/prices/:id', requirePerm('sales.write'), w((req, res) => {
    const iid = id(req); if (!db.prepare('SELECT 1 FROM items WHERE id=?').get(iid)) throw notFound('Item not found.'); const b = parse(z.object({ unit_price: money }), req.body);
    const before = db.prepare('SELECT * FROM sale_prices WHERE item_id=?').get(iid);
    db.prepare('INSERT INTO sale_prices(item_id,unit_price,updated_by,updated_at) VALUES(?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(item_id) DO UPDATE SET unit_price=excluded.unit_price, updated_by=excluded.updated_by, updated_at=CURRENT_TIMESTAMP').run(iid, toMinor(b.unit_price), req.user!.id);
    audit(db, ctxOf(req), 'PRICE', 'sale_prices', iid, { before, after: b }); res.json({ ok: true });
  }));

  // ================= SALES ORDERS, DISPATCH AND INVOICES =================
  const reserved = (itemId: number, whId: number, exceptSo?: number) => (db.prepare(`SELECT COALESCE(SUM(l.qty),0) q FROM so_lines l JOIN sales_orders o ON o.id=l.so_id WHERE o.status='CONFIRMED' AND l.item_id=? AND o.warehouse_id=? ${exceptSo ? 'AND o.id<>' + exceptSo : ''}`).get(itemId, whId) as any).q as number;
  const onHand = (itemId: number, whId: number) => ((db.prepare('SELECT qty FROM stock_valuation WHERE item_id=? AND warehouse_id=?').get(itemId, whId) as any)?.qty ?? 0) as number;
  r.get('/sales/available', requirePerm('sales.read'), w((req, res) => {
    const q = parse(z.object({ warehouse_id: z.coerce.number().int() }), req.query); assertFarm(req.user!, whFarm(q.warehouse_id));
    res.json((db.prepare('SELECT v.item_id, i.sku, i.name, i.unit, v.qty, sp.unit_price FROM stock_valuation v JOIN items i ON i.id=v.item_id LEFT JOIN sale_prices sp ON sp.item_id=i.id WHERE v.warehouse_id=? AND v.qty > 0 ORDER BY i.name').all(q.warehouse_id) as any[])
      .map(x => ({ ...x, reserved: reserved(x.item_id, q.warehouse_id), available: round3(x.qty - reserved(x.item_id, q.warehouse_id)), unit_price: x.unit_price == null ? null : fromMinor(x.unit_price) })));
  }));
  const soSql = `SELECT o.*, c.name customer_name, f.name farm_name, l.name warehouse_name, i.inv_no FROM sales_orders o JOIN customers c ON c.id=o.customer_id JOIN farms f ON f.id=o.farm_id JOIN locations l ON l.id=o.warehouse_id LEFT JOIN sales_invoices i ON i.id=o.invoice_id`;
  const soRow = (o: any) => { const lines = (db.prepare('SELECT l.*, i.sku, i.name item_name, i.unit FROM so_lines l JOIN items i ON i.id=l.item_id WHERE so_id=?').all(o.id) as any[]).map(l => ({ ...l, unit_price: fromMinor(l.unit_price), amount: fromMinor(Math.round(l.qty * l.unit_price)) }));
    return { ...o, lines, total: Math.round(lines.reduce((a, l) => a + l.amount, 0) * 100) / 100 }; };
  r.get('/sales/orders', requirePerm('sales.read'), w((req, res) => {
    const q = parse(z.object({ status: z.enum(['CONFIRMED', 'DISPATCHED', 'CANCELLED']).optional() }), req.query);
    res.json((db.prepare(`${soSql} WHERE ${farmSql(req.user!, 'o.farm_id')} ${q.status ? `AND o.status='${q.status}'` : ''} ORDER BY o.id DESC LIMIT 500`).all() as any[]).map(soRow));
  }));
  const creditCheck = (cust: any, adding: number) => { if (cust.credit_limit > 0 && custBalance(cust.id) + adding > cust.credit_limit) throw conflict(`This would take ${cust.name} over their credit limit of GH₵ ${fromMinor(cust.credit_limit).toFixed(2)} (owing GH₵ ${fromMinor(custBalance(cust.id)).toFixed(2)}). Collect payment first or raise the limit.`, 'CREDIT_LIMIT'); };
  r.post('/sales/orders', requirePerm('sales.write'), w((req, res) => {
    const b = parse(z.object({ customer_id: z.number().int(), warehouse_id: z.number().int(), order_date: dateStr, delivery_date: dateStr.nullish(), notes: s(300),
      lines: z.array(z.object({ item_id: z.number().int(), qty: z.number().positive(), unit_price: money })).min(1) }), req.body);
    const farm = whFarm(b.warehouse_id); assertFarm(req.user!, farm);
    const cust = db.prepare('SELECT * FROM customers WHERE id=? AND active=1').get(b.customer_id) as any; if (!cust) throw bad('Unknown or inactive customer.');
    const need2 = new Map<number, number>(); for (const l of b.lines) need2.set(l.item_id, (need2.get(l.item_id) || 0) + l.qty);
    for (const [it, q] of need2) { const avail = round3(onHand(it, b.warehouse_id) - reserved(it, b.warehouse_id)); const nm = (db.prepare('SELECT name FROM items WHERE id=?').get(it) as any)?.name;
      if (!nm) throw bad('Unknown item.'); if (q > avail + 0.0005) throw conflict(`Only ${avail} of ${nm} is available in that store (after other confirmed orders).`, 'INSUFFICIENT_STOCK'); }
    const total = b.lines.reduce((a, l) => a + Math.round(l.qty * toMinor(l.unit_price)), 0); creditCheck(cust, total);
    const out = db.transaction(() => { const no = nextSeq(db, 'sales_order', 'SO');
      const oid = Number(db.prepare('INSERT INTO sales_orders(so_no,farm_id,customer_id,warehouse_id,order_date,delivery_date,created_by,notes) VALUES(?,?,?,?,?,?,?,?)').run(no, farm, b.customer_id, b.warehouse_id, b.order_date, b.delivery_date ?? null, req.user!.id, b.notes).lastInsertRowid);
      const ins = db.prepare('INSERT INTO so_lines(so_id,item_id,qty,unit_price) VALUES(?,?,?,?)'); for (const l of b.lines) ins.run(oid, l.item_id, l.qty, toMinor(l.unit_price));
      audit(db, ctxOf(req), 'CREATE', 'sales_orders', oid, { farmId: farm, after: b }); return { id: oid, so_no: no, total: fromMinor(total) }; })();
    res.status(201).json(out);
  }));
  const soOf = (req: Request) => { const o = db.prepare(`${soSql} WHERE o.id=?`).get(id(req)) as any; if (!o) throw notFound('Sales order not found.'); assertFarm(req.user!, o.farm_id); return o; };
  r.post('/sales/orders/:id/cancel', requirePerm('sales.write'), w((req, res) => {
    const o = soOf(req); if (o.status !== 'CONFIRMED') throw conflict('Only orders not yet dispatched can be cancelled.'); const b = parse(z.object({ reason: z.string().trim().min(3).max(300) }), req.body);
    db.prepare("UPDATE sales_orders SET status='CANCELLED', notes=TRIM(COALESCE(notes,'')||' Cancelled: '||?) WHERE id=?").run(b.reason, o.id);
    audit(db, ctxOf(req), 'CANCEL', 'sales_orders', o.id, { farmId: o.farm_id, after: b }); res.json({ ok: true });
  }));
  /** Creates the invoice and its journal (Dr receivable, Cr sales). Lines carry minor units. */
  const makeInvoice = (req: Request, cust: any, farm: number, date: string, lines: { item_id: number | null; description: string; qty: number; unit_price: number; income_account_code: string }[], soId: number | null, cogs: number, notes: string | null) => {
    const total = lines.reduce((a, l) => a + Math.round(l.qty * l.unit_price), 0); if (total <= 0) throw bad('The invoice total must be more than zero.');
    const no = nextSeq(db, 'sales_invoice', 'INV'); const byAcct = new Map<string, number>();
    for (const l of lines) { const a = db.prepare('SELECT type, active FROM accounts WHERE code=?').get(l.income_account_code) as any; if (!a || a.type !== 'INCOME' || !a.active) throw bad(`Account ${l.income_account_code} is not an income account.`);
      byAcct.set(l.income_account_code, (byAcct.get(l.income_account_code) || 0) + Math.round(l.qty * l.unit_price)); }
    const jid = postNew(db, { date, description: `Invoice ${no} to ${cust.name}`, source_type: 'SALES_INVOICE', farm_id: farm, reference: no, user_id: req.user!.id,
      lines: [{ account_code: '1100', debit: total, farm_id: farm }, ...[...byAcct].filter(([, v]) => v > 0).map(([code, v]) => ({ account_code: code, credit: v, farm_id: farm }))] });
    const iid = Number(db.prepare('INSERT INTO sales_invoices(inv_no,customer_id,farm_id,so_id,invoice_date,due_date,total,cost_of_sales,journal_id,notes,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(no, cust.id, farm, soId, date, addDays(date, cust.payment_terms_days), total, cogs, jid, notes, req.user!.id).lastInsertRowid);
    const ins = db.prepare('INSERT INTO sales_invoice_lines(invoice_id,item_id,description,qty,unit_price,amount,income_account_code) VALUES(?,?,?,?,?,?,?)');
    for (const l of lines) ins.run(iid, l.item_id, l.description, l.qty, l.unit_price, Math.round(l.qty * l.unit_price), l.income_account_code);
    return { id: iid, inv_no: no, total, journal_id: jid };
  };
  const recordReceipt = (req: Request, cust: any, b: { receipt_date: string; method: string; account_code: string; reference?: string | null; notes?: string | null }, allocations: [number, number][]) => {
    cashAccount(b.account_code); const farms = new Set<number>(); let total = 0;
    for (const [iid, amt] of allocations) { const inv0 = db.prepare(`SELECT i.*, ${invBalanceSql} bal FROM sales_invoices i WHERE i.id=?`).get(iid) as any;
      if (!inv0 || inv0.customer_id !== cust.id) throw bad('That invoice is not for this customer.'); assertFarm(req.user!, inv0.farm_id); farms.add(inv0.farm_id);
      if (amt > inv0.bal) throw conflict(`Invoice ${inv0.inv_no} only has GH₵ ${fromMinor(inv0.bal).toFixed(2)} outstanding. Overpayment refused.`, 'OVERPAYMENT'); total += amt; }
    if (farms.size !== 1) throw bad('Record payments for one farm at a time.'); const farm = [...farms][0];
    const no = nextSeq(db, 'customer_receipt', 'RCT');
    const jid = postNew(db, { date: b.receipt_date, description: `Payment from ${cust.name}${b.reference ? ' (' + b.reference + ')' : ''}`, source_type: 'CUSTOMER_RECEIPT', farm_id: farm, reference: no, user_id: req.user!.id,
      lines: [{ account_code: b.account_code, debit: total, farm_id: farm }, { account_code: '1100', credit: total, farm_id: farm }] });
    const rid = Number(db.prepare('INSERT INTO customer_receipts(rcpt_no,customer_id,farm_id,receipt_date,amount,method,account_code,reference,journal_id,notes,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(no, cust.id, farm, b.receipt_date, total, b.method, b.account_code, b.reference ?? null, jid, b.notes ?? null, req.user!.id).lastInsertRowid);
    const ins = db.prepare('INSERT INTO receipt_allocations(receipt_id,invoice_id,amount) VALUES(?,?,?)'); for (const [i, a] of allocations) ins.run(rid, i, a);
    return { id: rid, rcpt_no: no, amount: fromMinor(total), journal_id: jid };
  };
  r.post('/sales/orders/:id/dispatch', requirePerm('sales.write'), w((req, res) => {
    const o = soOf(req); if (o.status !== 'CONFIRMED') throw conflict('This order is not waiting to be dispatched.'); need(req, 'inventory.issue');
    const b = parse(z.object({ dispatch_date: dateStr }), req.body); if (b.dispatch_date < o.order_date) throw bad('Dispatch date is before the order date.');
    const cust = db.prepare('SELECT * FROM customers WHERE id=?').get(o.customer_id) as any;
    const out = db.transaction(() => {
      const lines = db.prepare('SELECT l.*, i.category, i.name item_name, i.unit FROM so_lines l JOIN items i ON i.id=l.item_id WHERE so_id=?').all(o.id) as any[]; let cogs = 0;
      for (const l of lines) { const x = inv.issueStock(db, actor(req), { warehouse_id: o.warehouse_id, item_id: l.item_id, qty: l.qty, movement_date: b.dispatch_date, related_activity: 'SALE:' + o.so_no, reference: o.so_no, cost_account_code: '5050', notes: 'Sale to ' + cust.name }); cogs += toMinor(x.value); }
      const invc = makeInvoice(req, cust, o.farm_id, b.dispatch_date, lines.map(l => ({ item_id: l.item_id, description: `${l.item_name} (${l.unit})`, qty: l.qty, unit_price: l.unit_price, income_account_code: INCOME_BY_CATEGORY[l.category] || '4300' })), o.id, cogs, null);
      db.prepare("UPDATE sales_orders SET status='DISPATCHED', invoice_id=? WHERE id=?").run(invc.id, o.id);
      audit(db, ctxOf(req), 'DISPATCH', 'sales_orders', o.id, { farmId: o.farm_id, after: { ...b, invoice: invc.inv_no } }); return { invoice_id: invc.id, inv_no: invc.inv_no, total: fromMinor(invc.total), cost_of_sales: fromMinor(cogs) };
    })();
    res.status(201).json(out);
  }));
  const invRow = (i: any) => { const paid = (db.prepare('SELECT COALESCE(SUM(amount),0) p FROM receipt_allocations WHERE invoice_id=?').get(i.id) as any).p, cn = (db.prepare('SELECT COALESCE(SUM(amount),0) p FROM credit_notes WHERE invoice_id=?').get(i.id) as any).p;
    const bal = i.total - paid - cn; return { ...i, total: fromMinor(i.total), cost_of_sales: fromMinor(i.cost_of_sales), gross_margin: fromMinor(i.total - cn - i.cost_of_sales), paid: fromMinor(paid), credited: fromMinor(cn), balance: fromMinor(bal),
      status: bal <= 0 ? (cn >= i.total ? 'CREDITED' : 'PAID') : paid + cn > 0 ? 'PART_PAID' : i.due_date < today() ? 'OVERDUE' : 'OPEN' }; };
  const invSql = 'SELECT i.*, c.name customer_name, c.phone customer_phone, c.momo_number, f.name farm_name, o.so_no FROM sales_invoices i JOIN customers c ON c.id=i.customer_id JOIN farms f ON f.id=i.farm_id LEFT JOIN sales_orders o ON o.id=i.so_id';
  r.get('/sales/invoices', requirePerm('sales.read', 'sales.receive'), w((req, res) => {
    const q = parse(z.object({ customer_id: z.coerce.number().int().optional(), open: z.coerce.number().optional() }), req.query);
    let rows = (db.prepare(`${invSql} WHERE ${farmSql(req.user!, 'i.farm_id')} ${q.customer_id ? 'AND i.customer_id=' + q.customer_id : ''} ORDER BY i.id DESC LIMIT 1000`).all() as any[]).map(invRow);
    if (q.open) rows = rows.filter(x => x.balance > 0); res.json(rows);
  }));
  r.get('/sales/invoices/:id', requirePerm('sales.read', 'sales.receive'), w((req, res) => {
    const i = db.prepare(`${invSql} WHERE i.id=?`).get(id(req)) as any; if (!i) throw notFound(); assertFarm(req.user!, i.farm_id);
    const company = db.prepare('SELECT name, tin, address, phone, email FROM company WHERE id=1').get();
    res.json({ ...invRow(i), company, lines: (db.prepare('SELECT * FROM sales_invoice_lines WHERE invoice_id=?').all(i.id) as any[]).map(l => ({ ...l, unit_price: fromMinor(l.unit_price), amount: fromMinor(l.amount) })),
      receipts: (db.prepare('SELECT r.rcpt_no, r.receipt_date, r.method, r.reference, a.amount FROM receipt_allocations a JOIN customer_receipts r ON r.id=a.receipt_id WHERE a.invoice_id=?').all(i.id) as any[]).map(x => ({ ...x, amount: fromMinor(x.amount) })),
      credit_notes: (db.prepare('SELECT cn_no, cn_date, amount, reason FROM credit_notes WHERE invoice_id=?').all(i.id) as any[]).map(x => ({ ...x, amount: fromMinor(x.amount) })) });
  }));
  r.post('/sales/invoices', requirePerm('sales.write'), w((req, res) => {
    const b = parse(z.object({ customer_id: z.number().int(), farm_id: z.number().int(), invoice_date: dateStr, notes: s(300),
      lines: z.array(z.object({ description: z.string().trim().min(2).max(200), qty: z.number().positive(), unit_price: money, income_account_code: z.string().max(10).default('4300') })).min(1),
      paid_now: z.object({ method: z.enum(METHODS), account_code: z.string().max(10), reference: s(80) }).nullish() }), req.body);
    farmOk(req, b.farm_id); const cust = db.prepare('SELECT * FROM customers WHERE id=? AND active=1').get(b.customer_id) as any; if (!cust) throw bad('Unknown or inactive customer.');
    if (b.paid_now) need(req, 'sales.receive');
    const total = b.lines.reduce((a, l) => a + Math.round(l.qty * toMinor(l.unit_price)), 0); if (!b.paid_now) creditCheck(cust, total);
    const out = db.transaction(() => {
      const invc = makeInvoice(req, cust, b.farm_id, b.invoice_date, b.lines.map(l => ({ item_id: null, description: l.description, qty: l.qty, unit_price: toMinor(l.unit_price), income_account_code: l.income_account_code })), null, 0, b.notes);
      const rc = b.paid_now ? recordReceipt(req, cust, { receipt_date: b.invoice_date, ...b.paid_now }, [[invc.id, invc.total]]) : null;
      audit(db, ctxOf(req), 'CREATE', 'sales_invoices', invc.id, { farmId: b.farm_id, after: b }); return { id: invc.id, inv_no: invc.inv_no, total: fromMinor(invc.total), receipt: rc };
    })();
    res.status(201).json(out);
  }));
  r.post('/sales/receipts', requirePerm('sales.receive'), w((req, res) => {
    const b = parse(z.object({ customer_id: z.number().int(), receipt_date: dateStr, method: z.enum(METHODS), account_code: z.string().max(10), reference: s(80), notes: s(300),
      allocations: z.array(z.object({ invoice_id: z.number().int(), amount: z.number().positive() })).min(1) }), req.body);
    const cust = db.prepare('SELECT * FROM customers WHERE id=?').get(b.customer_id) as any; if (!cust) throw bad('Unknown customer.');
    const out = db.transaction(() => { const o = recordReceipt(req, cust, b, b.allocations.map(a => [a.invoice_id, toMinor(a.amount)])); audit(db, ctxOf(req), 'CREATE', 'customer_receipts', o.id, { after: b }); return o; })();
    res.status(201).json(out);
  }));
  r.get('/sales/receipts', requirePerm('sales.read', 'sales.receive'), w((req, res) => {
    res.json((db.prepare(`SELECT r.*, c.name customer_name, f.name farm_name, (SELECT GROUP_CONCAT(i.inv_no, ', ') FROM receipt_allocations a JOIN sales_invoices i ON i.id=a.invoice_id WHERE a.receipt_id=r.id) invoices
      FROM customer_receipts r JOIN customers c ON c.id=r.customer_id JOIN farms f ON f.id=r.farm_id WHERE ${farmSql(req.user!, 'r.farm_id')} ORDER BY r.id DESC LIMIT 1000`).all() as any[]).map(x => ({ ...x, amount: fromMinor(x.amount) })));
  }));
  r.post('/sales/invoices/:id/credit', requirePerm('sales.credit'), w((req, res) => {
    const i = db.prepare(`SELECT i.*, ${invBalanceSql} bal, c.name customer_name FROM sales_invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=?`).get(id(req)) as any; if (!i) throw notFound(); assertFarm(req.user!, i.farm_id);
    const b = parse(z.object({ cn_date: dateStr, amount: z.number().positive(), reason: z.string().trim().min(3).max(300) }), req.body); const amt = toMinor(b.amount);
    if (amt > i.bal) throw conflict(`Only GH₵ ${fromMinor(i.bal).toFixed(2)} is outstanding on ${i.inv_no}. A credit note cannot exceed it.`);
    if (b.cn_date < i.invoice_date) throw bad('A credit note cannot be dated before the invoice.');
    const out = db.transaction(() => { const no = nextSeq(db, 'credit_note', 'CN');
      const jid = postNew(db, { date: b.cn_date, description: `Credit note ${no} on ${i.inv_no} (${i.customer_name}): ${b.reason}`, source_type: 'CREDIT_NOTE', farm_id: i.farm_id, reference: no, user_id: req.user!.id,
        lines: [{ account_code: '4900', debit: amt, farm_id: i.farm_id }, { account_code: '1100', credit: amt, farm_id: i.farm_id }] });
      const cid = Number(db.prepare('INSERT INTO credit_notes(cn_no,invoice_id,cn_date,amount,reason,journal_id,created_by) VALUES(?,?,?,?,?,?,?)').run(no, i.id, b.cn_date, amt, b.reason, jid, req.user!.id).lastInsertRowid);
      audit(db, ctxOf(req), 'CREATE', 'credit_notes', cid, { farmId: i.farm_id, after: b }); return { id: cid, cn_no: no }; })();
    res.status(201).json(out);
  }));
  r.get('/sales/ageing', requirePerm('sales.read', 'sales.receive'), w((req, res) => {
    const rows = (db.prepare(`${invSql} WHERE ${farmSql(req.user!, 'i.farm_id')}`).all() as any[]).map(invRow).filter(x => x.balance > 0);
    const by = new Map<string, any>();
    for (const x of rows) { const e = by.get(x.customer_name) || { name: x.customer_name, phone: x.customer_phone, current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0, total: 0 }; e[age(x.due_date)] += x.balance; e.total += x.balance; by.set(x.customer_name, e); }
    res.json([...by.values()].map(e => Object.fromEntries(Object.entries(e).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v * 100) / 100 : v]))).sort((a: any, b: any) => b.total - a.total));
  }));
  r.get('/trade/summary', w((req, res) => {
    const u = req.user!; const out: any = {};
    if (u.permissions.has('sales.read')) { const inv0 = (db.prepare(`${invSql} WHERE ${farmSql(u, 'i.farm_id')}`).all() as any[]).map(invRow);
      out.sales = { receivable: Math.round(inv0.reduce((a, x) => a + x.balance, 0) * 100) / 100, overdue: inv0.filter(x => x.status === 'OVERDUE').length,
        to_dispatch: (db.prepare(`SELECT COUNT(*) c FROM sales_orders o WHERE status='CONFIRMED' AND ${farmSql(u, 'o.farm_id')}`).get() as any).c,
        month_sales: fromMinor((db.prepare(`SELECT COALESCE(SUM(total),0) t FROM sales_invoices i WHERE invoice_date >= ? AND ${farmSql(u, 'i.farm_id')}`).get(today().slice(0, 7) + '-01') as any).t) }; }
    if (u.permissions.has('procurement.read')) { const bl = (db.prepare(`SELECT b.* FROM supplier_invoices b WHERE ${farmSql(u, 'b.farm_id')}`).all() as any[]).map(billRow);
      out.procurement = { payable: Math.round(bl.reduce((a, x) => a + x.balance, 0) * 100) / 100, overdue: bl.filter(x => x.status === 'OVERDUE').length,
        to_approve: (db.prepare(`SELECT (SELECT COUNT(*) FROM purchase_orders p WHERE status='PENDING_APPROVAL' AND ${farmSql(u, 'p.farm_id')}) + (SELECT COUNT(*) FROM requisitions r WHERE status='SUBMITTED' AND ${farmSql(u, 'r.farm_id')}) c`).get() as any).c,
        to_receive: (db.prepare(`SELECT COUNT(*) c FROM purchase_orders p WHERE status IN ('APPROVED','PARTLY_RECEIVED') AND ${farmSql(u, 'p.farm_id')}`).get() as any).c }; }
    res.json(out);
  }));
  return r;
}
