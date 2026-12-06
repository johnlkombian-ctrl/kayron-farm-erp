import { Router } from 'express';
import { z } from 'zod';
import { DB } from '../db';
import { id as _id, parse, w } from '../http';
import { assertFarm, farmSql, requirePerm } from '../security';
import { fromMinor, today } from '../money';
import * as acc from '../services/accounting';

export function dashboardRoutes(db: DB) {
  const r = Router();
  r.get('/dashboard', requirePerm('reports.read'), w((req, res) => {
    const u = req.user!; const q = parse(z.object({ farm_id: z.coerce.number().int().optional() }), req.query);
    if (q.farm_id) assertFarm(u, q.farm_id);
    const whScope = q.farm_id ? `l.farm_id=${q.farm_id}` : farmSql(u, 'l.farm_id');
    const glScope = q.farm_id ? `jl.farm_id=${q.farm_id}` : farmSql(u, 'jl.farm_id');
    const t = today(); const ym = t.slice(0, 7); const yStart = t.slice(0, 4) + '-01-01'; const mStart = ym + '-01';
    const canGL = u.permissions.has('accounting.read');
    const one = (sql: string, ...p: any[]) => (db.prepare(sql).get(...p) as any);
    const farms = one(`SELECT COUNT(*) c FROM farms f WHERE f.active=1 AND ${q.farm_id ? 'f.id=' + q.farm_id : farmSql(u, 'f.id')}`).c;
    const locs = one(`SELECT COUNT(*) c FROM locations l WHERE l.active=1 AND ${whScope}`).c;
    const invValue = fromMinor(one(`SELECT COALESCE(SUM(v.value),0) s FROM stock_valuation v JOIN locations l ON l.id=v.warehouse_id WHERE ${whScope}`).s);
    const lowStock = (db.prepare(`SELECT COUNT(*) c FROM (SELECT i.id, COALESCE(SUM(v.qty),0) q, i.reorder_level rl FROM items i LEFT JOIN stock_valuation v ON v.item_id=i.id AND v.warehouse_id IN (SELECT l.id FROM locations l WHERE ${whScope})
      WHERE i.active=1 AND i.reorder_level>0 GROUP BY i.id) WHERE q<=rl`).get() as any).c;
    const limit = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
    const expiring = one(`SELECT COUNT(*) c FROM stock_balances sb JOIN batches b ON b.id=sb.batch_id JOIN locations l ON l.id=sb.warehouse_id WHERE sb.qty>0 AND b.expiry_date BETWEEN ? AND ? AND ${whScope}`, t, limit).c;
    const expired = one(`SELECT COUNT(*) c FROM stock_balances sb JOIN batches b ON b.id=sb.batch_id JOIN locations l ON l.id=sb.warehouse_id WHERE sb.qty>0 AND b.expiry_date<? AND ${whScope}`, t).c;
    const pendingApprovals = u.permissions.has('inventory.approve')
      ? one(`SELECT (SELECT COUNT(*) FROM stock_adjustments WHERE status='PENDING_APPROVAL' AND ${farmSql(u, 'farm_id')}) + (SELECT COUNT(*) FROM stock_transfers WHERE status='DRAFT' AND ${farmSql(u, 'from_farm_id')}) c`).c : 0;
    const out: any = { generated_at: new Date().toISOString(), farms, locations: locs, inventory_value: invValue, low_stock_items: lowStock, expiring_batches_30d: expiring, expired_batches_on_hand: expired, pending_approvals: pendingApprovals,
      unavailable: ['Cultivated acreage and crop cycles (Release 2)', 'Poultry population and eggs (Release 3)', 'Livestock population (Release 4)', 'Accounts receivable/payable sub-ledgers (Releases 7-8)', 'Employees (Release 10)', 'Equipment condition (Release 11)'] };
    if (canGL) {
      const ytd = acc.incomeStatement(db, yStart, t, glScope), mtd = acc.incomeStatement(db, mStart, t, glScope);
      const cash = db.prepare(`SELECT COALESCE(SUM(jl.debit)-SUM(jl.credit),0) b FROM journal_lines jl JOIN journals j ON j.id=jl.journal_id JOIN accounts a ON a.id=jl.account_id WHERE a.is_cash=1 AND j.status IN ('POSTED','REVERSED') AND ${glScope}`).get() as any;
      const months: { month: string; income: number; expenses: number }[] = [];
      for (let i = 5; i >= 0; i--) {
        const d = new Date(Date.UTC(Number(t.slice(0, 4)), Number(t.slice(5, 7)) - 1 - i, 1)); const s = d.toISOString().slice(0, 10);
        const e = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10); const is = acc.incomeStatement(db, s, e, glScope);
        months.push({ month: s.slice(0, 7), income: is.total_income, expenses: is.total_expenses });
      }
      out.finance = { revenue_ytd: ytd.total_income, expenditure_ytd: ytd.total_expenses, net_result_ytd: ytd.net_result, revenue_mtd: mtd.total_income, expenditure_mtd: mtd.total_expenses, cash_and_bank: fromMinor(cash.b), monthly: months };
      out.recent_journals = (db.prepare(`SELECT j.id,j.journal_no,j.journal_date,j.description,j.status,(SELECT SUM(debit) FROM journal_lines WHERE journal_id=j.id) total FROM journals j WHERE ${farmSql(u, 'j.farm_id')} ORDER BY j.id DESC LIMIT 6`).all() as any[]).map(j => ({ ...j, total: fromMinor(j.total || 0) }));
    }
    out.recent_movements = (db.prepare(`SELECT m.movement_no,m.movement_date,m.type,m.qty,i.sku,i.name item_name,l.name warehouse_name FROM stock_movements m JOIN items i ON i.id=m.item_id JOIN locations l ON l.id=m.warehouse_id WHERE ${q.farm_id ? 'm.farm_id=' + q.farm_id : farmSql(u, 'm.farm_id')} ORDER BY m.id DESC LIMIT 6`).all());
    res.json(out);
  }));
  return r;
}
