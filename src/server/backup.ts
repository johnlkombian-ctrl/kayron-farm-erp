import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import { DB } from './db';
import { config } from './config';

export interface BackupManifest { file: string; sha256: string; bytes: number; created_at: string; app_version: string; schema_versions: string[] }
const sha256 = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

export async function createBackup(db: DB, dir: string, retention: number): Promise<BackupManifest> {
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(dir, `kayron-erp-${stamp}.sqlite`);
  await db.backup(file);
  const chk = new Database(file, { readonly: true });
  const integrity = chk.pragma('integrity_check', { simple: true });
  const versions = (chk.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as any[]).map(r => r.version);
  chk.close();
  if (integrity !== 'ok') { fs.unlinkSync(file); throw new Error('Backup failed integrity check: ' + integrity); }
  const m: BackupManifest = { file: path.basename(file), sha256: sha256(file), bytes: fs.statSync(file).size, created_at: new Date().toISOString(), app_version: config.version, schema_versions: versions };
  fs.writeFileSync(file + '.json', JSON.stringify(m, null, 2));
  const all = listBackups(dir);
  for (const old of all.slice(retention)) { for (const f of [old.file, old.file + '.json']) try { fs.unlinkSync(path.join(dir, f)); } catch { /* ignore */ } }
  return m;
}
export function listBackups(dir: string): BackupManifest[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => /^kayron-erp-.*\.sqlite\.json$/.test(f)).map(f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as BackupManifest)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}
export function verifyBackup(file: string): { ok: boolean; reason?: string } {
  const mf = file + '.json';
  if (!fs.existsSync(mf)) return { ok: false, reason: 'Manifest file missing.' };
  const m = JSON.parse(fs.readFileSync(mf, 'utf8')) as BackupManifest;
  if (sha256(file) !== m.sha256) return { ok: false, reason: 'Checksum mismatch: the backup file has been altered or corrupted.' };
  try { const c = new Database(file, { readonly: true }); const r = c.pragma('integrity_check', { simple: true }); c.close(); if (r !== 'ok') return { ok: false, reason: 'SQLite integrity check failed: ' + r }; }
  catch (e: any) { return { ok: false, reason: 'Cannot open backup: ' + e.message }; }
  return { ok: true };
}
/** Restore a verified backup over the live database file. The server must be stopped. */
export function restoreBackup(backupFile: string, dbFile: string): { safetyCopy?: string } {
  const v = verifyBackup(backupFile); if (!v.ok) throw new Error('Refusing to restore: ' + v.reason);
  let safetyCopy: string | undefined;
  if (fs.existsSync(dbFile)) { safetyCopy = path.join(path.dirname(dbFile), 'backups', `pre-restore-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`); fs.mkdirSync(path.dirname(safetyCopy), { recursive: true }); fs.copyFileSync(dbFile, safetyCopy); }
  for (const ext of ['-wal', '-shm']) try { fs.unlinkSync(dbFile + ext); } catch { /* none */ }
  fs.copyFileSync(backupFile, dbFile);
  return { safetyCopy };
}
