import { Router, Request } from 'express';
import { z } from 'zod';
import { DB } from '../db';
import { audit, ctxOf } from '../audit';
import { bad, conflict, notFound } from '../errors';
import { dateStr, id, parse, w } from '../http';
import { assertFarm, farmSql, requirePerm } from '../security';
import { round3, today } from '../money';

/* Weather and water (Release 13). Manual rain-gauge readings always work. A forecast provider (Open-Meteo, no key needed)
   can be switched on by an administrator; until then nothing leaves the server. Water sources, irrigation and soil tests.
   GPS field boundaries come from the field app. */

const s = (max = 200) => z.string().trim().max(max).nullish().transform(v => (v ? v : null));
const wa = (fn: (req: Request, res: any) => Promise<void>) => (req: Request, res: any, next: any) => { fn(req, res).catch(next); };
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

type HttpGet = (url: string) => Promise<any>;
let httpGet: HttpGet = async (url) => { const r = await fetch(url, { signal: AbortSignal.timeout(15000) }); if (!r.ok) throw new Error(`Weather provider answered ${r.status}`); return r.json(); };
/** Tests replace the network call. */
export const setWeatherHttp = (fn: HttpGet) => { httpGet = fn; };

/** Area in hectares of a polygon given as [lat, lng] points (local flat projection; accurate for farm-sized plots). */
export function polygonHectares(pts: [number, number][]) {
  if (pts.length < 3) return 0; const R = 6371008.8, lat0 = pts.reduce((a, p) => a + p[0], 0) / pts.length * Math.PI / 180;
  const xy = pts.map(([la, lo]) => [R * lo * Math.PI / 180 * Math.cos(lat0), R * la * Math.PI / 180]);
  let a = 0; for (let i = 0; i < xy.length; i++) { const [x1, y1] = xy[i], [x2, y2] = xy[(i + 1) % xy.length]; a += x1 * y2 - x2 * y1; }
  return Math.abs(a) / 2 / 10000;
}

export function weatherRoutes(db: DB) {
  const r = Router();
  const settings = () => db.prepare('SELECT * FROM weather_settings WHERE id=1').get() as any;
  const farmOk = (req: Request, fid: number) => { const f = db.prepare('SELECT * FROM farms WHERE id=?').get(fid) as any; if (!f) throw bad('Unknown farm.'); assertFarm(req.user!, fid); return f; };

  /** Fetches forecast and the last 7 days for one farm and stores them. */
  async function refreshFarm(f: any) {
    if (f.latitude == null || f.longitude == null) throw bad(`Add the GPS position of ${f.name} (Farms page) to get its forecast.`);
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${f.latitude}&longitude=${f.longitude}&daily=precipitation_sum,precipitation_probability_max,temperature_2m_max,temperature_2m_min,wind_speed_10m_max&past_days=7&forecast_days=7&timezone=GMT`;
    const j = await httpGet(url); const d = j?.daily; if (!d?.time?.length) throw new Error('The weather provider returned no data.');
    const now = new Date().toISOString(), t = today();
    db.transaction(() => {
      const fc = db.prepare('INSERT INTO weather_forecasts(farm_id,forecast_date,rain_mm,rain_prob,temp_min,temp_max,wind_kmh,fetched_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(farm_id,forecast_date) DO UPDATE SET rain_mm=excluded.rain_mm, rain_prob=excluded.rain_prob, temp_min=excluded.temp_min, temp_max=excluded.temp_max, wind_kmh=excluded.wind_kmh, fetched_at=excluded.fetched_at');
      const past = db.prepare("INSERT INTO weather_readings(farm_id,reading_date,rain_mm,temp_min,temp_max,wind_kmh,source) VALUES(?,?,?,?,?,?,'PROVIDER') ON CONFLICT(farm_id,reading_date,source) DO UPDATE SET rain_mm=excluded.rain_mm, temp_min=excluded.temp_min, temp_max=excluded.temp_max, wind_kmh=excluded.wind_kmh");
      d.time.forEach((date: string, i: number) => { const v = (k: string) => (d[k]?.[i] ?? null);
        if (date < t) past.run(f.id, date, v('precipitation_sum'), v('temperature_2m_min'), v('temperature_2m_max'), v('wind_speed_10m_max'));
        else fc.run(f.id, date, v('precipitation_sum'), v('precipitation_probability_max'), v('temperature_2m_min'), v('temperature_2m_max'), v('wind_speed_10m_max'), now); });
      db.prepare('DELETE FROM weather_forecasts WHERE farm_id=? AND forecast_date<?').run(f.id, t);
    })();
  }
  const refreshing = new Set<number>();
  const maybeRefresh = (f: any) => { const st = settings(); if (!st.enabled || refreshing.has(f.id) || f.latitude == null) return;
    const last = (db.prepare('SELECT MAX(fetched_at) t FROM weather_forecasts WHERE farm_id=?').get(f.id) as any).t; if (last && Date.now() - Date.parse(last) < 3 * 3600e3) return;
    refreshing.add(f.id); refreshFarm(f).catch(() => { /* shown as stale on the page */ }).finally(() => refreshing.delete(f.id)); };

  // ================= SETTINGS =================
  r.get('/weather/settings', requirePerm('weather.read'), w((_req, res) => res.json({ ...settings(), enabled: !!settings().enabled })));
  r.put('/weather/settings', requirePerm('settings.manage'), w((req, res) => {
    const b = parse(z.object({ enabled: z.boolean(), provider: z.enum(['OPEN_METEO']).nullish(), spray_wind_limit_kmh: z.number().min(1).max(100).default(15), spray_rain_limit_mm: z.number().min(0).max(100).default(2) }), req.body);
    if (b.enabled && !b.provider) throw bad('Choose a weather provider to switch forecasts on.');
    const before = settings();
    db.prepare('UPDATE weather_settings SET enabled=?, provider=?, spray_wind_limit_kmh=?, spray_rain_limit_mm=?, updated_by=?, updated_at=CURRENT_TIMESTAMP WHERE id=1').run(+b.enabled, b.provider ?? null, b.spray_wind_limit_kmh, b.spray_rain_limit_mm, req.user!.id);
    db.prepare("UPDATE integrations SET status=?, notes=?, updated_at=? WHERE key='weather'").run(b.enabled ? 'CONFIGURED' : 'UNCONFIGURED', b.enabled ? 'Open-Meteo forecasts switched on' : null, new Date().toISOString());
    audit(db, ctxOf(req), 'UPDATE', 'weather_settings', 1, { before, after: b }); res.json({ ok: true });
  }));
  r.post('/weather/refresh', requirePerm('weather.write'), wa(async (req, res) => {
    const b = parse(z.object({ farm_id: z.number().int() }), req.body); const f = farmOk(req, b.farm_id);
    if (!settings().enabled) throw conflict('Weather forecasts are switched off. An administrator can switch them on under Weather and water → Settings.', 'WEATHER_OFF');
    try { await refreshFarm(f); } catch (e: any) { if (e?.status) throw e; throw conflict(`Could not reach the weather service: ${e?.message || e}`, 'WEATHER_UNREACHABLE'); }
    audit(db, ctxOf(req), 'REFRESH', 'weather_forecasts', f.id, { farmId: f.id }); res.json({ ok: true });
  }));

  // ================= OVERVIEW =================
  r.get('/weather/overview', requirePerm('weather.read'), w((req, res) => {
    const q = parse(z.object({ farm_id: z.coerce.number().int() }), req.query); const f = farmOk(req, q.farm_id); const st = settings(); maybeRefresh(f);
    const t = today(), yr = t.slice(0, 4);
    // Manual gauge readings win over provider estimates for the same day.
    const daily = db.prepare(`SELECT reading_date d, COALESCE(MAX(CASE WHEN source='MANUAL' THEN rain_mm END), MAX(CASE WHEN source='PROVIDER' THEN rain_mm END)) rain,
        MAX(CASE WHEN source='MANUAL' THEN 1 ELSE 0 END) manual, MIN(temp_min) tmin, MAX(temp_max) tmax FROM weather_readings WHERE farm_id=? AND reading_date>=? GROUP BY reading_date ORDER BY reading_date`).all(f.id, addDays(t, -400)) as any[];
    const sum = (from: string) => round3(daily.filter(x => x.d >= from && x.rain != null).reduce((a, x) => a + x.rain, 0));
    const months: Record<string, number> = {}; for (const x of daily) if (x.d.startsWith(yr) && x.rain != null) months[x.d.slice(0, 7)] = round3((months[x.d.slice(0, 7)] || 0) + x.rain);
    const forecast = (db.prepare('SELECT * FROM weather_forecasts WHERE farm_id=? AND forecast_date>=? ORDER BY forecast_date LIMIT 7').all(f.id, t) as any[]).map(x => {
      const reasons: string[] = []; if ((x.rain_mm ?? 0) > st.spray_rain_limit_mm) reasons.push(`${x.rain_mm} mm rain expected`); if ((x.rain_prob ?? 0) >= 60) reasons.push(`${x.rain_prob}% chance of rain`);
      if ((x.wind_kmh ?? 0) > st.spray_wind_limit_kmh) reasons.push(`wind up to ${x.wind_kmh} km/h`); return { ...x, spray_ok: reasons.length === 0, spray_note: reasons.join(', ') }; });
    const lastDry = [...daily].reverse().find(x => (x.rain ?? 0) >= 1);
    res.json({ farm: { id: f.id, name: f.name, latitude: f.latitude, longitude: f.longitude }, settings: { ...st, enabled: !!st.enabled },
      rain_7d: sum(addDays(t, -6)), rain_30d: sum(addDays(t, -29)), rain_ytd: sum(yr + '-01-01'), days_since_rain: lastDry ? Math.round((Date.parse(t) - Date.parse(lastDry.d)) / 864e5) : null,
      months: Object.entries(months).map(([m, v]) => ({ month: m, rain_mm: v })), recent: daily.slice(-30).reverse(), forecast,
      forecast_fetched_at: forecast[0]?.fetched_at ?? null });
  }));
  r.get('/weather/readings', requirePerm('weather.read'), w((req, res) => {
    const q = parse(z.object({ farm_id: z.coerce.number().int() }), req.query); farmOk(req, q.farm_id);
    res.json(db.prepare("SELECT r.*, u.name user_name FROM weather_readings r LEFT JOIN users u ON u.id=r.user_id WHERE farm_id=? AND source='MANUAL' ORDER BY reading_date DESC LIMIT 400").all(q.farm_id));
  }));
  r.post('/weather/readings', requirePerm('weather.write'), w((req, res) => {
    const b = parse(z.object({ farm_id: z.number().int(), reading_date: dateStr, rain_mm: z.number().min(0).max(500), temp_min: z.number().min(-10).max(60).nullish(), temp_max: z.number().min(-10).max(60).nullish(),
      humidity_pct: z.number().min(0).max(100).nullish(), notes: s(300) }), req.body); farmOk(req, b.farm_id);
    if (b.reading_date > today()) throw bad('A reading cannot be for a future date.'); if (b.temp_min != null && b.temp_max != null && b.temp_min > b.temp_max) throw bad('Minimum temperature is above the maximum.');
    if (db.prepare("SELECT 1 FROM weather_readings WHERE farm_id=? AND reading_date=? AND source='MANUAL'").get(b.farm_id, b.reading_date)) throw conflict(`There is already a rain-gauge reading for ${b.reading_date}.`, 'DUPLICATE');
    const x = Number(db.prepare("INSERT INTO weather_readings(farm_id,reading_date,rain_mm,temp_min,temp_max,humidity_pct,source,notes,user_id) VALUES(?,?,?,?,?,?,'MANUAL',?,?)").run(b.farm_id, b.reading_date, b.rain_mm, b.temp_min ?? null, b.temp_max ?? null, b.humidity_pct ?? null, b.notes, req.user!.id).lastInsertRowid);
    audit(db, ctxOf(req), 'CREATE', 'weather_readings', x, { farmId: b.farm_id, after: b }); res.status(201).json({ id: x });
  }));

  // ================= WATER =================
  r.get('/water/sources', requirePerm('weather.read'), w((req, res) => {
    const rows = db.prepare(`SELECT s.*, f.name farm_name FROM water_sources s JOIN farms f ON f.id=s.farm_id WHERE ${farmSql(req.user!, 's.farm_id')} ORDER BY s.active DESC, s.name`).all() as any[];
    res.json(rows.map(x => { const rd = db.prepare('SELECT * FROM water_readings WHERE source_id=? ORDER BY reading_date DESC LIMIT 31').all(x.id) as any[];
      const withMeter = rd.filter(r2 => r2.meter_m3 != null); const use = withMeter.length > 1 ? round3((withMeter[0].meter_m3 - withMeter[withMeter.length - 1].meter_m3) / Math.max(1, (Date.parse(withMeter[0].reading_date) - Date.parse(withMeter[withMeter.length - 1].reading_date)) / 864e5)) : null;
      return { ...x, active: !!x.active, has_meter: !!x.has_meter, last: rd[0] ?? null, avg_m3_per_day: use, readings: rd }; }));
  }));
  r.post('/water/sources', requirePerm('weather.write'), w((req, res) => {
    const b = parse(z.object({ farm_id: z.number().int(), name: z.string().trim().min(2).max(80), type: z.enum(['BOREHOLE', 'DAM', 'RIVER', 'MAINS', 'RAINWATER', 'WELL', 'OTHER']), capacity_m3: z.number().positive().nullish(), has_meter: z.boolean().default(false), notes: s(300) }), req.body);
    farmOk(req, b.farm_id); const x = Number(db.prepare('INSERT INTO water_sources(farm_id,name,type,capacity_m3,has_meter,notes) VALUES(?,?,?,?,?,?)').run(b.farm_id, b.name, b.type, b.capacity_m3 ?? null, +b.has_meter, b.notes).lastInsertRowid);
    audit(db, ctxOf(req), 'CREATE', 'water_sources', x, { farmId: b.farm_id, after: b }); res.status(201).json({ id: x });
  }));
  r.post('/water/sources/:id/readings', requirePerm('weather.write'), w((req, res) => {
    const src = db.prepare('SELECT * FROM water_sources WHERE id=?').get(id(req)) as any; if (!src) throw notFound(); assertFarm(req.user!, src.farm_id);
    const b = parse(z.object({ reading_date: dateStr, meter_m3: z.number().min(0).nullish(), level_pct: z.number().min(0).max(100).nullish(), notes: s(300) }), req.body);
    if (b.meter_m3 == null && b.level_pct == null) throw bad('Enter the meter reading or the level.'); if (b.reading_date > today()) throw bad('A reading cannot be for a future date.');
    if (b.meter_m3 != null) { const prev = db.prepare('SELECT meter_m3, reading_date FROM water_readings WHERE source_id=? AND meter_m3 IS NOT NULL AND reading_date<? ORDER BY reading_date DESC LIMIT 1').get(src.id, b.reading_date) as any;
      if (prev && b.meter_m3 < prev.meter_m3) throw bad(`The meter cannot go backwards (it read ${prev.meter_m3} on ${prev.reading_date}).`); }
    db.prepare('INSERT INTO water_readings(source_id,reading_date,meter_m3,level_pct,notes,user_id) VALUES(?,?,?,?,?,?) ON CONFLICT(source_id,reading_date) DO UPDATE SET meter_m3=excluded.meter_m3, level_pct=excluded.level_pct, notes=excluded.notes, user_id=excluded.user_id')
      .run(src.id, b.reading_date, b.meter_m3 ?? null, b.level_pct ?? null, b.notes, req.user!.id);
    audit(db, ctxOf(req), 'READING', 'water_sources', src.id, { farmId: src.farm_id, after: b }); res.status(201).json({ ok: true });
  }));
  r.get('/water/irrigation', requirePerm('weather.read'), w((req, res) => {
    res.json(db.prepare(`SELECT i.*, fl.code field_code, fl.name field_name, fl.area_hectares, f.name farm_name, s.name source_name, cc.cycle_no FROM irrigation_events i JOIN fields fl ON fl.id=i.field_id JOIN farms f ON f.id=fl.farm_id
      LEFT JOIN water_sources s ON s.id=i.source_id LEFT JOIN crop_cycles cc ON cc.id=i.cycle_id WHERE ${farmSql(req.user!, 'fl.farm_id')} ORDER BY i.event_date DESC, i.id DESC LIMIT 500`).all());
  }));
  r.post('/water/irrigation', requirePerm('weather.write'), w((req, res) => {
    const b = parse(z.object({ field_id: z.number().int(), event_date: dateStr, method: z.enum(['DRIP', 'SPRINKLER', 'FURROW', 'HOSE', 'CAN', 'OTHER']), hours: z.number().min(0).max(24).nullish(), volume_m3: z.number().min(0).nullish(), source_id: z.number().int().nullish(), notes: s(300) }), req.body);
    const fl = db.prepare('SELECT * FROM fields WHERE id=?').get(b.field_id) as any; if (!fl) throw bad('Unknown field.'); assertFarm(req.user!, fl.farm_id); if (b.event_date > today()) throw bad('Irrigation cannot be recorded for a future date.');
    if (b.source_id) { const s2 = db.prepare('SELECT farm_id FROM water_sources WHERE id=?').get(b.source_id) as any; if (!s2 || s2.farm_id !== fl.farm_id) throw bad('That water source is on another farm.'); }
    const cyc = db.prepare("SELECT id FROM crop_cycles WHERE field_id=? AND status IN ('ACTIVE','HARVESTING') ORDER BY id DESC LIMIT 1").get(fl.id) as any;
    const x = Number(db.prepare('INSERT INTO irrigation_events(field_id,cycle_id,source_id,event_date,hours,volume_m3,method,notes,user_id) VALUES(?,?,?,?,?,?,?,?,?)').run(fl.id, cyc?.id ?? null, b.source_id ?? null, b.event_date, b.hours ?? null, b.volume_m3 ?? null, b.method, b.notes, req.user!.id).lastInsertRowid);
    audit(db, ctxOf(req), 'CREATE', 'irrigation_events', x, { farmId: fl.farm_id, after: b }); res.status(201).json({ id: x, cycle_id: cyc?.id ?? null });
  }));

  // ================= SOIL AND GPS BOUNDARIES =================
  r.get('/soil/tests', requirePerm('weather.read', 'crops.read'), w((req, res) => {
    res.json(db.prepare(`SELECT t.*, fl.code field_code, fl.name field_name, f.name farm_name FROM soil_tests t JOIN fields fl ON fl.id=t.field_id JOIN farms f ON f.id=fl.farm_id WHERE ${farmSql(req.user!, 'fl.farm_id')} ORDER BY t.sample_date DESC LIMIT 500`).all());
  }));
  r.post('/soil/tests', requirePerm('weather.write'), w((req, res) => {
    const b = parse(z.object({ field_id: z.number().int(), sample_date: dateStr, ph: z.number().min(0).max(14).nullish(), organic_matter_pct: z.number().min(0).max(100).nullish(), nitrogen_pct: z.number().min(0).max(100).nullish(),
      phosphorus_ppm: z.number().min(0).nullish(), potassium_ppm: z.number().min(0).nullish(), ec_ds_m: z.number().min(0).nullish(), lab: s(80), notes: s(500) }), req.body);
    const fl = db.prepare('SELECT * FROM fields WHERE id=?').get(b.field_id) as any; if (!fl) throw bad('Unknown field.'); assertFarm(req.user!, fl.farm_id);
    const x = Number(db.prepare('INSERT INTO soil_tests(field_id,sample_date,ph,organic_matter_pct,nitrogen_pct,phosphorus_ppm,potassium_ppm,ec_ds_m,lab,notes,user_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(fl.id, b.sample_date, b.ph ?? null, b.organic_matter_pct ?? null, b.nitrogen_pct ?? null, b.phosphorus_ppm ?? null, b.potassium_ppm ?? null, b.ec_ds_m ?? null, b.lab, b.notes, req.user!.id).lastInsertRowid);
    audit(db, ctxOf(req), 'CREATE', 'soil_tests', x, { farmId: fl.farm_id, after: b }); res.status(201).json({ id: x });
  }));
  r.put('/crops/fields/:id/boundary', requirePerm('crops.write'), w((req, res) => {
    const fl = db.prepare('SELECT * FROM fields WHERE id=?').get(id(req)) as any; if (!fl) throw notFound(); assertFarm(req.user!, fl.farm_id);
    const b = parse(z.object({ points: z.array(z.tuple([z.number().min(-90).max(90), z.number().min(-180).max(180)])).min(3).max(2000), use_as_area: z.boolean().default(false) }), req.body);
    const ha = Math.round(polygonHectares(b.points) * 1000) / 1000; if (ha < 0.001) throw bad('Those points do not enclose an area. Walk all the way round the field.');
    const lat = b.points.reduce((a, p) => a + p[0], 0) / b.points.length, lng = b.points.reduce((a, p) => a + p[1], 0) / b.points.length;
    db.prepare('UPDATE fields SET boundary=?, gps_area_ha=?, latitude=COALESCE(latitude,?), longitude=COALESCE(longitude,?), area_hectares=CASE WHEN ? THEN ? ELSE area_hectares END WHERE id=?')
      .run(JSON.stringify(b.points), ha, lat, lng, +b.use_as_area, ha, fl.id);
    audit(db, ctxOf(req), 'BOUNDARY', 'fields', fl.id, { farmId: fl.farm_id, before: { area_hectares: fl.area_hectares, gps_area_ha: fl.gps_area_ha }, after: { gps_area_ha: ha, points: b.points.length, use_as_area: b.use_as_area } });
    res.json({ gps_area_ha: ha, recorded_area_ha: b.use_as_area ? ha : fl.area_hectares, difference_pct: fl.area_hectares ? Math.round((ha - fl.area_hectares) / fl.area_hectares * 1000) / 10 : null });
  }));
  return r;
}
