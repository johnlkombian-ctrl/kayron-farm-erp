import path from 'node:path';
import { config } from './config';
import { createApp } from './app';
import { initDatabase, dbFile } from './init';
import { emergencyReset, ensureDefaultFarm, ensureFirstAdmin } from './bootstrap';
import { createBackup } from './backup';
import { audit } from './audit';

const { db, applied } = initDatabase();
if (applied.length) console.log('Applied migrations:', applied.join(', '));
const first = ensureFirstAdmin(db);
ensureDefaultFarm(db);
for (const line of emergencyReset(db)) console.warn(line);
const app = createApp(db);
const server = app.listen(config.port, config.host, () => {
  const bar = '='.repeat(64);
  console.log(`\n${bar}\n KAYRON FARMS ERP v${config.version}  -  MODE: ${config.mode.toUpperCase()}\n Open: http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}\n Database: ${dbFile()}\n${bar}`);
  if (first.created) {
    console.log(first.file ? `\n FIRST RUN: administrator credentials were written to:\n   ${first.file}\n (username: admin). Change the password at first sign-in, then delete that file.\n` : '\n FIRST RUN: administrator "admin" created with the ADMIN_PASSWORD from your .env.\n');
    audit(db, {}, 'FIRST_RUN_ADMIN_CREATED', 'users', null);
  }
  if (config.mode === 'production' && !config.cookieSecure) console.warn(' WARNING: production mode without COOKIE_SECURE=true. Serve over HTTPS and enable it.');
  if (config.host === '0.0.0.0') console.warn(' WARNING: listening on all network interfaces. Use HTTPS and a firewall.');
});
let timer: NodeJS.Timeout | undefined;
if (config.backupEnabled) {
  timer = setInterval(() => createBackup(db, path.join(config.dataDir, 'backups'), config.backupRetention)
    .then(m => console.log('[backup] created', m.file)).catch(e => console.error('[backup] failed', e)), config.backupIntervalHours * 3600_000);
  timer.unref();
}
const stop = () => { console.log('Shutting down...'); if (timer) clearInterval(timer); server.close(() => { db.close(); process.exit(0); }); setTimeout(() => process.exit(0), 3000).unref(); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
