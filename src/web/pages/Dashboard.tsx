import { Link } from 'react-router-dom';
import { get, money, num, qs } from '../api';
import { useAuth } from '../auth';
import { Badge, Card, Load, Table, useLoad } from '../ui';

export function Dashboard() {
  const { farmId, can } = useAuth();
  const r = useLoad(() => get('/dashboard' + qs({ farm_id: farmId })), [farmId]);
  return <Load r={r}>{d => {
    const f = d.finance; const max = f ? Math.max(1, ...f.monthly.flatMap((m: any) => [m.income, m.expenses])) : 1;
    return <>
      <div className="cards">
        <Card l="Farms" v={d.farms} n={`${d.locations} active locations`} />
        <Card l="Inventory value" v={money(d.inventory_value)} n="Per company valuation method" kind="good" />
        <Card l="Low-stock items" v={d.low_stock_items} kind={d.low_stock_items ? 'warn' : 'good'} />
        <Card l="Expiring in 30 days" v={d.expiring_batches_30d} kind={d.expiring_batches_30d ? 'warn' : 'good'} />
        <Card l="Expired on hand" v={d.expired_batches_on_hand} kind={d.expired_batches_on_hand ? 'bad' : 'good'} />
        <Card l="Pending approvals" v={d.pending_approvals} n={d.pending_approvals ? 'Adjustments / transfers' : undefined} kind={d.pending_approvals ? 'warn' : ''} />
        {f && <><Card l="Revenue (year to date)" v={money(f.revenue_ytd)} /><Card l="Expenditure (year to date)" v={money(f.expenditure_ytd)} />
          <Card l="Net result (YTD)" v={money(f.net_result_ytd)} kind={f.net_result_ytd >= 0 ? 'good' : 'bad'} /><Card l="Cash and bank" v={money(f.cash_and_bank)} /></>}
      </div>
      <div className="grid2">
        {f && <div className="panel glass"><h3>Income vs expenditure — last 6 months</h3>
          <div className="chart" role="img" aria-label="Bar chart of monthly income and expenditure">{f.monthly.map((m: any) => <div className="col" key={m.month}><div className="bars">
            <div className="b i" style={{ height: `${(m.income / max) * 100}%` }} title={`Income ${money(m.income)}`} /><div className="b e" style={{ height: `${(m.expenses / max) * 100}%` }} title={`Expenditure ${money(m.expenses)}`} /></div><small>{m.month.slice(2)}</small></div>)}</div>
          <div className="legend"><span><i style={{ background: 'var(--green)' }} />Income</span><span><i style={{ background: 'var(--gold)' }} />Expenditure</span></div></div>}
        <div className="panel glass"><h3>Recent stock movements</h3><Table name="movements" search={false} rows={d.recent_movements} cols={[{ key: 'movement_date', label: 'Date' }, { key: 'type', label: 'Type' }, { key: 'item_name', label: 'Item' }, { key: 'qty', label: 'Qty', right: true, render: (x: any) => num(x.qty) }, { key: 'warehouse_name', label: 'Warehouse' }]} /></div>
        {d.recent_journals && <div className="panel glass"><h3>Recent journals</h3><Table name="journals" search={false} rows={d.recent_journals} cols={[{ key: 'journal_no', label: 'No.' }, { key: 'journal_date', label: 'Date' }, { key: 'description', label: 'Description' }, { key: 'total', label: 'Amount', right: true, render: (x: any) => money(x.total) }, { key: 'status', label: 'Status', render: (x: any) => <Badge v={x.status} /> }]} /></div>}
        <div className="panel glass"><h3>Not yet available</h3><p className="muted">These figures need modules that are not built yet, so they are not shown rather than estimated.</p><ul>{d.unavailable.map((u: string) => <li key={u}>{u}</li>)}</ul>
          {can('inventory.read') && <Link to="/inventory/alerts">View stock alerts →</Link>}</div>
      </div></>; }}</Load>;
}
