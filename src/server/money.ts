import { DB } from './db';
/** Money is stored as integer pesewas (minor units). API speaks cedis with 2 decimals. */
export const toMinor = (cedis: number): number => Math.round(Number(cedis) * 100 + (cedis < 0 ? -1e-9 : 1e-9));
export const fromMinor = (minor: number): number => Math.round(minor) / 100;
export const round3 = (n: number): number => Math.round(n * 1000) / 1000;
export const EPS = 1e-9;
export const today = (): string => new Date().toISOString().slice(0, 10);

export function nextSeq(db: DB, name: string, prefix: string, pad = 6): string {
  db.prepare('INSERT OR IGNORE INTO sequences(name,next) VALUES(?,1)').run(name);
  const row = db.prepare('SELECT next FROM sequences WHERE name=?').get(name) as { next: number };
  db.prepare('UPDATE sequences SET next=next+1 WHERE name=?').run(name);
  return `${prefix}-${String(row.next).padStart(pad, '0')}`;
}
export const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));
