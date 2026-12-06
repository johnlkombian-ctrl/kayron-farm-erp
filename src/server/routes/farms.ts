import { Router } from 'express';
import { z } from 'zod';
import { DB } from '../db';
import { audit, ctxOf } from '../audit';
import { bad, forbidden, notFound } from '../errors';
import { id, parse, w } from '../http';
import { assertFarm, farmSql, requirePerm } from '../security';

const farmBody = z.object({ code: z.string().trim().min(2).max(20), name: z.string().trim().min(2).max(120),
  enterprise_types: z.array(z.enum(['CROP', 'POULTRY', 'LIVESTOCK'])).min(1).default(['CROP', 'POULTRY', 'LIVESTOCK']),
  location: z.string().max(200).nullish(), latitude: z.number().min(-90).max(90).nullish(), longitude: z.number().min(-180).max(180).nullish(),
  area_hectares: z.number().min(0).nullish(), manager_user_id: z.number().int().nullish(), active: z.boolean().default(true) });
const locBody = z.object({ farm_id: z.number().int(), type: z.enum(['WAREHOUSE', 'STORE', 'OFFICE', 'POULTRY_HOUSE', 'LIVESTOCK_SECTION', 'LAND_PLOT']),
  code: z.string().trim().min(2).max(30), name: z.string().trim().min(2).max(120), latitude: z.number().min(-90).max(90).nullish(),
  longitude: z.number().min(-180).max(180).nullish(), area_hectares: z.number().min(0).nullish(), active: z.boolean().default(true) });

export function farmRoutes(db: DB) {
  const r = Router();
  r.get('/farms', requirePerm('farms.read'), w((req, res) => {
    res.json(db.prepare(`SELECT f.*, (SELECT COUNT(*) FROM locations l WHERE l.farm_id=f.id AND l.active=1) locations FROM farms f WHERE ${farmSql(req.user!, 'f.id')} ORDER BY f.name`).all());
  }));
  r.post('/farms', requirePerm('farms.write'), w((req, res) => {
    if (!req.user!.allFarms) throw forbidden('Only enterprise-wide users can register new farms.');
    const b = parse(farmBody, req.body);
    const fid = Number(db.prepare('INSERT INTO farms(code,name,enterprise_types,location,latitude,longitude,area_hectares,manager_user_id,active) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(b.code, b.name, b.enterprise_types.join(','), b.location ?? null, b.latitude ?? null, b.longitude ?? null, b.area_hectares ?? null, b.manager_user_id ?? null, b.active ? 1 : 0).lastInsertRowid);
    audit(db, ctxOf(req), 'CREATE', 'farms', fid, { farmId: fid, after: b }); res.status(201).json({ id: fid });
  }));
  r.put('/farms/:id', requirePerm('farms.write'), w((req, res) => {
    const fid = id(req); assertFarm(req.user!, fid); const b = parse(farmBody, req.body);
    const before = db.prepare('SELECT * FROM farms WHERE id=?').get(fid); if (!before) throw notFound('Farm not found.');
    db.prepare("UPDATE farms SET code=?,name=?,enterprise_types=?,location=?,latitude=?,longitude=?,area_hectares=?,manager_user_id=?,active=?,updated_at=CURRENT_TIMESTAMP WHERE id=?")
      .run(b.code, b.name, b.enterprise_types.join(','), b.location ?? null, b.latitude ?? null, b.longitude ?? null, b.area_hectares ?? null, b.manager_user_id ?? null, b.active ? 1 : 0, fid);
    audit(db, ctxOf(req), 'UPDATE', 'farms', fid, { farmId: fid, before, after: b }); res.json({ ok: true });
  }));
  r.get('/locations', requirePerm('farms.read'), w((req, res) => {
    const q = parse(z.object({ farm_id: z.coerce.number().int().optional(), type: z.string().optional() }), req.query);
    const rows = db.prepare(`SELECT l.*, f.name farm_name FROM locations l JOIN farms f ON f.id=l.farm_id WHERE ${farmSql(req.user!, 'l.farm_id')}
      ${q.farm_id ? 'AND l.farm_id=' + q.farm_id : ''} ${q.type ? "AND l.type='" + q.type.replace(/[^A-Z_]/g, '') + "'" : ''} ORDER BY f.name,l.type,l.name`).all();
    res.json(rows);
  }));
  r.post('/locations', requirePerm('farms.write'), w((req, res) => {
    const b = parse(locBody, req.body); assertFarm(req.user!, b.farm_id);
    if (!db.prepare('SELECT 1 FROM farms WHERE id=?').get(b.farm_id)) throw bad('Unknown farm.');
    const lid = Number(db.prepare('INSERT INTO locations(farm_id,type,code,name,latitude,longitude,area_hectares,active) VALUES(?,?,?,?,?,?,?,?)')
      .run(b.farm_id, b.type, b.code, b.name, b.latitude ?? null, b.longitude ?? null, b.area_hectares ?? null, b.active ? 1 : 0).lastInsertRowid);
    audit(db, ctxOf(req), 'CREATE', 'locations', lid, { farmId: b.farm_id, after: b }); res.status(201).json({ id: lid });
  }));
  r.put('/locations/:id', requirePerm('farms.write'), w((req, res) => {
    const lid = id(req); const b = parse(locBody, req.body); assertFarm(req.user!, b.farm_id);
    const before = db.prepare('SELECT * FROM locations WHERE id=?').get(lid) as any; if (!before) throw notFound('Location not found.'); assertFarm(req.user!, before.farm_id);
    if (before.farm_id !== b.farm_id) throw bad('A location cannot be moved to another farm; create a new one.');
    db.prepare('UPDATE locations SET type=?,code=?,name=?,latitude=?,longitude=?,area_hectares=?,active=? WHERE id=?').run(b.type, b.code, b.name, b.latitude ?? null, b.longitude ?? null, b.area_hectares ?? null, b.active ? 1 : 0, lid);
    audit(db, ctxOf(req), 'UPDATE', 'locations', lid, { farmId: b.farm_id, before, after: b }); res.json({ ok: true });
  }));
  return r;
}
