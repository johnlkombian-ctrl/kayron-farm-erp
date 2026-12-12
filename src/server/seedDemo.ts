import { DB } from './db';
import { config } from './config';
import { hashPassword } from './security';
import { ensureDefaultFarm } from './bootstrap';
import { SYSTEM_ROLES } from './permissions';
import { postNew, reverseJournal } from './services/accounting';
import * as inv from './services/inventory';
import { nextSeq, toMinor } from './money';

export const DEMO_PASSWORD = 'Demo@Kayron2026';
const iso = (offset: number) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);

export function seedDemo(db: DB) {
  if (config.mode === 'production') throw new Error('Demonstration data cannot be loaded in production mode.');
  if ((db.prepare('SELECT COUNT(*) c FROM items').get() as any).c > 0) throw new Error('Demonstration data can only be loaded into a database with no inventory items.');
  ensureDefaultFarm(db);
  db.transaction(() => {
    const f1 = (db.prepare("SELECT id FROM farms ORDER BY id LIMIT 1").get() as any).id;
    db.prepare("UPDATE farms SET name='Saboba Main Farm', location='Saboba, Northern Region, Ghana' WHERE id=?").run(f1);
    const f2 = Number(db.prepare("INSERT INTO farms(code,name,enterprise_types,location) VALUES('KF-002','Tamale Satellite Farm','POULTRY,LIVESTOCK','Tamale, Northern Region, Ghana')").run().lastInsertRowid);
    const wh1 = (db.prepare("SELECT id FROM locations WHERE farm_id=? AND code='MAIN-STORE'").get(f1) as any).id;
    const wh2 = Number(db.prepare("INSERT INTO locations(farm_id,type,code,name) VALUES(?,'WAREHOUSE','MAIN-STORE','Tamale Store')").run(f2).lastInsertRowid);
    db.prepare("INSERT INTO locations(farm_id,type,code,name) VALUES(?,'POULTRY_HOUSE','HOUSE-1','Layer House 1')").run(f2);
    db.prepare("INSERT INTO locations(farm_id,type,code,name) VALUES(?,'LAND_PLOT','PLOT-A','Maize Plot A')").run(f1);
    const uid = (name: string) => (db.prepare('SELECT id FROM roles WHERE name=?').get(name) as any).id;
    const demoUsers: [string, string, string, number[], boolean][] = [
      ['md', 'Managing Director (demo)', 'Managing Director', [], true], ['groupmgr', 'Group Farm Manager (demo)', 'Group Farm Manager', [], true],
      ['fm1', 'Farm Manager - Saboba (demo)', 'Farm Manager', [f1], false], ['fm2', 'Farm Manager - Tamale (demo)', 'Farm Manager', [f2], false],
      ['accountant', 'Accountant (demo)', 'Accountant', [], true], ['store1', 'Storekeeper - Saboba (demo)', 'Storekeeper', [f1], false],
      ['auditor', 'Auditor (demo)', 'Auditor', [], true], ['sysadmin', 'System Administrator (demo)', 'System Administrator', [], false],
    ];
    const ids: Record<string, number> = {};
    for (const [u, n, role, farms, all] of demoUsers) {
      if (!SYSTEM_ROLES.some(r => r.name === role)) continue;
      const id = Number(db.prepare('INSERT INTO users(name,username,password_hash,role_id,all_farms,must_change_password) VALUES(?,?,?,?,?,0)').run(n, u, hashPassword(DEMO_PASSWORD), uid(role), all ? 1 : 0).lastInsertRowid);
      ids[u] = id; for (const f of farms) db.prepare('INSERT INTO user_farms(user_id,farm_id) VALUES(?,?)').run(id, f);
    }
    const a = { id: ids.store1, username: 'store1' }; const acct = ids.accountant;
    const mk = (sku: string, name: string, category: string, unit: string, o: any = {}) => Number(db.prepare('INSERT INTO items(sku,name,category,unit,reorder_level,track_batch,track_expiry,is_medicine) VALUES(?,?,?,?,?,?,?,?)')
      .run(sku, name, category, unit, o.reorder ?? 0, +!!o.batch, +!!o.expiry, +!!o.med).lastInsertRowid);
    const maize = mk('SEED-0001', 'Maize seed (certified)', 'SEED', 'kg', { reorder: 50, batch: true, expiry: true });
    const npk = mk('FER-0001', 'NPK 15-15-15 fertiliser', 'FERTILIZER', 'bag', { reorder: 20 });
    const layer = mk('FEE-0001', 'Layer mash feed', 'POULTRY_FEED', 'bag', { reorder: 40 });
    const vacc = mk('VAC-0001', 'Newcastle disease vaccine', 'VACCINE', 'vial', { reorder: 10, batch: true, expiry: true, med: true });
    const diesel = mk('FUE-0001', 'Diesel', 'FUEL', 'litre', { reorder: 100 });
    // Owner capital introduced into the bank
    postNew(db, { date: iso(-25), description: 'Owner capital introduced', source_type: 'MANUAL', user_id: acct, lines: [{ account_code: '1010', debit: toMinor(150000), farm_id: f1 }, { account_code: '3000', credit: toMinor(150000), farm_id: f1 }] });
    const R = (o: any) => inv.receiveStock(db, a, { movement_date: iso(-20), warehouse_id: wh1, ...o });
    R({ item_id: maize, qty: 200, unit_cost: 12, batch_no: 'MZ-2026-01', expiry_date: iso(300), supplier_name: 'Demo Agro Supplies', reference: 'GRN-DEMO-1' });
    R({ item_id: npk, qty: 100, unit_cost: 260, reference: 'GRN-DEMO-2' });
    R({ item_id: layer, qty: 80, unit_cost: 215, reference: 'GRN-DEMO-3', credit_account_code: '1010' });
    R({ item_id: layer, qty: 60, unit_cost: 230, movement_date: iso(-10), reference: 'GRN-DEMO-4' });
    R({ item_id: vacc, qty: 30, unit_cost: 45, batch_no: 'ND-0925', expiry_date: iso(20), reference: 'GRN-DEMO-5' });
    R({ item_id: diesel, qty: 400, unit_cost: 14.5, reference: 'GRN-DEMO-6', credit_account_code: '1000' });
    inv.issueStock(db, a, { warehouse_id: wh1, item_id: maize, qty: 60, movement_date: iso(-8), related_activity: 'Maize Plot A planting', cost_centre_id: 1, reference: 'ISS-DEMO-1' });
    inv.issueStock(db, a, { warehouse_id: wh1, item_id: npk, qty: 25, movement_date: iso(-6), related_activity: 'Maize Plot A fertiliser', cost_centre_id: 1, reference: 'ISS-DEMO-2' });
    inv.issueStock(db, a, { warehouse_id: wh1, item_id: layer, qty: 30, movement_date: iso(-3), related_activity: 'Layer feed', cost_centre_id: 2, reference: 'ISS-DEMO-3' });
    // Inter-farm transfer (internal, not a sale)
    const t = inv.createTransfer(db, a, { from_warehouse_id: wh1, to_warehouse_id: wh2, reason: 'Layer feed for Tamale house', lines: [{ item_id: layer, qty: 40 }] });
    inv.decideTransfer(db, { id: ids.fm1, username: 'fm1' }, t.id, true); inv.dispatchTransfer(db, a, t.id); inv.receiveTransfer(db, { id: ids.store1, username: 'store1' }, t.id);
    // Income and expenses via vouchers
    postNew(db, { date: iso(-5), description: 'Receipt voucher: maize sales (demo)', source_type: 'VOUCHER', farm_id: f1, user_id: acct, lines: [{ account_code: '1020', debit: toMinor(18500), farm_id: f1 }, { account_code: '4000', credit: toMinor(18500), farm_id: f1, cost_centre_id: 1 }] });
    postNew(db, { date: iso(-4), description: 'Receipt voucher: egg sales (demo)', source_type: 'VOUCHER', farm_id: f2, user_id: acct, lines: [{ account_code: '1000', debit: toMinor(6200), farm_id: f2 }, { account_code: '4100', credit: toMinor(6200), farm_id: f2, cost_centre_id: 2 }] });
    postNew(db, { date: iso(-2), description: 'Payment voucher: farm labour (demo)', source_type: 'VOUCHER', farm_id: f1, user_id: acct, lines: [{ account_code: '5300', debit: toMinor(4200), farm_id: f1, cost_centre_id: 1 }, { account_code: '1010', credit: toMinor(4200), farm_id: f1 }] });
    const bad = postNew(db, { date: iso(-1), description: 'Payment voucher: wrongly coded fuel (demo, will be reversed)', source_type: 'VOUCHER', farm_id: f1, user_id: acct, lines: [{ account_code: '5400', debit: toMinor(900), farm_id: f1 }, { account_code: '1000', credit: toMinor(900), farm_id: f1 }] });
    reverseJournal(db, bad, acct, 'Demonstration of reversal: entered in error');
    // a pending adjustment awaiting approval (above threshold)
    inv.createAdjustment(db, a, { warehouse_id: wh1, reason_type: 'COUNT_VARIANCE', notes: 'Demo stocktake variance', lines: [{ item_id: npk, qty_delta: -5 }] }, true);
    // ---- production demo (crops, poultry, livestock, animal health) ----
    mk('CRP-0001', 'Maize grain', 'HARVESTED_CROP', 'kg'); mk('EGG-0001', 'Eggs (crate of 30)', 'EGGS', 'crate');
    const crop = Number(db.prepare("INSERT INTO crops(name,variety,category,harvest_unit,days_to_maturity) VALUES('Maize','Obatanpa','GRAIN','kg',110)").run().lastInsertRowid);
    db.prepare("INSERT INTO crops(name,variety,category,harvest_unit,days_to_maturity) VALUES('Soybean','Jenguma','LEGUME','kg',100)").run();
    const field = Number(db.prepare("INSERT INTO fields(farm_id,code,name,area_hectares,soil_type,irrigation) VALUES(?,'F-01','Plot A (riverside)',6,'Sandy loam','Rain-fed')").run(f1).lastInsertRowid);
    db.prepare("INSERT INTO fields(farm_id,code,name,area_hectares,soil_type,irrigation) VALUES(?,'F-02','Plot B (upland)',4,'Clay loam','Rain-fed')").run(f1);
    const cno = nextSeq(db, 'crop_cycle', 'CC');
    const cyc = Number(db.prepare("INSERT INTO crop_cycles(cycle_no,farm_id,field_id,crop_id,season,area_hectares,planting_date,expected_harvest_date,target_yield_per_ha,status,created_by) VALUES(?,?,?,?,'Major season',5,?,?,3000,'ACTIVE',?)")
      .run(cno, f1, field, crop, iso(-40), iso(70), ids.fm1).lastInsertRowid);
    const act = db.prepare('INSERT INTO crop_activities(cycle_id,activity_date,type,description,labour_hours,other_cost,user_id) VALUES(?,?,?,?,?,?,?)');
    act.run(cyc, iso(-42), 'LAND_PREPARATION', 'Tractor ploughing and harrowing', 10, toMinor(1500), ids.fm1); act.run(cyc, iso(-40), 'PLANTING', 'Planted at 75 x 40 cm', 24, 0, ids.fm1);
    act.run(cyc, iso(-20), 'WEEDING', 'First hand weeding', 32, toMinor(600), ids.fm1);
    inv.issueStock(db, a, { warehouse_id: wh1, item_id: npk, qty: 10, movement_date: iso(-25), related_activity: 'CROP:' + cno, reference: 'CROP:' + cno, cost_centre_id: 1 });
    const house = (db.prepare("SELECT id FROM locations WHERE farm_id=? AND type='POULTRY_HOUSE'").get(f2) as any).id;
    const fno = nextSeq(db, 'flock', 'FL');
    const flock = Number(db.prepare("INSERT INTO flocks(flock_no,farm_id,house_id,purpose,breed,placed_date,age_at_placement_days,opening_count,chick_cost,created_by) VALUES(?,?,?,'LAYER','Lohmann Brown',?,1,800,?,?)")
      .run(fno, f2, house, iso(-150), toMinor(8000), ids.fm2).lastInsertRowid);
    const dl = db.prepare('INSERT INTO flock_daily(flock_id,record_date,mortality,feed_kg,water_l,eggs_total,eggs_damaged,user_id) VALUES(?,?,?,?,?,?,?,?)');
    for (let i = 14; i >= 1; i--) dl.run(flock, iso(-i), i % 5 === 0 ? 1 : 0, 92, 190, 640 + ((i * 7) % 30), 6 + (i % 4), ids.fm2);
    const pen = Number(db.prepare("INSERT INTO locations(farm_id,type,code,name) VALUES(?,'LIVESTOCK_SECTION','PEN-1','Goat pen')").run(f1).lastInsertRowid);
    const an = db.prepare("INSERT INTO animals(tag_no,name,farm_id,location_id,species,breed,sex,birth_date,source,dam_id,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
    const doe = Number(an.run('GT-001', 'Ama', f1, pen, 'GOAT', 'West African Dwarf', 'F', iso(-900), 'PURCHASED', null, ids.fm1).lastInsertRowid);
    const buck = Number(an.run('GT-002', null, f1, pen, 'GOAT', 'Sahelian', 'M', iso(-1000), 'PURCHASED', null, ids.fm1).lastInsertRowid);
    an.run('GT-003', null, f1, pen, 'GOAT', 'West African Dwarf', 'F', iso(-200), 'BORN', doe, ids.fm1); an.run('CT-001', 'Bawku', f1, null, 'CATTLE', 'White Fulani', 'F', iso(-1500), 'PURCHASED', null, ids.fm1);
    const wt = db.prepare('INSERT INTO animal_weights(animal_id,weigh_date,weight_kg,user_id) VALUES(?,?,?,?)'); wt.run(doe, iso(-60), 24.5, ids.fm1); wt.run(doe, iso(-2), 27.1, ids.fm1); wt.run(buck, iso(-2), 41, ids.fm1);
    db.prepare("INSERT INTO breeding_events(female_id,male_id,event_type,event_date,expected_due_date,user_id) VALUES(?,?,'MATING',?,?,?)").run(doe, buck, iso(-30), iso(120), ids.fm1);
    db.prepare("INSERT INTO health_cases(case_no,farm_id,subject_type,flock_id,opened_date,symptoms,diagnosis,affected_count,status,user_id) VALUES(?,?,'FLOCK',?,?,'Reduced feed intake, a few birds with diarrhoea','Suspected coccidiosis',12,'OPEN',?)")
      .run(nextSeq(db, 'health_case', 'HC'), f2, flock, iso(-1), ids.fm2);
    db.prepare("INSERT INTO vaccination_plans(farm_id,subject_type,flock_id,vaccine,due_date) VALUES(?,'FLOCK',?,'Newcastle disease (booster)',?)").run(f2, flock, iso(6));
    db.prepare("INSERT INTO vaccination_plans(farm_id,subject_type,animal_id,vaccine,due_date) VALUES(?,'ANIMAL',?,'PPR',?)").run(f1, buck, iso(10));
    // ---- Procurement and sales (Releases 7-8) ----
    const sup = db.prepare('INSERT INTO suppliers(code,name,contact_person,phone,momo_number,payment_terms_days) VALUES(?,?,?,?,?,?)');
    const savannah = Number(sup.run(nextSeq(db, 'supplier', 'SUP', 4), 'Savannah Agro Supplies', 'Issah Mahama', '0372 000 111', '024 000 1111', 30).lastInsertRowid);
    const feedMill = Number(sup.run(nextSeq(db, 'supplier', 'SUP', 4), 'Tamale Feed Mills', 'Adwoa Mensah', '0372 000 222', null, 14).lastInsertRowid);
    const cus = db.prepare('INSERT INTO customers(code,name,contact_person,phone,momo_number,credit_limit,payment_terms_days) VALUES(?,?,?,?,?,?,?)');
    const aminu = Number(cus.run(nextSeq(db, 'customer', 'CUS', 4), 'Aminu Grains Ltd', 'Alhaji Aminu', '024 111 2222', '024 111 2222', toMinor(20000), 30).lastInsertRowid);
    cus.run(nextSeq(db, 'customer', 'CUS', 4), 'Tamale Market egg sellers', 'Mma Fati', '020 333 4444', '020 333 4444', toMinor(3000), 7);
    cus.run(nextSeq(db, 'customer', 'CUS', 4), 'Walk-in customer', null, null, null, 0, 0);
    const price = db.prepare('INSERT INTO sale_prices(item_id,unit_price,updated_by) VALUES((SELECT id FROM items WHERE sku=?),?,?)');
    price.run('EGG-0001', toMinor(65), ids.md); price.run('CRP-0001', toMinor(4.5), ids.md);
    const rq = Number(db.prepare("INSERT INTO requisitions(req_no,farm_id,req_date,needed_by,reason,requested_by) VALUES(?,?,?,?,'Top dressing for Plot A maize',?)").run(nextSeq(db, 'requisition', 'PR'), f1, iso(-2), iso(7), ids.fm1).lastInsertRowid);
    db.prepare('INSERT INTO requisition_lines(requisition_id,item_id,qty,est_unit_cost) VALUES(?,?,30,?)').run(rq, npk, toMinor(255));
    const po = db.prepare("INSERT INTO purchase_orders(po_no,farm_id,supplier_id,warehouse_id,order_date,expected_date,status,total,created_by,approved_by,approved_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
    const po1 = Number(po.run(nextSeq(db, 'purchase_order', 'PO'), f1, savannah, wh1, iso(-3), iso(2), 'APPROVED', toMinor(20 * 250), ids.fm1, ids.fm1, iso(-3)).lastInsertRowid);
    db.prepare('INSERT INTO po_lines(po_id,item_id,qty,unit_cost) VALUES(?,?,20,?)').run(po1, npk, toMinor(250));
    const po2 = Number(po.run(nextSeq(db, 'purchase_order', 'PO'), f2, feedMill, wh2, iso(-1), iso(5), 'PENDING_APPROVAL', toMinor(100 * 210), ids.fm2, null, null).lastInsertRowid);
    db.prepare('INSERT INTO po_lines(po_id,item_id,qty,unit_cost) VALUES(?,?,100,?)').run(po2, layer, toMinor(210));
    // A grain sale on credit, part paid by mobile money, and an unpaid service bill from the feed mill
    const invNo = nextSeq(db, 'sales_invoice', 'INV');
    const ij = postNew(db, { date: iso(-12), description: `Invoice ${invNo} to Aminu Grains Ltd`, source_type: 'SALES_INVOICE', farm_id: f1, reference: invNo, user_id: ids.fm1,
      lines: [{ account_code: '1100', debit: toMinor(9000), farm_id: f1 }, { account_code: '4000', credit: toMinor(9000), farm_id: f1 }] });
    const inv1 = Number(db.prepare('INSERT INTO sales_invoices(inv_no,customer_id,farm_id,invoice_date,due_date,total,journal_id,created_by) VALUES(?,?,?,?,?,?,?,?)').run(invNo, aminu, f1, iso(-12), iso(18), toMinor(9000), ij, ids.fm1).lastInsertRowid);
    db.prepare("INSERT INTO sales_invoice_lines(invoice_id,description,qty,unit_price,amount,income_account_code) VALUES(?,'Maize grain, last season (kg)',2000,?,?,'4000')").run(inv1, toMinor(4.5), toMinor(9000));
    const rcNo = nextSeq(db, 'customer_receipt', 'RCT');
    const rj = postNew(db, { date: iso(-6), description: 'Payment from Aminu Grains Ltd (MoMo 55120)', source_type: 'CUSTOMER_RECEIPT', farm_id: f1, reference: rcNo, user_id: acct,
      lines: [{ account_code: '1020', debit: toMinor(5000), farm_id: f1 }, { account_code: '1100', credit: toMinor(5000), farm_id: f1 }] });
    const rc1 = Number(db.prepare("INSERT INTO customer_receipts(rcpt_no,customer_id,farm_id,receipt_date,amount,method,account_code,reference,journal_id,created_by) VALUES(?,?,?,?,?,'MOBILE_MONEY','1020','MoMo 55120',?,?)").run(rcNo, aminu, f1, iso(-6), toMinor(5000), rj, acct).lastInsertRowid);
    db.prepare('INSERT INTO receipt_allocations(receipt_id,invoice_id,amount) VALUES(?,?,?)').run(rc1, inv1, toMinor(5000));
    const billNo = nextSeq(db, 'supplier_bill', 'BILL');
    const bj = postNew(db, { date: iso(-40), description: 'Supplier bill TFM-3301 from Tamale Feed Mills', source_type: 'SUPPLIER_BILL', farm_id: f2, reference: billNo, user_id: acct,
      lines: [{ account_code: '5000', debit: toMinor(1200), farm_id: f2 }, { account_code: '2000', credit: toMinor(1200), farm_id: f2 }] });
    const b1 = Number(db.prepare("INSERT INTO supplier_invoices(bill_no,supplier_id,supplier_invoice_no,farm_id,invoice_date,due_date,total,journal_id,created_by) VALUES(?,?,'TFM-3301',?,?,?,?,?,?)").run(billNo, feedMill, f2, iso(-40), iso(-26), toMinor(1200), bj, acct).lastInsertRowid);
    db.prepare("INSERT INTO supplier_invoice_lines(invoice_id,description,qty,amount,expense_account_code) VALUES(?,'Feed milling and mixing service',1,?,'5000')").run(b1, toMinor(1200));
    // ---- People, equipment and quality (Releases 10-12). Payroll rates are deliberately left blank. ----
    const emp = db.prepare("INSERT INTO employees(emp_no,farm_id,name,phone,momo_number,job_title,department,employment_type,pay_basis,base_rate,ssnit_member,paye_applies,pay_method,cost_centre_id,start_date) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'MOBILE_MONEY',?,?)");
    const E = (farm: number, name: string, job: string, dept: string, type: string, basis: string, rate: number, cc: number, start: string) =>
      Number(emp.run(nextSeq(db, 'employee', 'EMP', 4), farm, name, '024 555 ' + String(1000 + Math.floor(rate)).slice(-4), '024 555 ' + String(1000 + Math.floor(rate)).slice(-4), job, dept, type, basis, toMinor(rate), type === 'CASUAL' ? 0 : 1, type === 'CASUAL' ? 0 : 1, cc, start).lastInsertRowid);
    const kwame = E(f1, 'Kwame Asante', 'Farm supervisor', 'Crops', 'PERMANENT', 'MONTHLY', 3200, 1, '2023-02-01');
    const yaw = E(f1, 'Yaw Boateng', 'Tractor operator', 'Crops', 'PERMANENT', 'MONTHLY', 2400, 1, '2024-05-15');
    const casual = E(f1, 'Abdul Rahman', 'Field hand', 'Crops', 'CASUAL', 'DAILY', 60, 1, '2026-03-01');
    const efua = E(f2, 'Efua Owusu', 'Poultry attendant', 'Poultry', 'PERMANENT', 'MONTHLY', 2100, 2, '2024-09-01');
    E(f2, 'Issah Alhassan', 'Night watchman', 'Admin', 'CONTRACT', 'MONTHLY', 1500, 2, '2025-01-10');
    db.prepare("INSERT INTO employee_pay_items(employee_id,kind,name,amount,taxable) VALUES(?,'ALLOWANCE','Transport',?,1),(?,'ALLOWANCE','Transport',?,1)").run(kwame, toMinor(250), yaw, toMinor(150));
    const att = db.prepare('INSERT OR IGNORE INTO attendance(employee_id,work_date,status,overtime_hours,user_id) VALUES(?,?,?,?,?)');
    for (let i = 6; i >= 1; i--) { const d = iso(-i); if (d.slice(0, 7) !== iso(0).slice(0, 7)) continue;
      att.run(kwame, d, 'PRESENT', 0, ids.fm1); att.run(yaw, d, i === 3 ? 'ABSENT' : 'PRESENT', i === 2 ? 2 : 0, ids.fm1); att.run(casual, d, i % 3 === 0 ? 'HALF_DAY' : 'PRESENT', 0, ids.fm1); att.run(efua, d, 'PRESENT', 0, ids.fm2); }
    db.prepare("INSERT INTO leave_requests(employee_id,leave_type,from_date,to_date,days,reason,requested_by) VALUES(?,'ANNUAL',?,?,3,'Family funeral in Yendi',?)").run(efua, iso(8), iso(10), ids.fm2);
    const as1 = db.prepare("INSERT INTO assets(asset_no,farm_id,name,category,make,model,serial_no,registration_no,purchase_date,cost,residual_value,useful_life_months,asset_account_code,meter_unit,meter_reading,condition,status,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    const tractor = Number(as1.run(nextSeq(db, 'asset', 'EQ', 4), f1, 'Massey Ferguson tractor', 'TRACTOR', 'Massey Ferguson', '375', 'MF375-88121', 'GN 4471-21', '2024-03-10', toMinor(185000), toMinor(25000), 96, '1400', 'HOURS', 1840, 'GOOD', 'IN_SERVICE', ids.fm1).lastInsertRowid);
    const pickup = Number(as1.run(nextSeq(db, 'asset', 'EQ', 4), f2, 'Toyota Hilux pickup', 'VEHICLE', 'Toyota', 'Hilux', 'AHTFR22G', 'NR 2290-24', '2024-08-01', toMinor(320000), toMinor(80000), 72, '1400', 'KM', 61250, 'FAIR', 'IN_SERVICE', ids.fm2).lastInsertRowid);
    const pump = Number(as1.run(nextSeq(db, 'asset', 'EQ', 4), f1, 'Borehole pump (solar)', 'PUMP', 'Lorentz', 'PS2-1800', 'LZ-55102', null, '2025-01-20', toMinor(42000), 0, 120, '1400', 'NONE', 0, 'GOOD', 'IN_SERVICE', ids.fm1).lastInsertRowid);
    const mp = db.prepare('INSERT INTO maintenance_plans(asset_id,task,every_days,every_meter,last_done_date,last_done_meter) VALUES(?,?,?,?,?,?)');
    mp.run(tractor, 'Engine oil and filter change', null, 250, iso(-60), 1580); mp.run(tractor, 'Grease all nipples', 30, null, iso(-20), null);
    mp.run(pickup, 'Full service', 180, 10000, iso(-150), 52000); mp.run(pump, 'Clean solar panels and check wiring', 90, null, iso(-95), null);
    db.prepare("INSERT INTO work_orders(wo_no,asset_id,type,reported_date,description,priority,assigned_to,status,created_by) VALUES(?,?,'BREAKDOWN',?,'Front left tyre slow puncture; vehicle parked','HIGH','Alhassan Motors, Tamale','OPEN',?)").run(nextSeq(db, 'work_order', 'WO'), pickup, iso(-1), ids.fm2);
    db.prepare("UPDATE assets SET status='UNDER_REPAIR' WHERE id=?").run(pickup);
    const fo = inv.issueStock(db, a, { warehouse_id: wh1, item_id: diesel, qty: 60, movement_date: iso(-4), related_activity: 'ASSET:' + (db.prepare('SELECT asset_no FROM assets WHERE id=?').get(tractor) as any).asset_no, reference: 'Tractor fuel', cost_account_code: '5400' });
    db.prepare("INSERT INTO fuel_logs(asset_id,log_date,litres,meter_reading,value,operator,user_id) VALUES(?,?,60,1840,?,'Yaw Boateng',?)").run(tractor, iso(-4), toMinor(fo.value), ids.store1);
    const bio = db.prepare("SELECT id, items FROM qa_checklists WHERE area='BIOSECURITY'").get() as any; const qs: string[] = JSON.parse(bio.items);
    const ans = qs.map((q, i) => ({ q, ok: i !== 0, note: i === 0 ? 'Footbath dry, disinfectant not changed since Monday' : null }));
    const insp = Number(db.prepare("INSERT INTO qa_inspections(insp_no,farm_id,checklist_id,area,subject,insp_date,answers,score,result,inspector_id) VALUES(?,?,?,'BIOSECURITY','Layer house 1',?,?,?,'FAIL',?)")
      .run(nextSeq(db, 'qa_inspection', 'INS'), f2, bio.id, iso(-2), JSON.stringify(ans), Math.round((qs.length - 1) / qs.length * 1000) / 10, ids.fm2).lastInsertRowid);
    db.prepare("INSERT INTO qa_ncrs(ncr_no,farm_id,inspection_id,raised_date,area,description,severity,owner,due_date,raised_by) VALUES(?,?,?,?,'BIOSECURITY',?,'MAJOR','Efua Owusu',?,?)")
      .run(nextSeq(db, 'qa_ncr', 'NCR'), f2, insp, iso(-2), qs[0] + ' — Footbath dry, disinfectant not changed since Monday', iso(1), ids.fm2);
    // ---- Weather, water, soil and budgets (Releases 9, 13). Forecasts stay off until an administrator switches them on. ----
    db.prepare('UPDATE farms SET latitude=9.4034, longitude=-0.8424 WHERE id=?').run(f2);
    const rain = [0, 0, 6.5, 14, 0, 0, 2, 0, 0, 22.5, 3, 0];
    const wr = db.prepare("INSERT INTO weather_readings(farm_id,reading_date,rain_mm,temp_min,temp_max,source,user_id) VALUES(?,?,?,?,?,'MANUAL',?)");
    rain.forEach((mm, i) => wr.run(f2, iso(-(i + 1)), mm, 22 + (i % 3), 33 + (i % 4), ids.fm2));
    const bh = Number(db.prepare("INSERT INTO water_sources(farm_id,name,type,capacity_m3,has_meter) VALUES(?,'Borehole 1 (poultry houses)','BOREHOLE',10,1)").run(f2).lastInsertRowid);
    const wrd = db.prepare('INSERT INTO water_readings(source_id,reading_date,meter_m3,level_pct,user_id) VALUES(?,?,?,?,?)');
    for (let i = 7; i >= 1; i--) wrd.run(bh, iso(-i), 1240 + (7 - i) * 2.6, 70 + (i % 3) * 5, ids.fm2);
    db.prepare("INSERT INTO soil_tests(field_id,sample_date,ph,organic_matter_pct,nitrogen_pct,phosphorus_ppm,potassium_ppm,lab,notes,user_id) VALUES((SELECT id FROM fields WHERE farm_id=? AND code='F-02'),?,5.4,1.1,0.08,6.5,92,'CSIR-SARI, Nyankpala','Acidic; consider liming before the next season',?)").run(f1, iso(-120), ids.fm1);
    const bud = db.prepare('INSERT INTO budgets(year,account_id,farm_id,month,amount,updated_by,updated_at) VALUES(?,(SELECT id FROM accounts WHERE code=?),NULL,?,?,?,CURRENT_TIMESTAMP)');
    const yr = Number(iso(0).slice(0, 4));
    for (let mth = 1; mth <= 12; mth++) { bud.run(yr, '4000', mth, toMinor(mth >= 10 ? 15000 : 2000), acct); bud.run(yr, '4100', mth, toMinor(6000), acct); bud.run(yr, '5300', mth, toMinor(9500), acct); bud.run(yr, '5100', mth, toMinor(4500), acct); bud.run(yr, '5400', mth, toMinor(1200), acct); }
  })();
}
