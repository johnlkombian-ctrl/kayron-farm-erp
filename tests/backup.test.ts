import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { as, q, world } from './helpers';
import { createBackup, listBackups, restoreBackup, verifyBackup } from '../src/server/backup';

test('backup, verification and restore', async (t) => {
  const w = await world({ demo: true });
  t.after(() => w.close());
  const dir = path.join(w.dir, 'backups');
  let first: any;
  await t.test('backup is created, integrity-checked and checksummed', async () => {
    first = await createBackup(w.db, dir, 5); assert.ok(first.bytes > 10000); assert.ok(first.schema_versions.includes('003_accounting.sql')); assert.deepEqual(verifyBackup(path.join(dir, first.file)), { ok: true });
  });
  await t.test('API backup endpoint needs backup.manage', async () => {
    assert.equal((await (await as(w, 'sysadmin')).post('/backups')).status, 201); assert.equal((await (await as(w, 'md')).post('/backups')).status, 201); assert.equal((await (await as(w, 'store1')).post('/backups')).status, 403);
  });
  await t.test('a tampered backup is detected and refused for restore', async () => {
    const bad = await createBackup(w.db, dir, 10); const f = path.join(dir, bad.file); const buf = fs.readFileSync(f); buf[buf.length - 50] ^= 0xff; fs.writeFileSync(f, buf);
    const v = verifyBackup(f); assert.equal(v.ok, false); assert.match(v.reason!, /Checksum/); assert.throws(() => restoreBackup(f, w.file), /Refusing to restore/);
  });
  await t.test('restore returns the database to the backed-up state and keeps a safety copy', async () => {
    const farmsAtBackup = q(w, 'SELECT COUNT(*) c FROM farms').c, itemsAtBackup = q(w, 'SELECT COUNT(*) c FROM items').c, jAtBackup = q(w, 'SELECT COUNT(*) c FROM journals').c;
    const good = await createBackup(w.db, dir, 10);
    w.db.prepare("INSERT INTO farms(code,name) VALUES('KF-999','Added after backup')").run(); w.db.prepare("DELETE FROM items WHERE sku='DOESNOTEXIST'").run();
    w.db.pragma('wal_checkpoint(TRUNCATE)'); w.db.close();
    const r = restoreBackup(path.join(dir, good.file), w.file); assert.ok(r.safetyCopy && fs.existsSync(r.safetyCopy));
    const re = new Database(w.file, { readonly: true }); assert.equal((re.prepare('SELECT COUNT(*) c FROM farms').get() as any).c, farmsAtBackup); assert.equal((re.prepare('SELECT COUNT(*) c FROM items').get() as any).c, itemsAtBackup);
    assert.equal((re.prepare('SELECT COUNT(*) c FROM journals').get() as any).c, jAtBackup); assert.equal(re.prepare("SELECT COUNT(*) c FROM farms WHERE code='KF-999'").get().c, 0); assert.equal(re.pragma('integrity_check', { simple: true }), 'ok'); re.close();
    const safety = new Database(r.safetyCopy!, { readonly: true }); assert.equal((safety.prepare("SELECT COUNT(*) c FROM farms WHERE code='KF-999'").get() as any).c, 1, 'pre-restore state preserved'); safety.close();
  });
  await t.test('retention prunes oldest backups', async () => {
    const d2 = path.join(w.dir, 'ret'); const db = new Database(w.file); db.exec('PRAGMA journal_mode=WAL');
    for (let i = 0; i < 4; i++) { await createBackup(db as any, d2, 2); await new Promise(r => setTimeout(r, 15)); }
    assert.equal(listBackups(d2).length, 2); assert.equal(fs.readdirSync(d2).filter(f => f.endsWith('.sqlite')).length, 2); db.close();
  });
});
