import test from 'node:test';
import assert from 'node:assert/strict';
import { as, iso, q, world } from './helpers';

const gl = (w: any, code: string) => q(w, `SELECT COALESCE(SUM(jl.debit)-SUM(jl.credit),0) b FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id JOIN journals j ON j.id=jl.journal_id WHERE a.code=? AND j.status IN ('POSTED','REVERSED')`, code).b;
const base = (w: any) => { const f1 = q(w, 'SELECT id FROM farms ORDER BY id LIMIT 1').id;
  return { f1, wh1: q(w, "SELECT id FROM locations WHERE farm_id=? AND type='WAREHOUSE'", f1).id, npk: q(w, "SELECT id FROM items WHERE sku='FER-0001'").id, layer: q(w, "SELECT id FROM items WHERE sku='FEE-0001'").id }; };

test('procurement and sales', async (t) => {
  await t.test('procure to pay: approval, receiving, three-way match, variance, no duplicates or overpayment, ledger agrees', async () => {
    const w = await world({ demo: true }); try {
      const k = base(w); const md = await as(w, 'md'); const gm = await as(w, 'groupmgr'); const acc = await as(w, 'accountant'); const store = await as(w, 'store1');
      const sup = (await md.post('/procurement/suppliers', { name: 'Northern Agro Inputs', payment_terms_days: 30 })).body.id;
      const rq = (await md.post('/procurement/requisitions', { farm_id: k.f1, req_date: iso(-10), reason: 'Top dressing for maize', lines: [{ item_id: k.npk, qty: 40, est_unit_cost: 255 }] })).body;
      assert.equal((await md.post(`/procurement/requisitions/${rq.id}/decide`, { approve: true })).status, 403, 'no self-approval');
      assert.equal((await gm.post(`/procurement/requisitions/${rq.id}/decide`, { approve: true })).status, 200);
      const qt = (await md.post(`/procurement/requisitions/${rq.id}/quotations`, { supplier_id: sup, quote_date: iso(-9), total: 10200, delivery_days: 3 })).body.id;
      assert.equal((await md.post(`/procurement/quotations/${qt}/select`, {})).status, 200);
      const po = (await md.post('/procurement/orders', { supplier_id: sup, warehouse_id: k.wh1, order_date: iso(-8), requisition_id: rq.id, quotation_id: qt, lines: [{ item_id: k.npk, qty: 40, unit_cost: 255 }] })).body;
      assert.equal(po.status, 'PENDING_APPROVAL', 'GH₵ 10,200 is above the GH₵ 5,000 threshold');
      const line = q(w, 'SELECT id FROM po_lines WHERE po_id=?', po.id).id;
      assert.equal((await store.post(`/procurement/orders/${po.id}/receive`, { receipt_date: iso(-6), lines: [{ po_line_id: line, qty: 10 }] })).status, 409, 'unapproved order cannot be received');
      assert.equal((await md.post(`/procurement/orders/${po.id}/decide`, { approve: true })).status, 403, 'creator cannot approve');
      assert.equal((await gm.post(`/procurement/orders/${po.id}/decide`, { approve: true })).status, 200);
      assert.equal((await store.post(`/procurement/orders/${po.id}/receive`, { receipt_date: iso(-6), lines: [{ po_line_id: line, qty: 41 }] })).status, 400, 'more than ordered refused');
      const g1 = await store.post(`/procurement/orders/${po.id}/receive`, { receipt_date: iso(-6), delivery_note: 'DN-77', lines: [{ po_line_id: line, qty: 30 }] });
      assert.equal(g1.status, 201, JSON.stringify(g1.body)); assert.equal(g1.body.value, 7650); assert.equal(q(w, 'SELECT status FROM purchase_orders WHERE id=?', po.id).status, 'PARTLY_RECEIVED');
      assert.equal(gl(w, '2210'), -765000, 'received but not billed sits in GRNI');
      assert.equal((await acc.post('/procurement/bills', { supplier_id: sup, supplier_invoice_no: 'NAI-1001', invoice_date: iso(-5), po_id: po.id, lines: [{ po_line_id: line, qty: 40, amount: 10200 }] })).status, 409, 'cannot bill more than received');
      const bill = await acc.post('/procurement/bills', { supplier_id: sup, supplier_invoice_no: 'NAI-1001', invoice_date: iso(-5), po_id: po.id,
        lines: [{ po_line_id: line, qty: 30, amount: 7710 }, { description: 'Delivery charge', qty: 1, amount: 150, expense_account_code: '5000' }] });
      assert.equal(bill.status, 201, JSON.stringify(bill.body)); assert.equal(bill.body.price_variance, 60); assert.equal(bill.body.total, 7860);
      assert.equal(gl(w, '2210'), 0, 'GRNI cleared by the matched bill');
      const dup = await acc.post('/procurement/bills', { supplier_id: sup, supplier_invoice_no: 'NAI-1001', invoice_date: iso(-4), lines: [{ description: 'x', qty: 1, amount: 1, expense_account_code: '5000' }], farm_id: k.f1 });
      assert.equal(dup.status, 409); assert.equal(dup.body.code, 'DUPLICATE_BILL');
      const ap0 = gl(w, '2000');
      const over = await acc.post('/procurement/payments', { supplier_id: sup, pay_date: iso(-1), method: 'MOBILE_MONEY', account_code: '1020', allocations: [{ invoice_id: bill.body.id, amount: 8000 }] });
      assert.equal(over.status, 409); assert.equal(over.body.code, 'OVERPAYMENT');
      assert.equal((await acc.post('/procurement/payments', { supplier_id: sup, pay_date: iso(-1), method: 'BANK', account_code: '4000', allocations: [{ invoice_id: bill.body.id, amount: 100 }] })).status, 400, 'must pay from a cash account');
      const pay = await acc.post('/procurement/payments', { supplier_id: sup, pay_date: iso(-1), method: 'BANK', account_code: '1010', reference: 'TRF-55', allocations: [{ invoice_id: bill.body.id, amount: 5000 }] });
      assert.equal(pay.status, 201, JSON.stringify(pay.body)); assert.equal(gl(w, '2000') - ap0, 500000);
      const b = (await acc.get('/procurement/bills')).body.find((x: any) => x.id === bill.body.id); assert.equal(b.balance, 2860); assert.equal(b.status, 'PART_PAID');
      const s = (await acc.get('/procurement/suppliers')).body.find((x: any) => x.id === sup); assert.equal(s.balance, 2860);
      assert.equal((await store.post('/procurement/payments', { supplier_id: sup, pay_date: iso(), method: 'CASH', account_code: '1000', allocations: [{ invoice_id: bill.body.id, amount: 1 }] })).status, 403, 'storekeeper cannot pay');
      assert.equal((await acc.get('/procurement/ageing')).body.find((x: any) => x.name === 'Northern Agro Inputs').total, 2860);
    } finally { await w.close(); }
  });

  await t.test('order to cash: availability and reservations, credit limit, dispatch costs stock, receipts and credit notes, ledger agrees', async () => {
    const w = await world({ demo: true }); try {
      const k = base(w); const md = await as(w, 'md'); const acc = await as(w, 'accountant'); const fm1 = await as(w, 'fm1');
      const eggs = Number(w.db.prepare("INSERT INTO items(sku,name,category,unit) VALUES('EGG-T','Egg crate','EGGS','crate')").run().lastInsertRowid);
      assert.equal((await md.post('/inventory/receive', { warehouse_id: k.wh1, item_id: eggs, qty: 100, unit_cost: 40, movement_date: iso(-3), credit_account_code: '5000' })).status, 201);
      assert.equal((await md.put(`/sales/prices/${eggs}`, { unit_price: 60 })).status, 200);
      const cust = (await md.post('/sales/customers', { name: 'Tamale Market Queen', phone: '024 000 0000', credit_limit: 5000, payment_terms_days: 14 })).body.id;
      const big = await md.post('/sales/orders', { customer_id: cust, warehouse_id: k.wh1, order_date: iso(-2), lines: [{ item_id: eggs, qty: 101, unit_price: 60 }] });
      assert.equal(big.status, 409); assert.equal(big.body.code, 'INSUFFICIENT_STOCK');
      const o1 = (await md.post('/sales/orders', { customer_id: cust, warehouse_id: k.wh1, order_date: iso(-2), lines: [{ item_id: eggs, qty: 70, unit_price: 60 }] })).body;
      const o2 = await md.post('/sales/orders', { customer_id: cust, warehouse_id: k.wh1, order_date: iso(-2), lines: [{ item_id: eggs, qty: 40, unit_price: 60 }] });
      assert.equal(o2.status, 409, 'reserved by the first order'); assert.equal((await md.get(`/sales/available?warehouse_id=${k.wh1}`)).body.find((x: any) => x.item_id === eggs).available, 30);
      const ar0 = gl(w, '1100'), cos0 = gl(w, '5050');
      const d = await md.post(`/sales/orders/${o1.id}/dispatch`, { dispatch_date: iso(-1) }); assert.equal(d.status, 201, JSON.stringify(d.body));
      assert.equal(d.body.total, 4200); assert.equal(d.body.cost_of_sales, 2800); assert.equal(gl(w, '1100') - ar0, 420000); assert.equal(gl(w, '5050') - cos0, 280000);
      assert.equal(gl(w, '4100'), -420000 - 620000, 'egg sales income (demo already had GH₵ 6,200 egg sales)');
      assert.equal(q(w, 'SELECT qty FROM stock_valuation WHERE item_id=? AND warehouse_id=?', eggs, k.wh1).qty, 30);
      const lim = await md.post('/sales/orders', { customer_id: cust, warehouse_id: k.wh1, order_date: iso(-1), lines: [{ item_id: eggs, qty: 20, unit_price: 60 }] });
      assert.equal(lim.status, 409); assert.equal(lim.body.code, 'CREDIT_LIMIT', '4,200 owing + 1,200 > 5,000 limit');
      const inv = d.body.invoice_id;
      assert.equal((await acc.post('/sales/receipts', { customer_id: cust, receipt_date: iso(), method: 'MOBILE_MONEY', account_code: '1020', allocations: [{ invoice_id: inv, amount: 5000 }] })).body.code, 'OVERPAYMENT');
      assert.equal((await acc.post('/sales/receipts', { customer_id: cust, receipt_date: iso(), method: 'MOBILE_MONEY', account_code: '1020', reference: 'MoMo 8812', allocations: [{ invoice_id: inv, amount: 3000 }] })).status, 201);
      assert.equal((await md.post(`/sales/invoices/${inv}/credit`, { cn_date: iso(), amount: 1300, reason: 'Too much' })).status, 409, 'credit note above balance refused');
      assert.equal((await acc.post(`/sales/invoices/${inv}/credit`, { cn_date: iso(), amount: 120, reason: 'Two cracked crates' })).status, 201);
      const iv = (await acc.get(`/sales/invoices/${inv}`)).body; assert.equal(iv.balance, 1080); assert.equal(iv.status, 'PART_PAID'); assert.equal(iv.gross_margin, 1280);
      assert.equal(gl(w, '1100') - ar0, 108000, 'receivable = invoice - receipt - credit note');
      const st = (await acc.get(`/sales/customers/${cust}/statement`)).body; assert.equal(st.balance, 1080); assert.equal(st.lines.length, 3);
      const cash = await md.post('/sales/invoices', { customer_id: cust, farm_id: k.f1, invoice_date: iso(), lines: [{ description: 'Goat (GT-009)', qty: 1, unit_price: 900, income_account_code: '4200' }], paid_now: { method: 'CASH', account_code: '1000' } });
      assert.equal(cash.status, 201, JSON.stringify(cash.body)); assert.equal((await md.get(`/sales/invoices/${cash.body.id}`)).body.status, 'PAID');
      assert.equal((await acc.get('/sales/ageing')).body.find((x: any) => x.name === 'Tamale Market Queen').total, 1080);
      const fm2 = await as(w, 'fm2'); assert.equal((await fm2.get('/sales/invoices')).body.filter((x: any) => x.customer_id === cust).length, 0, 'other farm cannot see these invoices');
      assert.equal((await fm1.post(`/sales/invoices/${inv}/credit`, { cn_date: iso(), amount: 1, reason: 'test' })).status, 403, 'farm manager cannot issue credit notes');
    } finally { await w.close(); }
  });
});
