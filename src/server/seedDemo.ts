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
  })();
}
