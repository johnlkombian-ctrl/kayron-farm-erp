import { Router } from 'express';
import { z } from 'zod';
import path from 'node:path';
import fs from 'node:fs';
import { DB } from '../db';
import { config } from '../config';
import { audit, ctxOf } from '../audit';
import { bad, conflict, notFound } from '../errors';
import { id, parse, w } from '../http';
import { PERMISSIONS } from '../permissions';
import { assertStrongPassword, destroySessionsFor, hashPassword, randomPassword, requirePerm } from '../security';
import { createBackup, listBackups, verifyBackup } from '../backup';
import { fromMinor, toMinor } from '../money';

export function adminRoutes(db: DB) {
  const r = Router();
  const farmsOf = (uid: number) => (db.prepare('SELECT farm_id FROM user_farms WHERE user_id=?').all(uid) as any[]).map(x => x.farm_id);
  const activeAdmins = (excludeId?: number) => (db.prepare(`SELECT COUNT(*) c FROM users u JOIN role_permissions rp ON rp.role_id=u.role_id AND rp.permission='users.manage'
    WHERE u.active=1 ${excludeId ? 'AND u.id!=' + Number(excludeId) : ''}`).get() as any).c;

  // ----- users -----
  r.get('/users', requirePerm('users.manage'), w((_req, res) => {
    const rows = db.prepare(`SELECT u.id,u.name,u.username,u.role_id,r.name role,u.all_farms,u.active,u.mfa_enabled,u.must_change_password,u.last_login_at,u.locked_until FROM users u JOIN roles r ON r.id=u.role_id ORDER BY u.name`).all() as any[];
    res.json(rows.map(u => ({ ...u, farm_ids: farmsOf(u.id) })));
  }));
  const userBody = z.object({ name: z.string().trim().min(2).max(100), username: z.string().trim().min(3).max(50).regex(/^[A-Za-z0-9._-]+$/, 'letters, numbers . _ - only'),
    password: z.string().optional(), role_id: z.number().int(), all_farms: z.boolean().default(false), farm_ids: z.array(z.number().int()).default([]) });
  r.post('/users', requirePerm('users.manage'), w((req, res) => {
    const b = parse(userBody, req.body);
    if (!db.prepare('SELECT 1 FROM roles WHERE id=?').get(b.role_id)) throw bad('Unknown role.');
    const pw = b.password || randomPassword(); if (b.password) assertStrongPassword(b.password);
    const uid = db.transaction(() => {
      const uid = Number(db.prepare('INSERT INTO users(name,username,password_hash,role_id,all_farms,must_change_password) VALUES(?,?,?,?,?,1)').run(b.name, b.username, hashPassword(pw), b.role_id, b.all_farms ? 1 : 0).lastInsertRowid);
      const ins = db.prepare('INSERT INTO user_farms(user_id,farm_id) VALUES(?,?)'); for (const f of new Set(b.farm_ids)) ins.run(uid, f);
      audit(db, ctxOf(req), 'CREATE', 'users', uid, { after: { username: b.username, role_id: b.role_id, all_farms: b.all_farms, farm_ids: b.farm_ids } });
      return uid;
    })();
    res.status(201).json({ id: uid, temporary_password: b.password ? undefined : pw });
  }));
  r.put('/users/:id', requirePerm('users.manage'), w((req, res) => {
    const uid = id(req); const b = parse(userBody.omit({ username: true, password: true }).extend({ active: z.boolean() }), req.body);
    const before = db.prepare('SELECT id,name,role_id,all_farms,active FROM users WHERE id=?').get(uid) as any;
    if (!before) throw notFound('User not found.');
    if (uid === req.user!.id && !b.active) throw conflict('You cannot deactivate your own account.');
    db.transaction(() => {
      db.prepare('UPDATE users SET name=?,role_id=?,all_farms=?,active=? WHERE id=?').run(b.name, b.role_id, b.all_farms ? 1 : 0, b.active ? 1 : 0, uid);
      if (activeAdmins() < 1) throw conflict('At least one active user must keep the ability to manage users.');
      db.prepare('DELETE FROM user_farms WHERE user_id=?').run(uid);
      const ins = db.prepare('INSERT INTO user_farms(user_id,farm_id) VALUES(?,?)'); for (const f of new Set(b.farm_ids)) ins.run(uid, f);
      if (!b.active) destroySessionsFor(db, uid);
      audit(db, ctxOf(req), 'UPDATE', 'users', uid, { before: { ...before, farm_ids: farmsOf(uid) }, after: b });
    })();
    res.json({ ok: true });
  }));
  r.post('/users/:id/reset-password', requirePerm('users.manage'), w((req, res) => {
    const uid = id(req); if (!db.prepare('SELECT 1 FROM users WHERE id=?').get(uid)) throw notFound('User not found.');
    const pw = randomPassword();
    db.prepare('UPDATE users SET password_hash=?, must_change_password=1, failed_attempts=0, locked_until=NULL WHERE id=?').run(hashPassword(pw), uid);
    destroySessionsFor(db, uid); audit(db, ctxOf(req), 'RESET_PASSWORD', 'users', uid);
    res.json({ temporary_password: pw });
  }));
  r.post('/users/:id/unlock', requirePerm('users.manage'), w((req, res) => {
    const uid = id(req); db.prepare('UPDATE users SET failed_attempts=0, locked_until=NULL WHERE id=?').run(uid);
    audit(db, ctxOf(req), 'UNLOCK', 'users', uid); res.json({ ok: true });
  }));

  // ----- roles -----
  r.get('/permissions', requirePerm('roles.manage', 'users.manage'), w((_req, res) => res.json(PERMISSIONS)));
  r.get('/roles', requirePerm('roles.manage', 'users.manage'), w((_req, res) => {
    const roles = db.prepare('SELECT r.*, (SELECT COUNT(*) FROM users u WHERE u.role_id=r.id) users FROM roles r ORDER BY r.id').all() as any[];
    res.json(roles.map(x => ({ ...x, permissions: (db.prepare('SELECT permission FROM role_permissions WHERE role_id=? ORDER BY permission').all(x.id) as any[]).map(p => p.permission) })));
  }));
  const permList = z.array(z.string()).refine(a => a.every(p => p in PERMISSIONS), 'unknown permission');
  r.post('/roles', requirePerm('roles.manage'), w((req, res) => {
    const b = parse(z.object({ name: z.string().trim().min(3).max(60), description: z.string().max(200).optional(), permissions: permList }), req.body);
    const rid = db.transaction(() => {
      const rid = Number(db.prepare('INSERT INTO roles(name,description,is_system) VALUES(?,?,0)').run(b.name, b.description ?? null).lastInsertRowid);
      const ins = db.prepare('INSERT INTO role_permissions(role_id,permission) VALUES(?,?)'); for (const p of new Set(b.permissions)) ins.run(rid, p);
      audit(db, ctxOf(req), 'CREATE', 'roles', rid, { after: b }); return rid;
    })();
    res.status(201).json({ id: rid });
  }));
  r.put('/roles/:id', requirePerm('roles.manage'), w((req, res) => {
    const rid = id(req); const b = parse(z.object({ description: z.string().max(200).optional(), permissions: permList }), req.body);
    const role = db.prepare('SELECT * FROM roles WHERE id=?').get(rid) as any; if (!role) throw notFound('Role not found.');
    if (role.name === 'System Administrator' && !(['users.manage', 'roles.manage'].every(p => b.permissions.includes(p)))) throw conflict('System Administrator must keep users.manage and roles.manage.');
    const before = (db.prepare('SELECT permission FROM role_permissions WHERE role_id=?').all(rid) as any[]).map(x => x.permission);
    db.transaction(() => {
      db.prepare('DELETE FROM role_permissions WHERE role_id=?').run(rid);
      const ins = db.prepare('INSERT INTO role_permissions(role_id,permission) VALUES(?,?)'); for (const p of new Set(b.permissions)) ins.run(rid, p);
      if (b.description !== undefined) db.prepare('UPDATE roles SET description=? WHERE id=?').run(b.description, rid);
      if (activeAdmins() < 1) throw conflict('At least one active user must keep the ability to manage users.');
      audit(db, ctxOf(req), 'UPDATE_PERMISSIONS', 'roles', rid, { before, after: b.permissions });
    })();
    res.json({ ok: true });
  }));
  r.delete('/roles/:id', requirePerm('roles.manage'), w((req, res) => {
    const rid = id(req); const role = db.prepare('SELECT * FROM roles WHERE id=?').get(rid) as any; if (!role) throw notFound('Role not found.');
    if (role.is_system) throw conflict('Built-in roles cannot be deleted.');
    if ((db.prepare('SELECT COUNT(*) c FROM users WHERE role_id=?').get(rid) as any).c) throw conflict('Reassign the users of this role first.');
    db.prepare('DELETE FROM roles WHERE id=?').run(rid); audit(db, ctxOf(req), 'DELETE', 'roles', rid, { before: role }); res.json({ ok: true });
  }));

  // ----- audit -----
  r.get('/audit', requirePerm('audit.read'), w((req, res) => {
    const q = parse(z.object({ entity: z.string().optional(), user: z.string().optional(), limit: z.coerce.number().int().min(1).max(1000).default(200) }), req.query);
    const u = req.user!; const scope = u.allFarms ? '1=1' : `(farm_id IN (${u.farmIds.join(',') || '0'}) OR farm_id IS NULL)`;
    const params: Record<string, unknown> = { limit: q.limit };
    if (q.entity) params.entity = q.entity;
    if (q.user) params.user = q.user;
    const rows = db.prepare(`SELECT * FROM audit_log WHERE ${scope} ${q.entity ? 'AND entity=@entity' : ''} ${q.user ? 'AND username=@user' : ''} ORDER BY id DESC LIMIT @limit`).all(params);
    res.json(rows);
  }));
  r.get('/audit/logins', requirePerm('audit.read'), w((_req, res) => res.json(db.prepare('SELECT * FROM login_events ORDER BY id DESC LIMIT 300').all())));

  // ----- settings / integrations -----
  r.get('/settings/company', w((_req, res) => {
    const c = db.prepare('SELECT * FROM company WHERE id=1').get() as any;
    res.json({ ...c, adjustment_approval_threshold: fromMinor(c.adjustment_approval_threshold) });
  }));
  r.put('/settings/company', requirePerm('settings.manage'), w((req, res) => {
    const b = parse(z.object({ name: z.string().trim().min(2).max(120), tin: z.string().max(40).nullish(), address: z.string().max(200).nullish(), phone: z.string().max(40).nullish(),
      email: z.string().max(100).nullish(), adjustment_approval_threshold: z.number().min(0), valuation_method: z.enum(['FIFO', 'WAC']) }), req.body);
    const cur = db.prepare('SELECT * FROM company WHERE id=1').get() as any;
    if (b.valuation_method !== cur.valuation_method && (db.prepare('SELECT COUNT(*) c FROM stock_movements').get() as any).c > 0)
      throw conflict('The valuation method cannot be changed after stock movements exist (it would make historical costs inconsistent).');
    db.prepare('UPDATE company SET name=?,tin=?,address=?,phone=?,email=?,adjustment_approval_threshold=?,valuation_method=? WHERE id=1')
      .run(b.name, b.tin ?? null, b.address ?? null, b.phone ?? null, b.email ?? null, toMinor(b.adjustment_approval_threshold), b.valuation_method);
    audit(db, ctxOf(req), 'UPDATE', 'company', 1, { before: cur, after: b }); res.json({ ok: true });
  }));
  r.get('/integrations', requirePerm('settings.manage'), w((_req, res) => res.json(db.prepare('SELECT * FROM integrations ORDER BY label').all())));
  r.put('/integrations/:key', requirePerm('settings.manage'), w((req, res) => {
    const b = parse(z.object({ status: z.enum(['UNCONFIGURED', 'CONFIGURED', 'TESTED']), notes: z.string().max(300).nullish() }), req.body);
    if (b.status === 'TESTED' && !b.notes?.trim()) throw bad('Describe how the integration was tested (date, reference) before marking it TESTED.');
    const r2 = db.prepare('UPDATE integrations SET status=?, notes=?, updated_at=? WHERE key=?').run(b.status, b.notes ?? null, new Date().toISOString(), req.params.key);
    if (!r2.changes) throw notFound('Unknown integration.'); audit(db, ctxOf(req), 'UPDATE', 'integrations', req.params.key, { after: b }); res.json({ ok: true });
  }));

  // ----- backups -----
  const backupDir = () => path.join(config.dataDir, 'backups');
  r.get('/backups', requirePerm('backup.manage'), w((_req, res) => res.json(listBackups(backupDir()))));
  r.post('/backups', requirePerm('backup.manage'), (req, res, next) => {
    createBackup(db, backupDir(), config.backupRetention).then(m => { audit(db, ctxOf(req), 'BACKUP', 'backup', m.file); res.status(201).json(m); }).catch(next);
  });
  r.post('/backups/verify', requirePerm('backup.manage'), w((req, res) => {
    const b = parse(z.object({ file: z.string().regex(/^[\w.-]+\.sqlite$/) }), req.body);
    const f = path.join(backupDir(), b.file); if (!fs.existsSync(f)) throw notFound('Backup not found.');
    res.json(verifyBackup(f));
  }));
  return r;
}
