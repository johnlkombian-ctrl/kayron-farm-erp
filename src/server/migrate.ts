import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DB } from './db';
import { ROOT } from './config';

export const MIGRATIONS_DIR = path.join(ROOT, 'migrations');

export interface MigrationResult { applied: string[]; backupFile?: string }

export function runMigrations(db: DB, dbFile?: string): MigrationResult {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations(
    version TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  const files = fs.readdirSync(MIGRATIONS_DIR).filter(f => /^\d+_.*\.sql$/.test(f)).sort();
  const done = new Map<string, string>(
    (db.prepare('SELECT version, checksum FROM schema_migrations').all() as any[]).map(r => [r.version, r.checksum]));
  const pending: string[] = [];
  for (const f of files) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8');
    const sum = crypto.createHash('sha256').update(sql).digest('hex');
    if (done.has(f)) {
      if (done.get(f) !== sum) throw new Error(`Migration ${f} was modified after being applied. Refusing to continue.`);
    } else pending.push(f);
  }
  const result: MigrationResult = { applied: [] };
  // Safety copy before changing an existing, populated database.
  if (pending.length && done.size > 0 && dbFile && dbFile !== ':memory:') {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dir = path.join(path.dirname(dbFile), 'backups');
    fs.mkdirSync(dir, { recursive: true });
    result.backupFile = path.join(dir, `pre-migration-${stamp}.sqlite`);
    db.pragma('wal_checkpoint(TRUNCATE)');
    fs.copyFileSync(dbFile, result.backupFile);
  }
  for (const f of pending) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8');
    const sum = crypto.createHash('sha256').update(sql).digest('hex');
    db.transaction(() => {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations(version, checksum) VALUES(?,?)').run(f, sum);
    })();
    result.applied.push(f);
  }
  return result;
}
