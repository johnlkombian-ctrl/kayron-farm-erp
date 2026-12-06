import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { DB } from '../db';
import { config } from '../config';
import { audit, ctxOf } from '../audit';
import { HttpError, bad } from '../errors';
import { parse, w } from '../http';
import { COOKIE, assertStrongPassword, createSession, destroySessionsFor, hashPassword, loadUser, newTotpSecret, setSessionCookie, verifyPassword, verifyTotp } from '../security';

const DUMMY = hashPassword('dummy-password-for-timing');
export function publicAuthRoutes(db: DB) {
  const r = Router();
  const limiter = rateLimit({ windowMs: 15 * 60_000, limit: config.loginRateLimit, standardHeaders: true, legacyHeaders: false,
    message: { error: 'Too many sign-in attempts from this device. Please wait and try again.' } });
  r.post('/login', limiter, w((req, res) => {
    const b = parse(z.object({ username: z.string().min(1).max(100), password: z.string().min(1).max(200), otp: z.string().max(10).optional() }), req.body);
    const ip = req.ip || '';
    const logEv = (uid: number | null, ok: boolean, reason: string) =>
      db.prepare('INSERT INTO login_events(username,user_id,success,reason,ip) VALUES(?,?,?,?,?)').run(b.username, uid, ok ? 1 : 0, reason, ip);
    const u = db.prepare('SELECT * FROM users WHERE username=?').get(b.username.trim()) as any;
    if (!u || !u.active) { verifyPassword(b.password, DUMMY); logEv(u?.id ?? null, false, u ? 'inactive' : 'unknown user'); throw new HttpError(401, 'Invalid username or password.'); }
    if (u.locked_until && Date.parse(u.locked_until) > Date.now()) { logEv(u.id, false, 'locked'); throw new HttpError(423, 'Too many failed attempts. This account is temporarily locked; try again later.', 'LOCKED'); }
    const fail = (why: string) => {
      const n = u.failed_attempts + 1; const lock = n >= config.lockoutAttempts ? new Date(Date.now() + config.lockoutMinutes * 60_000).toISOString() : null;
      db.prepare('UPDATE users SET failed_attempts=?, locked_until=? WHERE id=?').run(lock ? 0 : n, lock, u.id);
      logEv(u.id, false, why); throw new HttpError(401, 'Invalid username or password.');
    };
    if (!verifyPassword(b.password, u.password_hash)) fail('bad password');
    if (u.mfa_enabled) {
      if (!b.otp) throw new HttpError(401, 'Enter the 6-digit code from your authenticator app.', 'MFA_REQUIRED', { mfa_required: true });
      if (!verifyTotp(u.mfa_secret, b.otp)) fail('bad otp');
    }
    db.prepare('UPDATE users SET failed_attempts=0, locked_until=NULL, last_login_at=? WHERE id=?').run(new Date().toISOString(), u.id);
    const s = createSession(db, u.id, ip, String(req.headers['user-agent'] || ''));
    setSessionCookie(res, s.token, s.expires); logEv(u.id, true, 'ok');
    audit(db, { user: { id: u.id, username: u.username }, ip }, 'LOGIN', 'users', u.id);
    res.json({ ok: true, must_change_password: !!u.must_change_password });
  }));
  return r;
}
export function authRoutes(db: DB) {
  const r = Router();
  r.get('/me', w((req, res) => {
    const u = req.user!;
    const farms = u.allFarms ? db.prepare('SELECT id,code,name FROM farms WHERE active=1 ORDER BY name').all()
      : db.prepare(`SELECT id,code,name FROM farms WHERE active=1 AND id IN (${u.farmIds.join(',') || '0'}) ORDER BY name`).all();
    res.json({ user: { id: u.id, name: u.name, username: u.username, role: u.role, all_farms: u.allFarms, must_change_password: u.mustChangePassword, mfa_enabled: u.mfaEnabled },
      permissions: [...u.permissions], farms });
  }));
  r.post('/logout', w((req, res) => {
    db.prepare('DELETE FROM sessions WHERE token_hash=?').run((req as any).sessionHash);
    audit(db, ctxOf(req), 'LOGOUT', 'users', req.user!.id);
    res.clearCookie(COOKIE, { path: '/' }); res.json({ ok: true });
  }));
  r.post('/change-password', w((req, res) => {
    const b = parse(z.object({ current_password: z.string().min(1), new_password: z.string().min(1) }), req.body);
    const row = db.prepare('SELECT password_hash FROM users WHERE id=?').get(req.user!.id) as any;
    if (!verifyPassword(b.current_password, row.password_hash)) throw bad('Current password is incorrect.');
    assertStrongPassword(b.new_password);
    if (b.new_password === b.current_password) throw bad('New password must differ from the current one.');
    db.prepare('UPDATE users SET password_hash=?, must_change_password=0 WHERE id=?').run(hashPassword(b.new_password), req.user!.id);
    destroySessionsFor(db, req.user!.id, (req as any).sessionHash);
    audit(db, ctxOf(req), 'CHANGE_PASSWORD', 'users', req.user!.id);
    res.json({ ok: true });
  }));
  r.post('/mfa/setup', w((req, res) => {
    const secret = newTotpSecret();
    db.prepare('UPDATE users SET mfa_secret=?, mfa_enabled=0 WHERE id=?').run(secret, req.user!.id);
    res.json({ secret, otpauth: `otpauth://totp/KAYRON%20FARMS:${encodeURIComponent(req.user!.username)}?secret=${secret}&issuer=KAYRON%20FARMS` });
  }));
  r.post('/mfa/enable', w((req, res) => {
    const b = parse(z.object({ code: z.string().min(6).max(8) }), req.body);
    const u = db.prepare('SELECT mfa_secret FROM users WHERE id=?').get(req.user!.id) as any;
    if (!u?.mfa_secret) throw bad('Start MFA setup first.');
    if (!verifyTotp(u.mfa_secret, b.code)) throw bad('That code is not valid. Check the time on your phone and try again.');
    db.prepare('UPDATE users SET mfa_enabled=1 WHERE id=?').run(req.user!.id);
    audit(db, ctxOf(req), 'MFA_ENABLE', 'users', req.user!.id); res.json({ ok: true });
  }));
  r.post('/mfa/disable', w((req, res) => {
    const b = parse(z.object({ password: z.string().min(1) }), req.body);
    const u = db.prepare('SELECT password_hash FROM users WHERE id=?').get(req.user!.id) as any;
    if (!verifyPassword(b.password, u.password_hash)) throw bad('Password is incorrect.');
    db.prepare('UPDATE users SET mfa_enabled=0, mfa_secret=NULL WHERE id=?').run(req.user!.id);
    audit(db, ctxOf(req), 'MFA_DISABLE', 'users', req.user!.id); res.json({ ok: true });
  }));
  return r;
}
export { loadUser };
