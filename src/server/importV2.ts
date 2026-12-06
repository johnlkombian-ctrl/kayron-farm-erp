import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { DB } from './db';
import { audit } from './audit';
import { today } from './money';
import { receiveStock } from './services/inventory';

const ROLE_MAP: Record<string, string> = { Administrator: 'Managing Director', 'Farm Manager': 'Farm Manager', 'Farm Supervisor': 'Crop Supervisor', 'Farm Staff': 'Field Worker', 'Finance Officer': 'Accountant', 'Read Only': 'Read Only (legacy v2)' };
const CAT_MAP: Record<string, string> = { Seed: 'SEED', Fertiliser: 'FERTILIZER', Agrochemical: 'AGROCHEMICAL', Veterinary: 'VET_MEDICINE', Packaging: 'PACKAGING', Fuel: 'FUEL', Tools: 'EQUIPMENT', Equipment: 'EQUIPMENT', 'Building materials': 'SPARE_PART', Other: 'SPARE_PART', Feed: 'LIVESTOCK_FEED' };
const DIV_MAP: Record<string, string> = { Crop: 'CROP', Poultry: 'POULTRY', Livestock: 'LIVESTOCK', Mixed: 'CROP,POULTRY,LIVESTOCK' };
export interface ImportReport { source: string; imported_at: string; counts: Record<string, { v2: number; v3: number; ok: boolean }>; opening_stock_value_v2: number; opening_stock_value_v3: number; trial_balance_balanced: boolean; warnings: string[]; ok: boolean }

export function importV2(db: DB, v2Path: string, opts: { date?: string } = {}): ImportReport {
  if (!fs.existsSync(v2Path)) throw new Error(`v2.0 database not found: ${v2Path}`);
  if (db.prepare("SELECT 1 FROM audit_log WHERE action='IMPORT_V2'").get()) throw new Error('A v2.0 import has already been performed on this database. To redo it, restore a pre-import backup or start from an empty database.');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kayron-v2-'));
  const copy = path.join(tmp, 'v2.sqlite');
  fs.copyFileSync(v2Path, copy); for (const ext of ['-wal', '-shm']) if (fs.existsSync(v2Path + ext)) fs.copyFileSync(v2Path + ext, copy + ext);
  const v2 = new Database(copy);
  const warnings: string[] = []; const date = opts.date || today();
  const tables = (v2.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as any[]).map(r => r.name as string);
  for (const need of ['users', 'farms', 'inventory_items']) if (!tables.includes(need)) throw new Error(`This does not look like a KAYRON v2.0 database (missing table ${need}).`);
  const all = (t: string) => (tables.includes(t) ? v2.prepare(`SELECT * FROM "${t}"`).all() as any[] : []);
  const report: ImportReport = { source: v2Path, imported_at: new Date().toISOString(), counts: {}, opening_stock_value_v2: 0, opening_stock_value_v3: 0, trial_balance_balanced: false, warnings, ok: false };

  db.transaction(() => {
    const roleId = (name: string) => (db.prepare('SELECT id FROM roles WHERE name=?').get(name) as any).id;
    const userMap = new Map<number, number>();
    for (const u of all('users')) {
      const roleName = ROLE_MAP[u.role] || 'Field Worker'; if (!ROLE_MAP[u.role]) warnings.push(`User ${u.username}: unknown v2 role "${u.role}" mapped to Field Worker.`);
      if (db.prepare('SELECT 1 FROM users WHERE username=?').get(u.username)) { warnings.push(`User ${u.username} already exists; skipped.`); continue; }
      const nid = Number(db.prepare('INSERT INTO users(name,username,password_hash,role_id,all_farms,active,must_change_password,legacy_v2_id) VALUES(?,?,?,?,1,?,?,?)')
        .run(u.name, u.username, u.password_hash, roleId(roleName), u.active, u.must_change_password, u.id).lastInsertRowid);
      userMap.set(u.id, nid);
    }
    warnings.push('All migrated users were given enterprise-wide farm access to match v2.0 behaviour. Assign farm scopes in Administration > Users.');
    const farmMap = new Map<number, number>();
    for (const f of all('farms')) {
      const ha = f.area_unit === 'hectares' ? f.area : f.area_unit === 'acres' ? f.area * 0.404686 : null;
      const nid = Number(db.prepare('INSERT INTO farms(code,name,enterprise_types,location,area_hectares) VALUES(?,?,?,?,?)')
        .run(`V2-F${String(f.id).padStart(3, '0')}`, f.name, DIV_MAP[f.division] || 'CROP,POULTRY,LIVESTOCK', f.location, ha).lastInsertRowid);
      farmMap.set(f.id, nid);
    }
    const firstFarm = [...farmMap.values()][0];
    if (!firstFarm) throw new Error('v2.0 database has no farms to migrate.');
    for (const p of all('plots')) {
      const fid = farmMap.get(p.farm_id) ?? firstFarm; if (!farmMap.has(p.farm_id)) warnings.push(`Plot ${p.id} had no valid farm; attached to the first farm.`);
      db.prepare("INSERT INTO locations(farm_id,type,code,name,area_hectares) VALUES(?,'LAND_PLOT',?,?,?)").run(fid, `V2-PLOT-${p.id}`, p.name, p.area ? p.area * 0.404686 : null);
    }
    db.prepare("INSERT OR IGNORE INTO locations(farm_id,type,code,name) VALUES(?,'WAREHOUSE','MAIN-STORE','Main Store')").run(firstFarm);
    const wh = (db.prepare("SELECT id FROM locations WHERE farm_id=? AND code='MAIN-STORE'").get(firstFarm) as any).id;
    const actorId = [...userMap.values()][0] ?? (db.prepare('SELECT id FROM users ORDER BY id LIMIT 1').get() as any)?.id;
    if (!actorId) throw new Error('No user available to own migrated stock.');
    const actor = { id: actorId, username: 'v2-import' };
    for (const it of all('inventory_items')) {
      let sku = (it.sku || `V2-${it.id}`).trim(); if (db.prepare('SELECT 1 FROM items WHERE sku=?').get(sku)) sku = `${sku}-${it.id}`;
      let cat = CAT_MAP[it.category] || 'SPARE_PART'; if (it.category === 'Feed' && /poultry|layer|broiler|chick|grower|starter/i.test(it.name)) cat = 'POULTRY_FEED';
      if (it.category === 'Veterinary' && /vaccine/i.test(it.name)) cat = 'VACCINE';
      const nid = Number(db.prepare('INSERT INTO items(sku,name,category,unit,reorder_level,track_expiry,track_batch,notes,legacy_v2_id) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(sku, it.name, cat, it.unit || 'unit', Math.max(0, it.reorder_level || 0), it.expiry_date ? 1 : 0, it.expiry_date ? 1 : 0, `Migrated from v2.0 (category: ${it.category}${it.notes ? '; ' + it.notes : ''})`, it.id).lastInsertRowid);
      let q = Number(it.quantity || 0);
      if (q < 0) { warnings.push(`Item ${sku} had negative v2.0 stock (${q}); opening balance set to 0.`); q = 0; }
      if (q > 0) {
        report.opening_stock_value_v2 += Math.round(q * (it.unit_cost || 0) * 100);
        receiveStock(db, actor, { warehouse_id: wh, item_id: nid, qty: q, unit_cost: it.unit_cost || 0, movement_date: date, type: 'OPENING', batch_no: it.expiry_date ? 'LEGACY' : null,
          expiry_date: it.expiry_date || null, reference: 'V2-OPENING', notes: 'Opening balance migrated from KAYRON v2.0' });
        if (it.expiry_date && it.expiry_date < date) warnings.push(`Item ${sku} migrated stock is already expired (${it.expiry_date}); it is blocked from issue.`);
      }
    }
    // Preserve every v2 table verbatim as read-only reference data.
    for (const t of tables.filter(n => n !== 'sessions' && n !== 'users')) {
      const cols = v2.prepare(`PRAGMA table_info("${t}")`).all() as any[];
      const name = `legacy_v2_${t}`;
      db.exec(`CREATE TABLE "${name}"(${cols.map(c => `"${c.name}"`).join(',')})`);
      const ins = db.prepare(`INSERT INTO "${name}" VALUES(${cols.map(() => '?').join(',')})`);
      for (const row of all(t)) ins.run(...cols.map(c => row[c.name] ?? null));
    }
    audit(db, { user: { id: actorId, username: 'v2-import' } }, 'IMPORT_V2', 'database', null, { after: { source: path.basename(v2Path) } });
  })();

  const cnt = (sql: string) => (db.prepare(sql).get() as any).c as number;
  const chk = (k: string, v2n: number, v3n: number) => { report.counts[k] = { v2: v2n, v3: v3n, ok: v2n === v3n }; };
  chk('users', all('users').length, cnt('SELECT COUNT(*) c FROM users WHERE legacy_v2_id IS NOT NULL'));
  chk('farms', all('farms').length, cnt("SELECT COUNT(*) c FROM farms WHERE code LIKE 'V2-F%'"));
  chk('plots', all('plots').length, cnt("SELECT COUNT(*) c FROM locations WHERE type='LAND_PLOT' AND code LIKE 'V2-PLOT-%'"));
  chk('inventory_items', all('inventory_items').length, cnt('SELECT COUNT(*) c FROM items WHERE legacy_v2_id IS NOT NULL'));
  for (const t of tables.filter(n => n !== 'sessions' && n !== 'users')) chk(`legacy_v2_${t}`, all(t).length, cnt(`SELECT COUNT(*) c FROM "legacy_v2_${t}"`));
  report.opening_stock_value_v3 = cnt("SELECT COALESCE(SUM(value),0) c FROM stock_movements WHERE reference='V2-OPENING'");
  const tb = db.prepare("SELECT COALESCE(SUM(debit),0) d, COALESCE(SUM(credit),0) c FROM journal_lines").get() as any;
  report.trial_balance_balanced = tb.d === tb.c;
  const valueOk = Math.abs(report.opening_stock_value_v3 - report.opening_stock_value_v2) <= Math.max(1, report.counts.inventory_items.v2);
  if (!valueOk) warnings.push('Opening stock value differs from v2.0 beyond rounding tolerance.');
  report.ok = Object.values(report.counts).every(c => c.ok) && report.trial_balance_balanced && valueOk;
  v2.close(); fs.rmSync(tmp, { recursive: true, force: true });
  return report;
}
