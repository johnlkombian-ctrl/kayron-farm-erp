import test from 'node:test';
import assert from 'node:assert/strict';
import { as, iso, q, qa, world } from './helpers';

const gl = (w: any, code: string, farm: number) => q(w, `SELECT COALESCE(SUM(jl.debit)-SUM(jl.credit),0) b FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id JOIN journals j ON j.id=jl.journal_id WHERE a.code=? AND jl.farm_id=? AND j.status IN ('POSTED','REVERSED')`, code, farm).b;
const lastMonth = () => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 7); };
const newFarm = (w: any, code: string) => Number(w.db.prepare("INSERT INTO farms(code,name,enterprise_types,location) VALUES(?,?,'CROP','Test')").run(code, 'Farm ' + code).lastInsertRowid);

test('people, payroll, equipment and quality', async (t) => {
  await t.test('payroll: refused until rates are entered, correct pay maths, segregation, ledger, locking, payment and remittance', async () => {
    const w = await world({ demo: true }); try {
      const md = await as(w, 'md'); const acc = await as(w, 'accountant'); const gm = await as(w, 'groupmgr'); const fm1 = await as(w, 'fm1');
      const f = newFarm(w, 'KF-PT'); const p = lastMonth();
      const kofi = (await md.post('/hr/employees', { farm_id: f, name: 'Kofi Mensah', job_title: 'Tractor operator', pay_basis: 'MONTHLY', base_rate: 3000, start_date: '2025-01-01' })).body.id;
      const ama = (await md.post('/hr/employees', { farm_id: f, name: 'Ama Casual', employment_type: 'CASUAL', pay_basis: 'DAILY', base_rate: 50, ssnit_member: false, paye_applies: false, start_date: '2025-06-01' })).body.id;
      assert.equal((await fm1.get('/hr/employees')).body.some((e: any) => e.id === kofi), false, 'farm manager only sees own farm staff');
      await acc.post(`/hr/employees/${kofi}/pay-items`, { kind: 'ALLOWANCE', name: 'Transport', amount: 200, taxable: true });
      await acc.post(`/hr/employees/${kofi}/pay-items`, { kind: 'ALLOWANCE', name: 'Meals', amount: 100, taxable: false });
      await acc.post(`/hr/employees/${kofi}/pay-items`, { kind: 'DEDUCTION', name: 'Salary advance', amount: 50 });
      const day = (n: number) => `${p}-${String(n).padStart(2, '0')}`;
      await md.post('/hr/attendance', { farm_id: f, work_date: day(3), entries: [{ employee_id: kofi, status: 'ABSENT' }, { employee_id: ama, status: 'PRESENT', overtime_hours: 2 }] });
      for (const d of [4, 5]) await md.post('/hr/attendance', { farm_id: f, work_date: day(d), entries: [{ employee_id: ama, status: 'PRESENT' }] });
      await md.post('/hr/attendance', { farm_id: f, work_date: day(6), entries: [{ employee_id: ama, status: 'HALF_DAY' }] });
      assert.equal((await md.post('/hr/attendance', { farm_id: f, work_date: iso(2), entries: [{ employee_id: ama, status: 'PRESENT' }] })).status, 400, 'no future attendance');
      const nc = await acc.post('/payroll/runs', { farm_id: f, period: p, pay_date: iso() }); assert.equal(nc.status, 409); assert.equal(nc.body.code, 'PAYROLL_NOT_CONFIGURED');
      assert.equal((await fm1.put('/payroll/settings', { ssnit_employee_rate: 5.5, ssnit_employer_rate: 13, source_note: 'x', bands: [{ rate: 0 }] })).status, 403);
      const st = await acc.put('/payroll/settings', { ssnit_employee_rate: 5.5, ssnit_employer_rate: 13, source_note: 'Test rates only', bands: [{ band_width: 500, rate: 0 }, { band_width: 1000, rate: 10 }, { band_width: null, rate: 20 }] });
      assert.equal(st.status, 200, JSON.stringify(st.body)); assert.equal(st.body.ready, true);
      assert.equal((await acc.put('/payroll/settings', { ssnit_employee_rate: 5.5, ssnit_employer_rate: 13, source_note: 'x', bands: [{ band_width: null, rate: 0 }, { band_width: 100, rate: 5 }] })).status, 400, 'open band must be last');
      const run = await acc.post('/payroll/runs', { farm_id: f, period: p, pay_date: iso() }); assert.equal(run.status, 201, JSON.stringify(run.body));
      assert.equal((await acc.post('/payroll/runs', { farm_id: f, period: p, pay_date: iso() })).body.code, 'DUPLICATE_RUN');
      const det = (await acc.get(`/payroll/runs/${run.body.id}`)).body; const k = det.payslips.find((x: any) => x.employee_id === kofi), a = det.payslips.find((x: any) => x.employee_id === ama);
      // Kofi: 3000 less one absent day (3000/26) = 2884.62; SSNIT 5.5% = 158.65; taxable 2884.62+200-158.65 = 2925.97; PAYE 0 + 100 + 285.19 = 385.19
      assert.deepEqual([k.basic, k.gross, k.ssnit_employee, k.taxable, k.paye, k.other_deductions, k.net, k.ssnit_employer], [2884.62, 3184.62, 158.65, 2925.97, 385.19, 50, 2590.78, 375]);
      // Ama: 3.5 days x 50 = 175; overtime 2h x 6.25 x 1.5 = 18.75; no SSNIT or PAYE
      assert.deepEqual([a.days_worked, a.basic, a.overtime, a.gross, a.ssnit_employee, a.paye, a.net], [3.5, 175, 18.75, 193.75, 0, 0, 193.75]);
      assert.equal((await acc.post(`/payroll/runs/${run.body.id}/approve`, {})).status, 403, 'preparer cannot approve');
      assert.equal((await acc.post(`/payroll/runs/${run.body.id}/pay`, { pay_date: iso(), account_code: '1020' })).status, 409, 'cannot pay before approval');
      assert.equal((await gm.post(`/payroll/runs/${run.body.id}/approve`, {})).status, 200);
      assert.equal(gl(w, '5300', f), 337837); assert.equal(gl(w, '5310', f), 37500); assert.equal(gl(w, '2310', f), -38519); assert.equal(gl(w, '2320', f), -(15865 + 37500));
      assert.equal(gl(w, '2340', f), -5000); assert.equal(gl(w, '2330', f), -278453);
      const lk = await md.post('/hr/attendance', { farm_id: f, work_date: day(7), entries: [{ employee_id: ama, status: 'PRESENT' }] }); assert.equal(lk.body.code, 'PERIOD_LOCKED');
      assert.equal((await acc.post(`/payroll/runs/${run.body.id}/pay`, { pay_date: iso(), account_code: '1020', reference: 'MoMo bulk 7781' })).status, 200);
      assert.equal(gl(w, '2330', f), 0, 'net wages cleared'); assert.equal((await acc.post(`/payroll/runs/${run.body.id}/pay`, { pay_date: iso(), account_code: '1020' })).status, 409, 'no double payment');
      assert.equal((await acc.post('/payroll/remit', { kind: 'PAYE', farm_id: f, remit_date: iso(), amount: 400, account_code: '1010' })).body.code, 'OVERPAYMENT');
      assert.equal((await acc.post('/payroll/remit', { kind: 'PAYE', farm_id: f, remit_date: iso(), amount: 385.19, account_code: '1010', reference: 'GRA receipt 1' })).status, 201);
      assert.equal((await acc.get('/payroll/statutory')).body.owing.find((x: any) => x.farm_id === f).paye, 0);
      assert.equal((await fm1.get('/payroll/runs')).status, 403, 'farm manager cannot see payroll');
    } finally { await w.close(); }
  });

  await t.test('leave: balance, no self-approval, approved leave marks attendance', async () => {
    const w = await world({ demo: true }); try {
      const fm1 = await as(w, 'fm1'); const gm = await as(w, 'groupmgr'); const f1 = q(w, 'SELECT id FROM farms ORDER BY id LIMIT 1').id;
      const e = (await fm1.post('/hr/employees', { farm_id: f1, name: 'Leave Tester', base_rate: 1000, start_date: '2025-01-01', leave_days_per_year: 5 })).body.id;
      const big = await fm1.post('/hr/leave', { employee_id: e, leave_type: 'ANNUAL', from_date: iso(10), to_date: iso(16) }); assert.equal(big.status, 409); assert.equal(big.body.code, 'LEAVE_BALANCE');
      const lv = await fm1.post('/hr/leave', { employee_id: e, leave_type: 'ANNUAL', from_date: iso(10), to_date: iso(12) }); assert.equal(lv.status, 201); assert.equal(lv.body.days, 3);
      assert.equal((await fm1.post('/hr/leave', { employee_id: e, leave_type: 'SICK', from_date: iso(11), to_date: iso(11) })).status, 409, 'overlap refused');
      assert.equal((await fm1.post(`/hr/leave/${lv.body.id}/decide`, { approve: true })).status, 403, 'no self-approval');
      assert.equal((await gm.post(`/hr/leave/${lv.body.id}/decide`, { approve: true })).status, 200);
      assert.equal(qa(w, "SELECT * FROM attendance WHERE employee_id=? AND status='LEAVE'", e).length, 3);
      assert.equal((await fm1.get('/hr/employees')).body.find((x: any) => x.id === e).leave_left, 2);
    } finally { await w.close(); }
  });

  await t.test('equipment: service due, work orders with parts and outside costs, fuel from stock, meter rules, depreciation once per month', async () => {
    const w = await world({ demo: true }); try {
      const md = await as(w, 'md'); const acc = await as(w, 'accountant'); const fm1 = await as(w, 'fm1'); const f1 = q(w, 'SELECT id FROM farms ORDER BY id LIMIT 1').id;
      const wh1 = q(w, "SELECT id FROM locations WHERE farm_id=? AND type='WAREHOUSE'", f1).id; const diesel = q(w, "SELECT id FROM items WHERE sku='FUE-0001'").id;
      const tr = await fm1.post('/equipment/assets', { farm_id: f1, name: 'Test tractor', category: 'TRACTOR', purchase_date: iso(-90), cost: 120000, residual_value: 12000, useful_life_months: 60, meter_unit: 'HOURS', meter_reading: 260 });
      assert.equal(tr.status, 201, JSON.stringify(tr.body)); const aid = tr.body.id;
      const plan = (await fm1.post(`/equipment/assets/${aid}/plans`, { task: 'Engine oil and filter', every_meter: 250, last_done_meter: 0 })).body.id;
      assert.equal((await fm1.get('/equipment/due')).body.find((x: any) => x.id === plan).state, 'DUE');
      const wo = (await fm1.post('/equipment/work-orders', { asset_id: aid, plan_id: plan, type: 'PREVENTIVE', reported_date: iso(), description: '250-hour service' })).body;
      assert.equal((await fm1.post('/equipment/work-orders', { asset_id: aid, plan_id: plan, type: 'PREVENTIVE', reported_date: iso(), description: 'again' })).status, 409, 'one open order per service');
      const fuel = await fm1.post(`/equipment/assets/${aid}/fuel`, { warehouse_id: wh1, item_id: diesel, litres: 40, log_date: iso(), meter_reading: 270, operator: 'Kofi' });
      assert.equal(fuel.status, 201, JSON.stringify(fuel.body)); assert.equal(fuel.body.value, 580);
      assert.equal((await fm1.post(`/equipment/assets/${aid}/fuel`, { warehouse_id: wh1, item_id: diesel, litres: 5, log_date: iso(), meter_reading: 200 })).status, 400, 'meter cannot go backwards');
      assert.equal((await fm1.post(`/equipment/assets/${aid}/fuel`, { warehouse_id: wh1, item_id: q(w, "SELECT id FROM items WHERE sku='FER-0001'").id, litres: 1, log_date: iso() })).status, 400, 'only fuel items');
      const parts = await fm1.post(`/equipment/work-orders/${wo.id}/parts`, { warehouse_id: wh1, item_id: diesel, qty: 10, date: iso() }); assert.equal(parts.status, 201);
      const cash0 = gl(w, '1000', f1);
      assert.equal((await fm1.post(`/equipment/work-orders/${wo.id}/complete`, { completed_date: iso(), work_done: 'Changed oil and filter', meter_at_completion: 275, outside_cost: 300 })).status, 400, 'say how outside cost was paid');
      assert.equal((await fm1.post(`/equipment/work-orders/${wo.id}/complete`, { completed_date: iso(), work_done: 'Changed oil and filter', meter_at_completion: 275, outside_cost: 300, outside_account_code: '1000' })).status, 200);
      assert.equal(gl(w, '1000', f1) - cash0, -30000);
      const d = (await fm1.get(`/equipment/assets/${aid}`)).body; assert.equal(d.plans[0].state, 'OK'); assert.equal(d.plans[0].last_done_meter, 275); assert.equal(d.running_cost, 580 + 145);
      assert.equal(d.work_orders[0].total_cost, 145 + 300);
      const p = lastMonth();
      assert.equal((await fm1.post('/equipment/depreciation', { period: p })).status, 403);
      const dep = await acc.post('/equipment/depreciation', { period: p }); assert.equal(dep.status, 201, JSON.stringify(dep.body));
      assert.equal(q(w, 'SELECT amount FROM depreciation_lines WHERE asset_id=?', aid).amount, 180000);
      assert.equal(gl(w, '1490', f1) <= -180000, true);
      assert.equal((await acc.post('/equipment/depreciation', { period: p })).body.code, 'DUPLICATE_RUN');
      assert.equal((await acc.post('/equipment/depreciation', { period: iso().slice(0, 7) })).status, 400, 'month not ended');
      const upd = await fm1.put(`/equipment/assets/${aid}`, { farm_id: f1, name: 'Test tractor', category: 'TRACTOR', purchase_date: iso(-90), cost: 99000, residual_value: 12000, useful_life_months: 60, meter_unit: 'HOURS', meter_reading: 275 });
      assert.equal(upd.status, 409, 'cost locked after depreciation');
      const bd = (await md.post('/equipment/work-orders', { asset_id: aid, type: 'BREAKDOWN', reported_date: iso(), description: 'Hydraulic leak', priority: 'URGENT' })).body;
      assert.equal(q(w, 'SELECT status FROM assets WHERE id=?', aid).status, 'UNDER_REPAIR');
      await md.post(`/equipment/work-orders/${bd.id}/complete`, { completed_date: iso(), work_done: 'Replaced hose' });
      assert.equal(q(w, 'SELECT status FROM assets WHERE id=?', aid).status, 'IN_SERVICE');
    } finally { await w.close(); }
  });

  await t.test('quality: inspections score and raise NCRs, notes required on failures, verified closure by someone else', async () => {
    const w = await world({ demo: true }); try {
      const fm1 = await as(w, 'fm1'); const gm = await as(w, 'groupmgr'); const f1 = q(w, 'SELECT id FROM farms ORDER BY id LIMIT 1').id;
      const c = (await fm1.get('/quality/checklists')).body.find((x: any) => x.area === 'STORE');
      const answers = c.items.map((qq: string, i: number) => ({ q: qq, ok: i !== 2, note: i === 2 ? 'Rat droppings behind feed pallets' : null }));
      assert.equal((await fm1.post('/quality/inspections', { farm_id: f1, checklist_id: c.id, insp_date: iso(), answers: answers.map((a: any) => ({ ...a, note: null })) })).status, 400);
      assert.equal((await fm1.post('/quality/inspections', { farm_id: f1, checklist_id: c.id, insp_date: iso(), answers: answers.slice(1) })).status, 400, 'every question answered');
      const ins = await fm1.post('/quality/inspections', { farm_id: f1, checklist_id: c.id, subject: 'Main store', insp_date: iso(), answers });
      assert.equal(ins.status, 201, JSON.stringify(ins.body)); assert.equal(ins.body.result, 'FAIL'); assert.equal(ins.body.ncrs.length, 1); assert.equal(ins.body.score, Math.round((c.items.length - 1) / c.items.length * 1000) / 10);
      const n = (await fm1.get('/quality/ncrs?open=1')).body.find((x: any) => x.ncr_no === ins.body.ncrs[0]);
      assert.equal((await gm.post(`/quality/ncrs/${n.id}/close`, { effective: true, verification_note: 'Checked' })).status, 409, 'action first');
      assert.equal((await gm.post(`/quality/ncrs/${n.id}/action`, { root_cause: 'Gap under door', corrective_action: 'Fitted door sweep, set bait stations', action_date: iso() })).status, 200);
      assert.equal((await gm.post(`/quality/ncrs/${n.id}/close`, { effective: true, verification_note: 'Checked' })).status, 403, 'the person who acted cannot verify');
      assert.equal((await fm1.post(`/quality/ncrs/${n.id}/close`, { effective: true, verification_note: 'Checked' })).status, 403, 'farm manager lacks quality.close');
      const md = await as(w, 'md'); assert.equal((await md.post(`/quality/ncrs/${n.id}/close`, { effective: true, verification_note: 'No droppings on re-check after 5 days' })).status, 200);
      assert.equal(q(w, 'SELECT status FROM qa_ncrs WHERE id=?', n.id).status, 'CLOSED');
      const fm2 = await as(w, 'fm2'); assert.equal((await fm2.get('/quality/ncrs')).body.some((x: any) => x.id === n.id), false, 'other farm cannot see it');
    } finally { await w.close(); }
  });
});
