import fs from 'node:fs';
import path from 'node:path';
import { config } from './config';
import { dbFile, initDatabase } from './init';
import { createBackup, listBackups, restoreBackup, verifyBackup } from './backup';
import { importV2 } from './importV2';
import { seedDemo, DEMO_PASSWORD } from './seedDemo';
import { ensureFirstAdmin } from './bootstrap';

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const backups = path.join(config.dataDir, 'backups');
  switch (cmd) {
    case 'migrate': { const { applied } = initDatabase(); console.log(applied.length ? 'Applied: ' + applied.join(', ') : 'Database is up to date.'); break; }
    case 'backup': {
      const { db } = initDatabase(); const m = await createBackup(db, backups, config.backupRetention); db.close();
      console.log(`Backup created and verified: ${path.join(backups, m.file)}\nSHA-256: ${m.sha256}`); break;
    }
    case 'list-backups': { for (const b of listBackups(backups)) console.log(`${b.file}  ${(b.bytes / 1024).toFixed(0)} KB  ${b.created_at}`); break; }
    case 'restore': {
      let f = args[0];
      if (!f) { const l = listBackups(backups)[0]; if (!l) throw new Error('No backups found in ' + backups); f = l.file; console.log('No file given; using the newest backup: ' + f); }
      const file = path.isAbsolute(f) ? f : path.join(backups, f);
      const v = verifyBackup(file); if (!v.ok) throw new Error('Backup failed verification: ' + v.reason);
      const r = restoreBackup(file, dbFile());
      console.log(`Restored ${path.basename(file)}.\n${r.safetyCopy ? 'Your previous database was saved as ' + r.safetyCopy : ''}`); break;
    }
    case 'verify-backup': { const v = verifyBackup(path.isAbsolute(args[0]) ? args[0] : path.join(backups, args[0])); console.log(v.ok ? 'OK' : 'FAILED: ' + v.reason); process.exit(v.ok ? 0 : 1); break; }
    case 'import-v2': {
      const src = args[0] || path.join(config.dataDir, 'kayron_farms.sqlite');
      const { db } = initDatabase();
      if (fs.existsSync(dbFile())) { await createBackup(db, backups, config.backupRetention); console.log('Safety backup of the v3 database created before import.'); }
      const rep = importV2(db, src); db.close();
      const out = path.join(config.dataDir, 'import-v2-report.json'); fs.writeFileSync(out, JSON.stringify(rep, null, 2));
      console.log(JSON.stringify({ ok: rep.ok, counts: rep.counts, warnings: rep.warnings }, null, 2)); console.log('Full report: ' + out);
      if (!rep.ok) { console.error('IMPORT VERIFICATION FAILED. Restore the safety backup and contact support.'); process.exit(2); } break;
    }
    case 'seed-demo': { const { db } = initDatabase(); ensureFirstAdmin(db); seedDemo(db); db.close(); console.log(`Demonstration data loaded. Demo users (md, groupmgr, fm1, fm2, accountant, store1, auditor, sysadmin) all use password: ${DEMO_PASSWORD}`); break; }
    default: console.log('Commands: migrate | backup | list-backups | restore [file] | verify-backup <file> | import-v2 [path] | seed-demo');
  }
}
main().catch(e => { console.error('ERROR: ' + e.message); process.exit(1); });
