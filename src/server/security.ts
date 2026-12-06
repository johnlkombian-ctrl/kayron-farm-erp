import crypto from 'node:crypto';
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { DB } from './db';
import { config } from './config';
import { HttpError, forbidden } from './errors';

// ---------- passwords (scrypt; same format as v2.0 so migrated hashes keep working) ----------
export function hashPassword(pw: string, salt = crypto.randomBytes(16).toString('hex')): string {
  return `${salt}:${crypto.scryptSync(String(pw), salt, 64).toString('hex')}`;
}
export function verifyPassword(pw: string, stored: string): boolean {
  const [salt, key] = String(stored || '').split(':');
  if (!salt || !key) return false;
  const actual = crypto.scryptSync(String(pw), salt, 64);
  const expected = Buffer.from(key, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
export function assertStrongPassword(pw: string) {
  if (typeof pw !== 'string' || pw.length < 10) throw new HttpError(400, 'Password must be at least 10 characters.');
  if (!/[a-z]/i.test(pw) || !/\d/.test(pw)) throw new HttpError(400, 'Password must contain letters and at least one number.');
}
export function randomPassword(len = 14): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  let s = '';
  for (let i = 0; i < len; i++) s += chars[crypto.randomInt(chars.length)];
  return s + '7';
}

// ---------- TOTP (RFC 6238) ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function newTotpSecret(): string {
  const bytes = crypto.randomBytes(20); let bits = '', out = '';
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return out;
}
function b32decode(s: string): Buffer {
  let bits = ''; for (const c of s.replace(/=+$/, '').toUpperCase()) bits += B32.indexOf(c).toString(2).padStart(5, '0');
  const bytes: number[] = []; for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}
export function totpCode(secret: string, atMs = Date.now()): string {
  const counter = Math.floor(atMs / 30000); const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', b32decode(secret)).update(buf).digest();
  const o = h[h.length - 1] & 15;
  const code = ((h[o] & 0x7f) << 24 | h[o + 1] << 16 | h[o + 2] << 8 | h[o + 3]) % 1_000_000;
  return String(code).padStart(6, '0');
}
export function verifyTotp(secret: string, code: string): boolean {
  const c = String(code || '').replace(/\s/g, '');
  return [-1, 0, 1].some(w => totpCode(secret, Date.now() + w * 30000) === c);
}

// ---------- sessions ----------
export const COOKIE = 'kf_session';
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
export interface AuthUser {
  id: number; name: string; username: string; role: string; roleId: number;
  permissions: Set<string>; allFarms: boolean; farmIds: number[]; mustChangePassword: boolean; mfaEnabled: boolean;
}
declare global { namespace Express { interface Request { user?: AuthUser; ip_addr?: string } } }

export function createSession(db: DB, userId: number, ip: string, ua: string): { token: string; expires: Date } {
  const token = crypto.randomBytes(32).toString('hex');
  const now = new Date(); const expires = new Date(now.getTime() + config.sessionHours * 3600_000);
  db.prepare('INSERT INTO sessions(token_hash,user_id,created_at,expires_at,last_seen_at,ip,user_agent) VALUES(?,?,?,?,?,?,?)')
    .run(sha(token), userId, now.toISOString(), expires.toISOString(), now.toISOString(), ip, (ua || '').slice(0, 200));
  return { token, expires };
}
export function destroySessionsFor(db: DB, userId: number, exceptHash?: string) {
  if (exceptHash) db.prepare('DELETE FROM sessions WHERE user_id=? AND token_hash!=?').run(userId, exceptHash);
  else db.prepare('DELETE FROM sessions WHERE user_id=?').run(userId);
}
function parseCookies(h?: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of (h || '').split(';')) { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); }
  return out;
}
export function setSessionCookie(res: Response, token: string, expires: Date) {
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: config.cookieSecure, expires, path: '/' });
}
export function loadUser(db: DB, userId: number): AuthUser | null {
  const u = db.prepare(`SELECT u.*, r.name role_name FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=? AND u.active=1`).get(userId) as any;
  if (!u) return null;
  const perms = (db.prepare('SELECT permission FROM role_permissions WHERE role_id=?').all(u.role_id) as any[]).map(r => r.permission);
  const farmIds = (db.prepare('SELECT farm_id FROM user_farms WHERE user_id=?').all(userId) as any[]).map(r => r.farm_id);
  return { id: u.id, name: u.name, username: u.username, role: u.role_name, roleId: u.role_id, permissions: new Set(perms),
    allFarms: !!u.all_farms, farmIds, mustChangePassword: !!u.must_change_password, mfaEnabled: !!u.mfa_enabled };
}
const PW_EXEMPT = new Set(['/auth/change-password', '/auth/me', '/auth/logout']);

export function authMiddleware(db: DB): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    try {
      const tok = parseCookies(req.headers.cookie)[COOKIE];
      if (!tok) throw new HttpError(401, 'Please sign in.', 'UNAUTHENTICATED');
      const h = sha(tok);
      const s = db.prepare('SELECT * FROM sessions WHERE token_hash=?').get(h) as any;
      const now = Date.now();
      if (!s || Date.parse(s.expires_at) < now || now - Date.parse(s.last_seen_at) > config.idleMinutes * 60_000) {
        if (s) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(h);
        throw new HttpError(401, 'Session expired. Please sign in again.', 'UNAUTHENTICATED');
      }
      const user = loadUser(db, s.user_id);
      if (!user) throw new HttpError(401, 'Account is inactive.', 'UNAUTHENTICATED');
      db.prepare('UPDATE sessions SET last_seen_at=? WHERE token_hash=?').run(new Date().toISOString(), h);
      if (user.mustChangePassword && !PW_EXEMPT.has(req.path))
        throw new HttpError(403, 'You must change your temporary password before continuing.', 'PASSWORD_CHANGE_REQUIRED');
      req.user = user; (req as any).sessionHash = h;
      next();
    } catch (e) { next(e); }
  };
}
/** Mutating requests must carry a custom header (blocks cross-site form posts) and a same-origin Origin if present. */
export function csrfGuard(req: Request, _res: Response, next: NextFunction) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.headers['x-kayron-csrf'] !== '1') return next(new HttpError(403, 'Missing CSRF header.', 'CSRF'));
  const origin = req.headers.origin;
  if (origin) { try { if (new URL(origin).host !== req.headers.host) return next(new HttpError(403, 'Cross-origin request blocked.', 'CSRF')); } catch { return next(new HttpError(403, 'Bad origin.', 'CSRF')); } }
  next();
}
export const requirePerm = (...perms: string[]): RequestHandler => (req, _res, next) => {
  if (!req.user) return next(new HttpError(401, 'Please sign in.'));
  if (!perms.some(p => req.user!.permissions.has(p))) return next(forbidden(`Requires permission: ${perms.join(' or ')}`));
  next();
};
// ---------- farm scope ----------
export function canAccessFarm(u: AuthUser, farmId: number | null | undefined): boolean {
  if (u.allFarms) return true;
  if (farmId == null) return false;
  return u.farmIds.includes(farmId);
}
export function assertFarm(u: AuthUser, farmId: number | null | undefined) {
  if (!canAccessFarm(u, farmId)) throw forbidden('You are not authorised for this farm.');
}
/** SQL fragment restricting `col` to the user's farms. Params are inlined integers (safe: from DB ints). */
export function farmSql(u: AuthUser, col: string, includeNull = false): string {
  if (u.allFarms) return '1=1';
  const ids = u.farmIds.filter(Number.isInteger);
  const inList = ids.length ? `${col} IN (${ids.join(',')})` : '0=1';
  return includeNull ? `(${inList} OR ${col} IS NULL)` : inList;
}
