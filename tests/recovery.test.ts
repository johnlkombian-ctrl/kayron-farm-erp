import test from 'node:test';
import assert from 'node:assert/strict';
import { Client, q, world } from './helpers';
import { emergencyReset } from '../src/server/bootstrap';

test('emergency sign-in recovery from server settings', async () => {
  const w = await world({ demo: true }); try {
    assert.deepEqual(emergencyReset(w.db, {}), [], 'does nothing unless asked');
    const list = emergencyReset(w.db, { RESET_USERNAME: 'list' }).join('\n'); assert.match(list, /md\s+\|\s+Managing Director/); assert.doesNotMatch(list, /scrypt|\$/);
    assert.match(emergencyReset(w.db, { RESET_USERNAME: 'nobody', RESET_PASSWORD: 'Temp-Pass-2026' })[0], /no user/);
    assert.match(emergencyReset(w.db, { RESET_USERNAME: 'md', RESET_PASSWORD: 'short' })[0], /Nothing was changed/);
    w.db.prepare("UPDATE users SET failed_attempts=9, locked_until='2999-01-01', active=0 WHERE username='md'").run();
    assert.match(emergencyReset(w.db, { RESET_USERNAME: 'MD', RESET_PASSWORD: 'Temp-Pass-2026' })[0], /can now sign in/);
    const u = q(w, "SELECT * FROM users WHERE username='md'"); assert.equal(u.must_change_password, 1); assert.equal(u.locked_until, null); assert.equal(u.active, 1);
    const c = new Client(w.base); const r = await c.login('md', 'Temp-Pass-2026'); assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await c.post('/auth/change-password', { current_password: 'Temp-Pass-2026', new_password: 'Brand-New-Pass-9' })).status, 200);
    assert.match(emergencyReset(w.db, { RESET_USERNAME: 'md', RESET_PASSWORD: 'Temp-Pass-2026' })[0], /already applied/, 'a restart does not undo the new password');
    assert.equal((await new Client(w.base).login('md', 'Brand-New-Pass-9')).status, 200);
    assert.ok(q(w, "SELECT 1 x FROM audit_log WHERE action='EMERGENCY_PASSWORD_RESET'"));
  } finally { await w.close(); }
});
