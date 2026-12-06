import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import { Client, q, qa, world } from './helpers';
import { importV2 } from '../src/server/importV2';

const v2hash = (pw: string) => { const salt = crypto.randomBytes(16).toString('hex'); return `${salt}:${crypto.scryptSync(pw, salt, 64).toString('hex')}`; }; // identical to v2.0 server.js

test('v2.0 -> v3.0 data migration', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kayron-v2fx-')); const v2file = path.join(dir, 'kayron_farms.sqlite');
  const v2 = new Database(v2file); v2.pragma('journal_mode = WAL'); v2.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'v2-schema.sql'), 'utf8'));
  v2.prepare("INSERT INTO users(name,username,password_hash,role,must_change_password) VALUES('Old Admin','admin',?,'Administrator',0)").run(v2hash('OldAdminPass-2026'));
  v2.prepare("INSERT INTO users(name,username,password_hash,role,must_change_password) VALUES('Fin','fin',?,'Finance Officer',0)").run(v2hash('FinPass-2026-x'));
  v2.prepare("INSERT INTO users(name,username,password_hash,role,active) VALUES('Gone','gone',?,'Farm Staff',0)").run(v2hash('x'));
  v2.prepare("INSERT INTO farms(name,division,location,area,area_unit) VALUES('Crop Production Unit','Crop','Saboba',100,'acres')").run();
  v2.prepare("INSERT INTO farms(name,division,location,area,area_unit) VALUES('Poultry Unit','Poultry','Saboba',2,'hectares')").run();
  v2.prepare("INSERT INTO plots(farm_id,name,area) VALUES(1,'North field',12)").run();
  const item = v2.prepare("INSERT INTO inventory_items(sku,name,category,unit,quantity,reorder_level,unit_cost,expiry_date) VALUES(?,?,?,?,?,?,?,?)");
  item.run('S-1', 'Maize seed', 'Seed', 'kg', 120, 20, 10.5, null); item.run(null, 'Layer poultry feed', 'Feed', 'bag', 40, 10, 215, null);
  item.run('V-1', 'ND vaccine', 'Veterinary', 'vial', 15, 5, 40, '2099-01-01'); item.run('X-1', 'Negative stock thing', 'Other', 'pcs', -7, 0, 5, null); item.run('Z-1', 'Zero stock', 'Tools', 'pcs', 0, 0, 0, null);
  v2.prepare("INSERT INTO crop_cycles(farm_id,crop,status) VALUES(1,'Maize','Planted')").run(); v2.prepare("INSERT INTO sales(sale_number,sale_date,description,total) VALUES('S1','2026-01-01','Eggs',100)").run();
  v2.prepare("INSERT INTO sales(sale_number,sale_date,description,total) VALUES('S2','2026-01-02','Maize',200)").run(); v2.prepare("INSERT INTO expenses(expense_date,category,amount) VALUES('2026-01-03','Feed',50)").run();
  v2.prepare("INSERT INTO audit_logs(action,entity) VALUES('CREATE','sales')").run(); v2.close();
  const sha = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); const before = sha(v2file);
  const w = await world({ noFarm: true }); t.after(async () => { await w.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  let report: any;
  await t.test('import succeeds and verification passes', () => {
    report = importV2(w.db, v2file, { date: '2026-12-01' });
    assert.equal(report.ok, true, JSON.stringify(report)); assert.equal(report.counts.users.v3, 3); assert.equal(report.counts.farms.v3, 2); assert.equal(report.counts.inventory_items.v3, 5); assert.equal(report.counts.legacy_v2_sales.v3, 2);
    assert.equal(report.counts.legacy_v2_expenses.v3, 1); assert.equal(report.counts.legacy_v2_audit_logs.v3, 1); assert.equal(report.counts.legacy_v2_crop_cycles.v3, 1);
  });
  await t.test('original v2.0 database file is untouched (byte-identical)', () => { assert.equal(sha(v2file), before); });
  await t.test('existing users keep their passwords and map to least-privilege roles', async () => {
    const c = new Client(w.base); assert.equal((await c.login('admin', 'OldAdminPass-2026')).status, 200);
    assert.equal(q(w, "SELECT r.name n FROM users u JOIN roles r ON r.id=u.role_id WHERE username='admin'").n, 'Managing Director'); assert.equal(q(w, "SELECT r.name n FROM users u JOIN roles r ON r.id=u.role_id WHERE username='fin'").n, 'Accountant');
    assert.equal(q(w, "SELECT active FROM users WHERE username='gone'").active, 0); assert.equal((await new Client(w.base).login('gone', 'x')).status, 401);
    assert.equal((await new Client(w.base).login('fin', 'wrong')).status, 401); assert.equal((await new Client(w.base).login('fin', 'FinPass-2026-x')).status, 200);
  });
  await t.test('farms, plots and areas are converted; categories mapped', () => {
    assert.ok(Math.abs(q(w, "SELECT area_hectares a FROM farms WHERE name='Crop Production Unit'").a - 40.4686) < 0.001); assert.equal(q(w, "SELECT area_hectares a FROM farms WHERE name='Poultry Unit'").a, 2);
    assert.equal(q(w, "SELECT COUNT(*) c FROM locations WHERE type='LAND_PLOT' AND name='North field'").c, 1);
    assert.equal(q(w, "SELECT category c FROM items WHERE name='Layer poultry feed'").c, 'POULTRY_FEED'); assert.equal(q(w, "SELECT category c FROM items WHERE name='ND vaccine'").c, 'VACCINE'); assert.equal(q(w, "SELECT sku FROM items WHERE name='Layer poultry feed'").sku, 'V2-2');
  });
  await t.test('opening stock equals v2.0 quantities and value; journal balanced; negative stock clamped with warning', () => {
    assert.equal(q(w, "SELECT SUM(qty) s FROM stock_balances sb JOIN items i ON i.id=sb.item_id WHERE i.sku='S-1'").s, 120);
    assert.equal(report.opening_stock_value_v3, Math.round((120 * 10.5 + 40 * 215 + 15 * 40) * 100)); assert.equal(q(w, "SELECT COUNT(*) c FROM stock_balances sb JOIN items i ON i.id=sb.item_id WHERE i.sku='X-1'").c, 0);
    assert.ok(report.warnings.some((x: string) => /negative v2.0 stock/.test(x))); assert.equal(q(w, 'SELECT SUM(debit)-SUM(credit) d FROM journal_lines').d, 0);
    assert.equal(q(w, "SELECT SUM(jl.credit) c FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id WHERE a.code='3200'").c, report.opening_stock_value_v3);
    assert.equal(qa(w, "SELECT b.expiry_date FROM batches b JOIN items i ON i.id=b.item_id WHERE i.sku='V-1'")[0].expiry_date, '2099-01-01');
  });
  await t.test('imported users have enterprise-wide access (as in v2.0) and can use the new system', async () => {
    const c = new Client(w.base); await c.login('admin', 'OldAdminPass-2026'); assert.equal((await c.get('/inventory/items')).body.length, 5); assert.equal((await c.get('/farms')).body.length, 2);
    assert.equal((await c.get('/dashboard')).body.inventory_value, (120 * 10.5 + 40 * 215 + 15 * 40));
  });
  await t.test('a second import is refused (no duplicates)', () => { assert.throws(() => importV2(w.db, v2file), /already been performed/); assert.equal(q(w, 'SELECT COUNT(*) c FROM items').c, 5); });
  await t.test('non-v2 files are rejected without changing anything', async () => {
    const bogus = path.join(dir, 'bogus.sqlite'); const b = new Database(bogus); b.exec('CREATE TABLE x(a)'); b.close(); const w2 = await world({ noFarm: true });
    try { assert.throws(() => importV2(w2.db, bogus), /does not look like/); assert.equal(q(w2, 'SELECT COUNT(*) c FROM items').c, 0); } finally { await w2.close(); }
  });
  await t.test('failed import rolls back completely', async () => {
    const w3 = await world({ noFarm: true }); const v2b = path.join(dir, 'nofarms.sqlite'); fs.copyFileSync(v2file, v2b); const d = new Database(v2b); d.exec('DELETE FROM crop_cycles; DELETE FROM plots; DELETE FROM farms;'); d.close();
    try { assert.throws(() => importV2(w3.db, v2b), /no farms/); assert.equal(q(w3, 'SELECT COUNT(*) c FROM users').c, 0, 'users rolled back'); assert.equal(q(w3, 'SELECT COUNT(*) c FROM items').c, 0); } finally { await w3.close(); }
  });
});
