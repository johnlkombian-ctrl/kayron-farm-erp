import test from 'node:test';
import assert from 'node:assert/strict';
import { Client, addUser, as, q, world } from './helpers';
import { totpCode } from '../src/server/security';
import { ensureFirstAdmin } from '../src/server/bootstrap';
import fs from 'node:fs';

test('authentication & session security', async (t) => {
  const w = await world({ demo: true });
  t.after(() => w.close());

  await t.test('API requires sign-in', async () => { assert.equal((await new Client(w.base).get('/farms')).status, 401); });
  await t.test('wrong password -> 401 generic message; success logged in login_events', async () => {
    const c = new Client(w.base); const r = await c.login('md', 'wrong-password-1');
    assert.equal(r.status, 401); assert.match(r.body.error, /Invalid username or password/);
    assert.ok(q(w, "SELECT COUNT(*) c FROM login_events WHERE success=0 AND username='md'").c >= 1);
  });
  await t.test('account locks after 5 failures, locked even with right password, admin can unlock', async () => {
    addUser(w, 'locktest', 'Field Worker', 'Right-pass-123');
    const c = new Client(w.base);
    for (let i = 0; i < 5; i++) assert.equal((await c.login('locktest', 'bad-pass-' + i)).status, 401);
    assert.equal((await c.login('locktest', 'Right-pass-123')).status, 423);
    const sys = await as(w, 'sysadmin'); const uid = q(w, "SELECT id FROM users WHERE username='locktest'").id;
    assert.equal((await sys.post(`/users/${uid}/unlock`)).status, 200);
    assert.equal((await c.login('locktest', 'Right-pass-123')).status, 200);
  });
  await t.test('CSRF header is required for mutations', async () => {
    const c = await as(w, 'md'); const r = await c.req('POST', '/auth/logout', {}, { 'x-kayron-csrf': '0' });
    assert.equal(r.status, 403); assert.equal(r.body.code, 'CSRF');
  });
  await t.test('cross-origin Origin header is rejected', async () => {
    const c = await as(w, 'md'); assert.equal((await c.req('POST', '/inventory/receive', {}, { origin: 'https://evil.example' })).status, 403);
  });
  await t.test('temporary password must be changed before any other API works (server-enforced)', async () => {
    addUser(w, 'newbie', 'Storekeeper', 'Temp-pass-1234', [], false, 1);
    const c = new Client(w.base); assert.equal((await c.login('newbie', 'Temp-pass-1234')).status, 200);
    const blocked = await c.get('/farms'); assert.equal(blocked.status, 403); assert.equal(blocked.body.code, 'PASSWORD_CHANGE_REQUIRED');
    assert.equal((await c.post('/auth/change-password', { current_password: 'Temp-pass-1234', new_password: 'short' })).status, 400);
    assert.equal((await c.post('/auth/change-password', { current_password: 'Temp-pass-1234', new_password: 'Brand-new-pass-77' })).status, 200);
    assert.equal((await c.get('/farms')).status, 200);
  });
  await t.test('changing password revokes other sessions', async () => {
    addUser(w, 'multi', 'Field Worker', 'Multi-pass-123'); const a = await as(w, 'multi', 'Multi-pass-123'); const b = await as(w, 'multi', 'Multi-pass-123');
    assert.equal((await a.get('/auth/me')).status, 200);
    assert.equal((await b.post('/auth/change-password', { current_password: 'Multi-pass-123', new_password: 'Multi-pass-456' })).status, 200);
    assert.equal((await a.get('/auth/me')).status, 401); assert.equal((await b.get('/auth/me')).status, 200);
  });
  await t.test('TOTP multi-factor: login needs a valid code once enabled', async () => {
    addUser(w, 'mfauser', 'Accountant', 'Mfa-pass-12345'); const c = await as(w, 'mfauser', 'Mfa-pass-12345');
    const s = await c.post('/auth/mfa/setup'); assert.ok(s.body.secret);
    assert.equal((await c.post('/auth/mfa/enable', { code: '000000' })).status, 400);
    assert.equal((await c.post('/auth/mfa/enable', { code: totpCode(s.body.secret) })).status, 200);
    const c2 = new Client(w.base);
    const noOtp = await c2.login('mfauser', 'Mfa-pass-12345'); assert.equal(noOtp.status, 401); assert.equal(noOtp.body.mfa_required, true);
    assert.equal((await c2.login('mfauser', 'Mfa-pass-12345', '123456')).status, 401);
    assert.equal((await c2.login('mfauser', 'Mfa-pass-12345', totpCode(s.body.secret))).status, 200);
  });
  await t.test('security headers present; Express fingerprint removed', async () => {
    const r = await fetch(w.base + '/api/system/info'); assert.equal(r.headers.get('x-powered-by'), null);
    assert.ok(r.headers.get('content-security-policy')?.includes("default-src 'self'")); assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  });
  await t.test('session cookie is HttpOnly + SameSite=Strict', async () => {
    const r = await fetch(w.base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-kayron-csrf': '1' }, body: JSON.stringify({ username: 'md', password: 'Demo@Kayron2026' }) });
    const sc = (r.headers as any).getSetCookie()[0]; assert.match(sc, /HttpOnly/i); assert.match(sc, /SameSite=Strict/i);
  });
  await t.test('no hard-coded default password: first admin gets a random one, hash is not the v2 default', async () => {
    const w2 = await world(); try {
      const f = ensureFirstAdmin(w2.db); assert.equal(f.created, true); assert.ok(f.password && f.password.length >= 14);
      assert.ok(fs.existsSync(f.file!)); const c = new Client(w2.base);
      assert.equal((await c.login('admin', 'KayronFarm@2026')).status, 401); assert.equal((await c.login('admin', f.password!)).status, 200);
    } finally { await w2.close(); }
  });
  await t.test('deactivated user loses access immediately', async () => {
    addUser(w, 'leaver', 'Field Worker', 'Leaver-pass-123'); const c = await as(w, 'leaver', 'Leaver-pass-123');
    const sys = await as(w, 'sysadmin'); const uid = q(w, "SELECT id FROM users WHERE username='leaver'").id;
    const u = (await sys.get('/users')).body.find((x: any) => x.id === uid);
    assert.equal((await sys.put(`/users/${uid}`, { name: u.name, role_id: u.role_id, all_farms: false, farm_ids: [], active: false })).status, 200);
    assert.equal((await c.get('/auth/me')).status, 401);
  });
});
