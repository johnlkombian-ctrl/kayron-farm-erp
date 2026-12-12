import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DB } from './db';
import { config } from './config';
import { LEGACY_READONLY_ROLE, SYSTEM_ROLES } from './permissions';
import { hashPassword, randomPassword } from './security';

type Acct = [code: string, name: string, type: string, extra?: { cash?: boolean; contra?: boolean; subtype?: string }];
export const CHART: Acct[] = [
  ['1000', 'Cash on Hand', 'ASSET', { cash: true, subtype: 'CASH' }], ['1010', 'Bank Account', 'ASSET', { cash: true, subtype: 'BANK' }],
  ['1020', 'Mobile Money Wallet', 'ASSET', { cash: true, subtype: 'MOBILE_MONEY' }], ['1100', 'Accounts Receivable', 'ASSET', { subtype: 'AR' }],
  ['1160', 'Inventory in Transit', 'ASSET', { subtype: 'INVENTORY' }],
  ['1210', 'Inventory - Seeds, Fertilisers and Agrochemicals', 'ASSET', { subtype: 'INVENTORY' }], ['1220', 'Inventory - Feed', 'ASSET', { subtype: 'INVENTORY' }],
  ['1230', 'Inventory - Veterinary Medicines and Vaccines', 'ASSET', { subtype: 'INVENTORY' }], ['1240', 'Inventory - Fuel, Spares, Equipment and Packaging', 'ASSET', { subtype: 'INVENTORY' }],
  ['1250', 'Inventory - Harvested Crops and Farm Products', 'ASSET', { subtype: 'INVENTORY' }],
  ['1300', 'Biological Assets (Livestock and Poultry)', 'ASSET'], ['1400', 'Machinery and Equipment', 'ASSET', { subtype: 'FIXED' }],
  ['1410', 'Buildings', 'ASSET', { subtype: 'FIXED' }], ['1490', 'Accumulated Depreciation', 'ASSET', { contra: true, subtype: 'FIXED' }],
  ['2000', 'Accounts Payable', 'LIABILITY', { subtype: 'AP' }], ['2100', 'Loans', 'LIABILITY'], ['2200', 'Accrued Expenses', 'LIABILITY'], ['2300', 'Taxes Payable', 'LIABILITY'],
  ['3000', "Owner's Capital", 'EQUITY'], ['3100', 'Retained Earnings', 'EQUITY'], ['3200', 'Opening Balance Equity', 'EQUITY'],
  ['4000', 'Crop Sales', 'INCOME'], ['4100', 'Poultry Sales', 'INCOME'], ['4200', 'Livestock Sales', 'INCOME'], ['4300', 'Other Income', 'INCOME'], ['4310', 'Inventory Adjustment Gains', 'INCOME'],
  ['5000', 'Production Expenses', 'EXPENSE'], ['5010', 'Seed and Planting Material', 'EXPENSE'], ['5020', 'Fertiliser and Agrochemicals', 'EXPENSE'], ['5100', 'Feed Expenses', 'EXPENSE'],
  ['5200', 'Veterinary Expenses', 'EXPENSE'], ['5300', 'Salaries and Wages', 'EXPENSE'], ['5400', 'Fuel', 'EXPENSE'], ['5500', 'Maintenance and Repairs', 'EXPENSE'],
  ['5600', 'Depreciation', 'EXPENSE'], ['5700', 'Packaging', 'EXPENSE'], ['5900', 'Inventory Losses (Damage, Spoilage, Shrinkage)', 'EXPENSE'],
];
const INTEGRATIONS: [string, string][] = [
  ['momo_mtn', 'MTN Mobile Money'], ['momo_telecel', 'Telecel Cash'], ['momo_at', 'AT Money'], ['bank', 'Banking services'], ['sms', 'SMS gateway'],
  ['email', 'Email (SMTP)'], ['whatsapp', 'WhatsApp Business'], ['weather', 'Weather data provider'], ['maps', 'Mapping service'], ['ai', 'AI service'], ['accounting_export', 'Accounting export'],
];

export function bootstrap(db: DB) {
  db.transaction(() => {
    db.prepare("INSERT OR IGNORE INTO company(id,name) VALUES(1,'KAYRON FARMS')").run();
    for (const r of [...SYSTEM_ROLES, LEGACY_READONLY_ROLE]) {
      if (db.prepare('SELECT 1 FROM roles WHERE name=?').get(r.name)) continue;
      const id = Number(db.prepare('INSERT INTO roles(name,description,is_system) VALUES(?,?,1)').run(r.name, r.description).lastInsertRowid);
      const ins = db.prepare('INSERT INTO role_permissions(role_id,permission) VALUES(?,?)');
      for (const p of new Set(r.permissions)) ins.run(id, p);
    }
    const insA = db.prepare('INSERT OR IGNORE INTO accounts(code,name,type,subtype,is_cash,is_contra,is_system) VALUES(?,?,?,?,?,?,1)');
    for (const [code, name, type, x] of CHART) insA.run(code, name, type, x?.subtype ?? null, x?.cash ? 1 : 0, x?.contra ? 1 : 0);
    const insCC = db.prepare('INSERT OR IGNORE INTO cost_centres(code,name,enterprise_type) VALUES(?,?,?)');
    insCC.run('CC-CROP', 'Crop Production', 'CROP'); insCC.run('CC-POULTRY', 'Poultry Production', 'POULTRY');
    insCC.run('CC-LIVESTOCK', 'Livestock Production', 'LIVESTOCK'); insCC.run('CC-ADMIN', 'Administration', 'ADMIN'); insCC.run('CC-SHARED', 'Shared Costs', 'SHARED');
    const y = new Date().getUTCFullYear();
    const insP = db.prepare('INSERT OR IGNORE INTO fiscal_periods(name,start_date,end_date) VALUES(?,?,?)');
    for (let yr = y - 1; yr <= y + 1; yr++) for (let m = 1; m <= 12; m++) {
      const s = new Date(Date.UTC(yr, m - 1, 1)), e = new Date(Date.UTC(yr, m, 0));
      insP.run(`${yr}-${String(m).padStart(2, '0')}`, s.toISOString().slice(0, 10), e.toISOString().slice(0, 10));
    }
    const insI = db.prepare('INSERT OR IGNORE INTO integrations(key,label) VALUES(?,?)');
    for (const [k, l] of INTEGRATIONS) insI.run(k, l);
  })();
}
/** Create a first system administrator on a brand-new database. Never uses a hard-coded password. */
export function ensureFirstAdmin(db: DB): { created: boolean; password?: string; file?: string } {
  if ((db.prepare('SELECT COUNT(*) c FROM users').get() as any).c > 0) return { created: false };
  const pw = config.adminPassword && config.adminPassword.length >= 10 ? config.adminPassword : randomPassword();
  const role = db.prepare("SELECT id FROM roles WHERE name='System Administrator'").get() as any;
  db.prepare('INSERT INTO users(name,username,password_hash,role_id,all_farms,must_change_password) VALUES(?,?,?,?,1,1)')
    .run('System Administrator', 'admin', hashPassword(pw), role.id);
  let file: string | undefined;
  if (!config.adminPassword) {
    fs.mkdirSync(config.dataDir, { recursive: true });
    file = path.join(config.dataDir, 'first-run-credentials.txt');
    fs.writeFileSync(file, `KAYRON FARMS ERP - first sign-in\nUsername: admin\nTemporary password: ${pw}\nYou must change it at first sign-in. DELETE THIS FILE afterwards.\n`);
  }
  return { created: true, password: config.adminPassword ? undefined : pw, file };
}
export function ensureDefaultFarm(db: DB) {
  if ((db.prepare('SELECT COUNT(*) c FROM farms').get() as any).c > 0) return;
  const id = Number(db.prepare("INSERT INTO farms(code,name,location) VALUES('KF-001','Kayron Farms - Main Farm','Update location')").run().lastInsertRowid);
  db.prepare("INSERT INTO locations(farm_id,type,code,name) VALUES(?,'WAREHOUSE','MAIN-STORE','Main Store')").run(id);
}

/** Emergency sign-in recovery, run at server start. Set on the server (never in the code or the database):
 *   RESET_USERNAME=list                      -> writes the user names and roles to the server log (no passwords)
 *   RESET_USERNAME=<name> RESET_PASSWORD=<new temporary password> [RESET_MFA=true]
 *     -> sets that temporary password, unlocks and reactivates the account, signs it out everywhere and
 *        forces a new password at the next sign-in. Each username/password pair is applied only once,
 *        so a restart does not undo a password changed afterwards. Remove both settings when done. */
export function emergencyReset(db: DB, env: NodeJS.ProcessEnv = process.env): string[] {
  const out: string[] = []; const who = (env.RESET_USERNAME || '').trim(); if (!who) return out;
  if (who.toLowerCase() === 'list') {
    out.push('Sign-in recovery: user accounts on this server (no passwords shown):');
    for (const u of db.prepare('SELECT u.username, u.name, r.name role, u.active, u.last_login_at FROM users u JOIN roles r ON r.id=u.role_id ORDER BY u.id').all() as any[])
      out.push(`  ${u.username}  |  ${u.name}  |  ${u.role}${u.active ? '' : '  |  INACTIVE'}  |  last sign-in: ${u.last_login_at || 'never'}`);
    out.push('Now set RESET_USERNAME to the account to recover and RESET_PASSWORD to a temporary password, then restart.');
    return out;
  }
  const pw = env.RESET_PASSWORD || '';
  const u = db.prepare('SELECT * FROM users WHERE username=? COLLATE NOCASE').get(who) as any;
  if (!u) { out.push(`Sign-in recovery: no user called "${who}". Set RESET_USERNAME=list to see the user names.`); return out; }
  if (pw.length < 10 || !/[a-z]/i.test(pw) || !/\d/.test(pw)) { out.push('Sign-in recovery: RESET_PASSWORD must be at least 10 characters with letters and a number. Nothing was changed.'); return out; }
  const marker = path.join(config.dataDir, '.reset-applied');
  const fp = crypto.createHash('sha256').update(`${u.id}:${pw}:${env.RESET_MFA || ''}`).digest('hex');
  let done: string[] = []; try { done = fs.readFileSync(marker, 'utf8').split('\n'); } catch { /* none yet */ }
  if (done.includes(fp)) { out.push(`Sign-in recovery for "${u.username}" was already applied. Remove RESET_USERNAME and RESET_PASSWORD from the server settings.`); return out; }
  const clearMfa = String(env.RESET_MFA || '').toLowerCase() === 'true';
  db.transaction(() => {
    db.prepare(`UPDATE users SET password_hash=?, must_change_password=1, failed_attempts=0, locked_until=NULL, active=1${clearMfa ? ', mfa_enabled=0, mfa_secret=NULL' : ''} WHERE id=?`).run(hashPassword(pw), u.id);
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);
    db.prepare("INSERT INTO audit_log(user_id,username,action,entity,entity_id,after_json) VALUES(NULL,'server','EMERGENCY_PASSWORD_RESET','users',?,?)").run(String(u.id), JSON.stringify({ username: u.username, mfa_cleared: clearMfa }));
  })();
  fs.mkdirSync(config.dataDir, { recursive: true }); fs.appendFileSync(marker, fp + '\n');
  out.push(`Sign-in recovery: "${u.username}" can now sign in with the temporary password and must choose a new one${clearMfa ? ' (two-step sign-in was switched off; switch it on again afterwards)' : ''}.`);
  out.push('IMPORTANT: remove RESET_USERNAME and RESET_PASSWORD from the server settings now.');
  return out;
}
