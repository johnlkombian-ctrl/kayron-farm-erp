import './env';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { DB } from '../src/server/db';
import { initDatabase } from '../src/server/init';
import { createApp } from '../src/server/app';
import { ensureDefaultFarm } from '../src/server/bootstrap';
import { seedDemo, DEMO_PASSWORD } from '../src/server/seedDemo';
import { hashPassword } from '../src/server/security';

export { DEMO_PASSWORD };
export interface World { db: DB; file: string; dir: string; base: string; close: () => Promise<void> }
export async function world(opts: { demo?: boolean; noFarm?: boolean } = {}): Promise<World> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kayron-test-'));
  const file = path.join(dir, 'kayron_erp.sqlite');
  const { db } = initDatabase(file);
  if (!opts.noFarm) ensureDefaultFarm(db);
  if (opts.demo) seedDemo(db);
  const server: Server = await new Promise(r => { const s = createApp(db).listen(0, '127.0.0.1', () => r(s)); });
  const port = (server.address() as any).port;
  return { db, file, dir, base: `http://127.0.0.1:${port}`, close: async () => { await new Promise(r => server.close(r)); db.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
export class Client {
  cookie = '';
  constructor(public base: string) {}
  async req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(this.base + '/api' + url, { method, headers: { 'content-type': 'application/json', 'x-kayron-csrf': '1', ...(this.cookie ? { cookie: this.cookie } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = (res.headers as any).getSetCookie?.() as string[] | undefined;
    if (sc?.length) { const c = sc.find(x => x.startsWith('kf_session=')); if (c) this.cookie = c.split(';')[0]; }
    let json: any = null; try { json = await res.json(); } catch { /* none */ }
    return { status: res.status, body: json, headers: res.headers };
  }
  get = (u: string) => this.req('GET', u);
  post = (u: string, b?: unknown) => this.req('POST', u, b ?? {});
  put = (u: string, b: unknown) => this.req('PUT', u, b);
  del = (u: string) => this.req('DELETE', u);
  async login(username: string, password = DEMO_PASSWORD, otp?: string) { return this.req('POST', '/auth/login', { username, password, otp }); }
}
export async function as(w: World, username: string, password = DEMO_PASSWORD) { const c = new Client(w.base); const r = await c.login(username, password); if (r.status !== 200) throw new Error(`login ${username} failed ${r.status} ${JSON.stringify(r.body)}`); return c; }
export const q = <T = any>(w: World, sql: string, ...p: any[]) => w.db.prepare(sql).get(...p) as T;
export const qa = <T = any>(w: World, sql: string, ...p: any[]) => w.db.prepare(sql).all(...p) as T[];
export const addUser = (w: World, username: string, role: string, pw = 'Passw0rd-test1', farms: number[] = [], all = false, mustChange = 0) => {
  const rid = (w.db.prepare('SELECT id FROM roles WHERE name=?').get(role) as any).id;
  const id = Number(w.db.prepare('INSERT INTO users(name,username,password_hash,role_id,all_farms,must_change_password) VALUES(?,?,?,?,?,?)').run(username, username, hashPassword(pw), rid, +all, mustChange).lastInsertRowid);
  for (const f of farms) w.db.prepare('INSERT INTO user_farms(user_id,farm_id) VALUES(?,?)').run(id, f); return id;
};
export const iso = (offset = 0) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);
/** Inventory GL balance (accounts 1160 + 12xx) in minor units. */
export const glInventory = (w: World) => q<{ b: number }>(w, `SELECT COALESCE(SUM(jl.debit)-SUM(jl.credit),0) b FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id JOIN journals j ON j.id=jl.journal_id
  WHERE a.subtype='INVENTORY' AND j.status IN ('POSTED','REVERSED')`).b;
