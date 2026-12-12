import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { DB } from '../db';
import { audit, ctxOf } from '../audit';
import { bad, conflict, forbidden, HttpError } from '../errors';
import { dateStr, parse, w } from '../http';
import { farmSql, requirePerm } from '../security';
import { fromMinor, today } from '../money';

/* Reports and business intelligence (Release 15), AI assistant (Release 16) and offline replay safety for the field app (Release 17). */

const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const r2 = (n: number) => Math.round(n * 100) / 100;
const has = (req: Request, p: string) => req.user!.permissions.has(p);
const range = z.object({ from: dateStr.optional(), to: dateStr.optional(), farm_id: z.coerce.number().int().optional() });
const span = (q: { from?: string; to?: string }) => ({ from: q.from || today().slice(0, 4) + '-01-01', to: q.to || today() });

// ---------- Idempotency: replays from the offline field app return the first answer instead of doing the work twice ----------
export function idempotency(db: DB) {
  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.headers['idempotency-key'];
    if (!key || typeof key !== 'string' || !['POST', 'PUT'].includes(req.method) || !req.user) return next();
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(key)) return next(new HttpError(400, 'Bad Idempotency-Key.'));
    const seen = db.prepare('SELECT * FROM idempotency_keys WHERE user_id=? AND key=?').get(req.user.id, key) as any;
    if (seen) {
      if (seen.method !== req.method || seen.path !== req.originalUrl) return next(new HttpError(409, 'This Idempotency-Key was used for a different request.', 'IDEMPOTENCY_MISMATCH'));
      res.setHeader('Idempotent-Replay', 'true'); return res.status(seen.status).json(seen.body ? JSON.parse(seen.body) : null);
    }
    const orig = res.json.bind(res);
    res.json = (body: any) => { if (res.statusCode < 500 && res.statusCode !== 401 && res.statusCode !== 403) {
      try { db.prepare('INSERT OR IGNORE INTO idempotency_keys(user_id,key,method,path,status,body) VALUES(?,?,?,?,?,?)').run(req.user!.id, key, req.method, req.originalUrl, res.statusCode, JSON.stringify(body ?? null)); } catch { /* best effort */ } }
      return orig(body); };
    next();
  };
}

// ---------- AI provider (configured only through server environment variables) ----------
type AiCall = (p: { provider: string; model: string; key: string; system: string; question: string }) => Promise<string>;
let aiCall: AiCall = async ({ provider, model, key, system, question }) => {
  if (provider === 'anthropic') {
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', signal: AbortSignal.timeout(60000), headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model, max_tokens: 1200, system, messages: [{ role: 'user', content: question }] }) });
    const j: any = await r.json().catch(() => null); if (!r.ok) throw new Error(j?.error?.message || `AI service answered ${r.status}`);
    return (j.content || []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n').trim();
  }
  const r = await fetch('https://api.openai.com/v1/chat/completions', { method: 'POST', signal: AbortSignal.timeout(60000), headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, max_tokens: 1200, messages: [{ role: 'system', content: system }, { role: 'user', content: question }] }) });
  const j: any = await r.json().catch(() => null); if (!r.ok) throw new Error(j?.error?.message || `AI service answered ${r.status}`);
  return String(j.choices?.[0]?.message?.content || '').trim();
};
export const setAiCall = (fn: AiCall) => { aiCall = fn; };
export const aiConfig = () => {
  const provider = (process.env.AI_PROVIDER || '').toLowerCase(); const key = process.env.AI_API_KEY || '';
  if (!['anthropic', 'openai'].includes(provider) || !key) return null;
  return { provider, key, model: process.env.AI_MODEL || (provider === 'anthropic' ? 'claude-sonnet-5-5' : 'gpt-4o-mini') };
};

export function insightRoutes(db: DB) {
  const r = Router();
  const glScope = (req: Request, farmId?: number) => `${farmSql(req.user!, 'jl.farm_id')}${farmId ? ' AND jl.farm_id=' + Number(farmId) : ''}`;
  const months = (from: string, to: string) => { const out: string[] = []; let d = from.slice(0, 7); while (d <= to.slice(0, 7)) { out.push(d); const [y, m] = d.split('-').map(Number); d = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7); } return out; };

  // ================= REPORTS =================
  r.get('/bi/enterprise', requirePerm('reports.read'), w((req, res) => {
    if (!has(req, 'accounting.read')) throw forbidden('Requires permission: accounting.read');
    const q = parse(range, req.query); const { from, to } = span(q); const sc = glScope(req, q.farm_id);
    const rows = db.prepare(`SELECT COALESCE(cc.code,'UNASSIGNED') cc_code, COALESCE(cc.name,'Not assigned to an enterprise') cc_name, a.type, substr(j.journal_date,1,7) m, SUM(jl.credit)-SUM(jl.debit) net
      FROM journal_lines jl JOIN journals j ON j.id=jl.journal_id JOIN accounts a ON a.id=jl.account_id LEFT JOIN cost_centres cc ON cc.id=jl.cost_centre_id
      WHERE j.status IN ('POSTED','REVERSED') AND a.type IN ('INCOME','EXPENSE') AND j.journal_date BETWEEN ? AND ? AND ${sc} GROUP BY 1,2,3,4`).all(from, to) as any[];
    const by = new Map<string, any>();
    for (const x of rows) { const e = by.get(x.cc_code) || { code: x.cc_code, name: x.cc_name, income: 0, expenses: 0 }; if (x.type === 'INCOME') e.income += x.net; else e.expenses -= x.net; by.set(x.cc_code, e); }
    const ms = months(from, to).map(m => ({ month: m, income: fromMinor(rows.filter(x => x.m === m && x.type === 'INCOME').reduce((a, x) => a + x.net, 0)), expenses: fromMinor(-rows.filter(x => x.m === m && x.type === 'EXPENSE').reduce((a, x) => a + x.net, 0)) }));
    res.json({ from, to, enterprises: [...by.values()].map(e => ({ ...e, income: fromMinor(e.income), expenses: fromMinor(e.expenses), result: fromMinor(e.income - e.expenses), margin_pct: e.income ? Math.round((e.income - e.expenses) / e.income * 1000) / 10 : null })).sort((a, b) => b.income - a.income), months: ms });
  }));
  r.get('/bi/sales', requirePerm('sales.read'), w((req, res) => {
    const q = parse(range, req.query); const { from, to } = span(q); const sc = `${farmSql(req.user!, 'i.farm_id')}${q.farm_id ? ' AND i.farm_id=' + Number(q.farm_id) : ''}`;
    const lines = db.prepare(`SELECT i.invoice_date d, i.customer_id, c.name customer, COALESCE(it.name, l.description) product, l.qty, l.amount, i.cost_of_sales, i.id inv, i.total FROM sales_invoice_lines l JOIN sales_invoices i ON i.id=l.invoice_id JOIN customers c ON c.id=i.customer_id LEFT JOIN items it ON it.id=l.item_id
      WHERE i.invoice_date BETWEEN ? AND ? AND ${sc}`).all(from, to) as any[];
    const credits = (db.prepare(`SELECT COALESCE(SUM(cn.amount),0) a FROM credit_notes cn JOIN sales_invoices i ON i.id=cn.invoice_id WHERE cn.cn_date BETWEEN ? AND ? AND ${sc}`).get(from, to) as any).a;
    const group = (k: string) => { const m = new Map<string, any>(); for (const x of lines) { const e = m.get(x[k]) || { name: x[k], qty: 0, amount: 0 }; e.qty += x.qty; e.amount += x.amount; m.set(x[k], e); }
      return [...m.values()].map(e => ({ ...e, qty: Math.round(e.qty * 1000) / 1000, amount: fromMinor(e.amount) })).sort((a, b) => b.amount - a.amount); };
    const invs = new Map<number, any>(); for (const x of lines) invs.set(x.inv, x);
    const total = lines.reduce((a, x) => a + x.amount, 0), cogs = [...invs.values()].reduce((a, x) => a + x.cost_of_sales, 0);
    res.json({ from, to, total: fromMinor(total), credit_notes: fromMinor(credits), cost_of_stock_sold: fromMinor(cogs), invoices: invs.size,
      months: months(from, to).map(m => ({ month: m, amount: fromMinor(lines.filter(x => x.d.startsWith(m)).reduce((a, x) => a + x.amount, 0)) })), by_product: group('product'), by_customer: group('customer') });
  }));
  r.get('/bi/purchases', requirePerm('procurement.read'), w((req, res) => {
    const q = parse(range, req.query); const { from, to } = span(q); const sc = `${farmSql(req.user!, 'b.farm_id')}${q.farm_id ? ' AND b.farm_id=' + Number(q.farm_id) : ''}`;
    const sup = (db.prepare(`SELECT sp.name, COUNT(*) bills, SUM(b.total) amount, SUM(b.price_variance) variance FROM supplier_invoices b JOIN suppliers sp ON sp.id=b.supplier_id WHERE b.invoice_date BETWEEN ? AND ? AND ${sc} GROUP BY sp.id ORDER BY amount DESC`).all(from, to) as any[])
      .map(x => ({ ...x, amount: fromMinor(x.amount), variance: fromMinor(x.variance) }));
    const items = (db.prepare(`SELECT it.name, SUM(g.qty) qty, SUM(g.value) value FROM grn_lines g JOIN goods_receipts gr ON gr.id=g.grn_id JOIN purchase_orders p ON p.id=gr.po_id JOIN po_lines pl ON pl.id=g.po_line_id JOIN items it ON it.id=pl.item_id
      WHERE gr.receipt_date BETWEEN ? AND ? AND ${farmSql(req.user!, 'p.farm_id')}${q.farm_id ? ' AND p.farm_id=' + Number(q.farm_id) : ''} GROUP BY it.id ORDER BY value DESC`).all(from, to) as any[]).map(x => ({ ...x, value: fromMinor(x.value), avg_price: x.qty ? r2(fromMinor(x.value) / x.qty) : null }));
    res.json({ from, to, total: r2(sup.reduce((a, x) => a + x.amount, 0)), by_supplier: sup, by_item: items });
  }));
  r.get('/bi/labour', requirePerm('payroll.read'), w((req, res) => {
    const q = parse(range, req.query); const { from, to } = span(q);
    const rows = (db.prepare(`SELECT p.period, f.name farm, SUM(p.gross) gross, SUM(p.ssnit_employer) employer, SUM((SELECT COUNT(*) FROM payslips s WHERE s.run_id=p.id)) staff FROM payroll_runs p JOIN farms f ON f.id=p.farm_id
      WHERE p.status IN ('APPROVED','PAID') AND p.period BETWEEN ? AND ? AND ${farmSql(req.user!, 'p.farm_id')} GROUP BY p.period, f.id ORDER BY p.period`).all(from.slice(0, 7), to.slice(0, 7)) as any[]).map(x => ({ ...x, gross: fromMinor(x.gross), employer: fromMinor(x.employer), total_cost: fromMinor(x.gross + x.employer) }));
    const hours = db.prepare(`SELECT cc.cycle_no, c.name crop, SUM(a.labour_hours) h FROM crop_activities a JOIN crop_cycles cc ON cc.id=a.cycle_id JOIN crops c ON c.id=cc.crop_id WHERE a.activity_date BETWEEN ? AND ? AND ${farmSql(req.user!, 'cc.farm_id')} GROUP BY cc.id ORDER BY h DESC`).all(from, to);
    res.json({ from, to, payroll: rows, field_hours: hours });
  }));
  r.get('/bi/equipment', requirePerm('equipment.read'), w((req, res) => {
    const q = parse(range, req.query); const { from, to } = span(q);
    const assets = db.prepare(`SELECT a.* FROM assets a WHERE ${farmSql(req.user!, 'a.farm_id')} AND a.status<>'DISPOSED' ORDER BY a.name`).all() as any[];
    res.json({ from, to, assets: assets.map(a => { const key = 'ASSET:' + a.asset_no;
      const stock = -(db.prepare("SELECT COALESCE(SUM(value),0) v FROM stock_movements WHERE related_activity=? AND type IN ('ISSUE','RETURN_IN') AND movement_date BETWEEN ? AND ?").get(key, from, to) as any).v;
      const fuel = db.prepare('SELECT COALESCE(SUM(litres),0) l, COALESCE(SUM(value),0) v FROM fuel_logs WHERE asset_id=? AND log_date BETWEEN ? AND ?').get(a.id, from, to) as any;
      const wo = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(outside_cost),0) o, COALESCE(SUM(downtime_hours),0) dt, SUM(type='BREAKDOWN') bd FROM work_orders WHERE asset_id=? AND status='DONE' AND completed_date BETWEEN ? AND ?").get(a.id, from, to) as any;
      const dep = (db.prepare('SELECT COALESCE(SUM(l.amount),0) a FROM depreciation_lines l JOIN depreciation_runs r ON r.id=l.run_id WHERE l.asset_id=? AND r.period BETWEEN ? AND ?').get(a.id, from.slice(0, 7), to.slice(0, 7)) as any).a;
      return { asset_no: a.asset_no, name: a.name, fuel_litres: fuel.l, fuel_cost: fromMinor(fuel.v), parts_cost: fromMinor(stock - fuel.v), repairs_outside: fromMinor(wo.o), depreciation: fromMinor(dep),
        total_cost: fromMinor(stock + wo.o + dep), jobs: wo.n, breakdowns: wo.bd || 0, downtime_hours: wo.dt }; }) });
  }));

  // ================= AI ASSISTANT =================
  r.get('/ai/status', requirePerm('ai.use'), w((_req, res) => { const c = aiConfig(); res.json({ enabled: !!c, provider: c?.provider ?? null, model: c?.model ?? null }); }));
  /** A compact, permission-filtered snapshot of the user's farms. Only what this user may already see is included. */
  const snapshot = (req: Request) => {
    const u = req.user!; const t = today(); const out: Record<string, any> = { today: t, currency: 'GH₵ (Ghana cedi)' };
    out.farms = db.prepare(`SELECT id, name, location, enterprise_types FROM farms WHERE active=1 AND ${farmSql(u, 'id')}`).all();
    if (has(req, 'inventory.read')) out.stock = (db.prepare(`SELECT i.name, i.unit, l.name store, ROUND(v.qty,3) qty, v.value, i.reorder_level FROM stock_valuation v JOIN items i ON i.id=v.item_id JOIN locations l ON l.id=v.warehouse_id WHERE v.qty<>0 AND ${farmSql(u, 'l.farm_id')} ORDER BY v.value DESC LIMIT 60`).all() as any[]).map(x => ({ ...x, value: fromMinor(x.value) }));
    if (has(req, 'crops.read')) out.crop_cycles = db.prepare(`SELECT cc.cycle_no, c.name crop, c.variety, fl.name field, cc.area_hectares, cc.planting_date, cc.expected_harvest_date, cc.status, cc.target_yield_per_ha,
        (SELECT COALESCE(SUM(qty),0) FROM crop_harvests h WHERE h.cycle_id=cc.id) harvested, (SELECT GROUP_CONCAT(type||' '||activity_date, '; ') FROM (SELECT type, activity_date FROM crop_activities WHERE cycle_id=cc.id ORDER BY activity_date DESC LIMIT 5)) recent_activities
      FROM crop_cycles cc JOIN crops c ON c.id=cc.crop_id JOIN fields fl ON fl.id=cc.field_id WHERE ${farmSql(u, 'cc.farm_id')} ORDER BY cc.id DESC LIMIT 20`).all();
    if (has(req, 'poultry.read')) out.flocks = db.prepare(`SELECT fk.flock_no, fk.purpose, fk.breed, fk.placed_date, fk.opening_count, fk.status,
        fk.opening_count - (SELECT COALESCE(SUM(mortality+culls+sold),0) FROM flock_daily d WHERE d.flock_id=fk.id) birds_now,
        (SELECT json_group_array(json_object('date',record_date,'mortality',mortality,'feed_kg',feed_kg,'eggs',eggs_total,'damaged',eggs_damaged)) FROM (SELECT * FROM flock_daily WHERE flock_id=fk.id ORDER BY record_date DESC LIMIT 14)) last_14_days
      FROM flocks fk WHERE ${farmSql(u, 'fk.farm_id')} AND fk.status='ACTIVE'`).all();
    if (has(req, 'livestock.read')) out.livestock = db.prepare(`SELECT species, sex, COUNT(*) n FROM animals a WHERE status='ACTIVE' AND ${farmSql(u, 'a.farm_id')} GROUP BY species, sex`).all();
    if (has(req, 'vet.read')) out.open_health_cases = db.prepare(`SELECT case_no, subject_type, opened_date, symptoms, diagnosis, status FROM health_cases h WHERE status<>'CLOSED' AND ${farmSql(u, 'h.farm_id')} LIMIT 20`).all();
    if (has(req, 'sales.read')) out.unpaid_invoices = (db.prepare(`SELECT i.inv_no, c.name customer, i.invoice_date, i.due_date, i.total - COALESCE((SELECT SUM(amount) FROM receipt_allocations a WHERE a.invoice_id=i.id),0) - COALESCE((SELECT SUM(amount) FROM credit_notes n WHERE n.invoice_id=i.id),0) balance
      FROM sales_invoices i JOIN customers c ON c.id=i.customer_id WHERE ${farmSql(u, 'i.farm_id')}`).all() as any[]).filter(x => x.balance > 0).map(x => ({ ...x, balance: fromMinor(x.balance) }));
    if (has(req, 'procurement.read')) out.open_purchase_orders = db.prepare(`SELECT p.po_no, sp.name supplier, p.order_date, p.status FROM purchase_orders p JOIN suppliers sp ON sp.id=p.supplier_id WHERE p.status IN ('PENDING_APPROVAL','APPROVED','PARTLY_RECEIVED') AND ${farmSql(u, 'p.farm_id')}`).all();
    if (has(req, 'accounting.read')) { const sc = farmSql(u, 'jl.farm_id');
      out.income_and_expenses_by_month = (db.prepare(`SELECT substr(j.journal_date,1,7) month, a.type, a.name account, SUM(jl.debit)-SUM(jl.credit) net FROM journal_lines jl JOIN journals j ON j.id=jl.journal_id JOIN accounts a ON a.id=jl.account_id
        WHERE j.status IN ('POSTED','REVERSED') AND a.type IN ('INCOME','EXPENSE') AND j.journal_date>=? AND ${sc} GROUP BY 1,2,3`).all(addDays(t, -365)) as any[]).map(x => ({ ...x, net: fromMinor(x.type === 'INCOME' ? -x.net : x.net) }));
      out.cash_balances = (db.prepare(`SELECT a.name, SUM(jl.debit)-SUM(jl.credit) b FROM journal_lines jl JOIN journals j ON j.id=jl.journal_id JOIN accounts a ON a.id=jl.account_id WHERE a.is_cash=1 AND j.status IN ('POSTED','REVERSED') AND ${sc} GROUP BY a.id`).all() as any[]).map(x => ({ account: x.name, balance: fromMinor(x.b) })); }
    if (has(req, 'hr.read')) out.staff = db.prepare(`SELECT COUNT(*) active, SUM(employment_type='CASUAL') casual FROM employees e WHERE status='ACTIVE' AND ${farmSql(u, 'e.farm_id')}`).get();
    if (has(req, 'equipment.read')) out.equipment = db.prepare(`SELECT a.name, a.status, a.meter_reading, a.meter_unit, (SELECT COUNT(*) FROM work_orders w WHERE w.asset_id=a.id AND w.status IN ('OPEN','IN_PROGRESS')) open_work FROM assets a WHERE a.status<>'DISPOSED' AND ${farmSql(u, 'a.farm_id')}`).all();
    if (has(req, 'quality.read')) out.open_ncrs = db.prepare(`SELECT ncr_no, area, severity, description, due_date, status FROM qa_ncrs n WHERE status<>'CLOSED' AND ${farmSql(u, 'n.farm_id')}`).all();
    if (has(req, 'weather.read')) out.rainfall_last_30_days = db.prepare(`SELECT w.reading_date, f.name farm, MAX(CASE WHEN source='MANUAL' THEN rain_mm END) gauge_mm, MAX(CASE WHEN source='PROVIDER' THEN rain_mm END) estimate_mm FROM weather_readings w JOIN farms f ON f.id=w.farm_id WHERE reading_date>=? AND ${farmSql(u, 'w.farm_id')} GROUP BY w.farm_id, w.reading_date ORDER BY reading_date`).all(addDays(t, -30));
    return out;
  };
  const SYSTEM = `You are the assistant inside KAYRON FARMS, a farm management system used on farms in Ghana. Answer the user's question using ONLY the farm records in the JSON below.
Rules: If the records do not contain what is needed, say so plainly and say which record would answer it. Never invent numbers, names or dates. Show money as GH₵ with two decimals.
Keep answers short and practical: lead with the answer, then up to five bullet points of supporting figures. For farming advice beyond the records, say it is general guidance and suggest confirming with an extension officer or vet.
You cannot change any records; if asked to, explain which page in KAYRON FARMS to use.`;
  const recent = new Map<number, number[]>();
  r.post('/ai/ask', requirePerm('ai.use'), (req: Request, res: Response, next: NextFunction) => { (async () => {
    const c = aiConfig(); if (!c) throw conflict('The AI assistant is not connected. An administrator adds AI_PROVIDER and AI_API_KEY to the server settings to switch it on.', 'AI_OFF');
    const b = parse(z.object({ question: z.string().trim().min(3).max(1000) }), req.body);
    const now = Date.now(), times = (recent.get(req.user!.id) || []).filter(t => now - t < 3600e3); if (times.length >= 30) throw conflict('You have asked 30 questions in the last hour. Please wait a little.', 'RATE_LIMIT');
    times.push(now); recent.set(req.user!.id, times);
    const data = JSON.stringify(snapshot(req)); if (data.length > 180000) throw bad('There is too much data to send in one question. Pick a single farm at the top of the page and ask again.');
    let answer = '', ok = 1, error: string | null = null;
    try { answer = await aiCall({ provider: c.provider, model: c.model, key: c.key, system: `${SYSTEM}\n\nFARM RECORDS (JSON):\n${data}`, question: b.question }); if (!answer) throw new Error('The AI service returned an empty answer.'); }
    catch (e: any) { ok = 0; error = String(e?.message || e).slice(0, 300); }
    const lid = Number(db.prepare('INSERT INTO ai_log(user_id,question,answer,provider,model,ok,error) VALUES(?,?,?,?,?,?,?)').run(req.user!.id, b.question, answer || null, c.provider, c.model, ok, error).lastInsertRowid);
    audit(db, ctxOf(req), 'ASK', 'ai_log', lid, { after: { question: b.question, ok: !!ok } });
    if (!ok) throw conflict(`The AI service could not answer: ${error}`, 'AI_ERROR');
    res.json({ answer, id: lid, provider: c.provider, model: c.model });
  })().catch(next); });
  r.get('/ai/history', requirePerm('ai.use'), w((req, res) => res.json(db.prepare('SELECT id, question, answer, ok, error, created_at FROM ai_log WHERE user_id=? ORDER BY id DESC LIMIT 30').all(req.user!.id))));
  return r;
}
