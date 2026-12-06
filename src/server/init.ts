import path from 'node:path';
import { DB, openDb } from './db';
import { config } from './config';
import { runMigrations } from './migrate';
import { bootstrap } from './bootstrap';

export const dbFile = () => path.join(config.dataDir, 'kayron_erp.sqlite');
export function initDatabase(file = dbFile()): { db: DB; applied: string[] } {
  const db = openDb(file);
  const m = runMigrations(db, file);
  bootstrap(db);
  return { db, applied: m.applied };
}
