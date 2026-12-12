import { Link } from 'react-router-dom';
import { get, money, num, qs } from '../api';
import { useAuth } from '../auth';
import { Icon } from '../icons';
import { Badge, Card, Load, useLoad } from '../ui';

const MOVE_ICON: Record<string, string> = { OPENING: 'box', RECEIPT: 'inbox', RETURN_IN: 'inbox', ISSUE: 'outbox', TRANSFER_IN: 'truck', TRANSFER_OUT: 'truck', ADJUST_IN: 'sliders', ADJUST_OUT: 'sliders', DAMAGE: 'alert', SPOILAGE: 'alert', EXPIRED: 'clock' };
const greet = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };

export function Dashboard() {
  const { farmId, can, me } = useAuth();
  const r = useLoad(() => get('/dashboard' + qs({ farm_id: farmId })), [farmId]);
  const ps = useLoad(() => get('/production/summary'), []);
  const ts = useLoad(() => get('/trade/summary'), []);
  const pa = useLoad(() => get('/people-assets/summary'), []);
  const scope = farmId ? me?.farms.find(f => f.id === farmId)?.name : 'all your farms';
  const first = (me?.user.name || '').split(/\s+/)[0];
  const quick = [
    { to: '/inventory/receive', label: 'Receive stock', icon: 'inbox', ok: can('inventory.receive') },
    { to: '/inventory/issue', label: 'Issue to a farm', icon: 'outbox', ok: can('inventory.issue') },
    { to: '/accounting/vouchers', label: 'Record payment', icon: 'ledger', ok: can('accounting.voucher') },
    { to: '/inventory/stocktake', label: 'Count stock', icon: 'check', ok: can('inventory.adjust') },
    { to: '/accounting/reports', label: 'Financial reports', icon: 'chart', ok: can('reports.read') && can('accounting.read') },
  ].filter(q => q.ok);
  return <>
    <div className="hello"><div><h2>{greet()}{first ? `, ${first}` : ''}</h2>
      <p>{new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} · Showing {scope}</p></div></div>
    {quick.length > 0 && <div className="quick">{quick.map(q => <Link key={q.to} to={q.to}><span className="fi"><Icon name={q.icon} size={18} /></span>{q.label}</Link>)}</div>}
    <Load r={r}>{d => {
      const f = d.finance; const max = f ? Math.max(1, ...f.monthly.flatMap((m: any) => [m.income, m.expenses])) : 1;
      const attention = [
        { n: d.low_stock_items, label: 'items at or below reorder level', icon: 'box', kind: 'warn', to: '/inventory/alerts', perm: 'inventory.read' },
        { n: d.expiring_batches_30d, label: 'batches expire within 30 days', icon: 'clock', kind: 'warn', to: '/inventory/batches', perm: 'inventory.read' },
        { n: d.expired_batches_on_hand, label: 'expired batches still in stock', icon: 'alert', kind: 'bad', to: '/inventory/batches', perm: 'inventory.read' },
        { n: d.pending_approvals, label: 'adjustments or transfers waiting for approval', icon: 'check', kind: 'warn', to: '/inventory/adjustments', perm: 'inventory.read' },
        { n: ps.data?.vet?.overdue_vaccinations || 0, label: 'vaccinations overdue', icon: 'vet', kind: 'bad', to: '/vet/vaccinations', perm: 'vet.read' },
        { n: ps.data?.vet?.open_cases || 0, label: 'open animal health cases', icon: 'vet', kind: 'warn', to: '/vet/cases', perm: 'vet.read' },
        { n: ts.data?.procurement?.to_approve || 0, label: 'requisitions or purchase orders to approve', icon: 'truck', kind: 'warn', to: '/procurement/orders', perm: 'procurement.approve' },
        { n: ts.data?.sales?.overdue || 0, label: 'customer invoices overdue', icon: 'cedi', kind: 'bad', to: '/sales/invoices', perm: 'sales.read' },
        { n: ts.data?.sales?.to_dispatch || 0, label: 'sales orders waiting to be dispatched', icon: 'cart', kind: 'warn', to: '/sales/orders', perm: 'sales.read' },
        { n: ts.data?.procurement?.overdue || 0, label: 'supplier bills overdue', icon: 'ledger', kind: 'bad', to: '/procurement/bills', perm: 'procurement.read' },
        { n: pa.data?.people?.leave_pending || 0, label: 'leave requests to decide', icon: 'people', kind: 'warn', to: '/hr/leave', perm: 'hr.approve' },
        { n: pa.data?.payroll?.to_approve || 0, label: 'payroll runs waiting for approval', icon: 'wallet', kind: 'warn', to: '/payroll/runs', perm: 'payroll.approve' },
        { n: pa.data?.equipment?.service_due || 0, label: 'machine services due', icon: 'gear', kind: 'warn', to: '/equipment/maintenance', perm: 'equipment.read' },
        { n: pa.data?.equipment?.under_repair || 0, label: 'machines under repair', icon: 'gear', kind: 'bad', to: '/equipment/maintenance', perm: 'equipment.read' },
        { n: pa.data?.quality?.overdue_ncrs || 0, label: 'quality NCRs past their due date', icon: 'check', kind: 'bad', to: '/quality/ncrs', perm: 'quality.read' },
      ].filter(a => a.n > 0 && can(a.perm));
      return <>
        <div className="cards">
          <Card icon="farm" l="Active farms" v={d.farms} n={`${d.locations} active locations`} />
          <Card icon="box" l="Stock value" v={money(d.inventory_value)} n="Company valuation method" kind="good" />
          {f && <><Card icon="cedi" l="Revenue this year" v={money(f.revenue_ytd)} n={`${money(f.revenue_mtd)} this month`} kind="good" />
            <Card icon="wallet" l="Spending this year" v={money(f.expenditure_ytd)} n={`${money(f.expenditure_mtd)} this month`} kind="warn" />
            <Card icon="chart" l="Net result this year" v={money(f.net_result_ytd)} kind={f.net_result_ytd >= 0 ? 'good' : 'bad'} />
            <Card icon="ledger" l="Cash and bank" v={money(f.cash_and_bank)} /></>}
          {!f && <><Card icon="alert" l="Low-stock items" v={d.low_stock_items} kind={d.low_stock_items ? 'warn' : 'good'} />
            <Card icon="clock" l="Expiring in 30 days" v={d.expiring_batches_30d} kind={d.expiring_batches_30d ? 'warn' : 'good'} /></>}
        </div>
        {[ps.data, ts.data, pa.data].some(x => x && Object.keys(x).length > 0) && <div className="quick prod">
          {ps.data?.crops && <Link to="/crops/cycles"><span className="fi"><Icon name="crop" size={18} /></span><span><b>{num(ps.data.crops.area_ha, 1)} ha</b><small>{ps.data.crops.open_cycles} crop cycles in the ground</small></span></Link>}
          {ps.data?.poultry && <Link to="/poultry/flocks"><span className="fi"><Icon name="poultry" size={18} /></span><span><b>{num(ps.data.poultry.birds, 0)} birds</b><small>{ps.data.poultry.active_flocks} flocks · {num(ps.data.poultry.eggs_7d, 0)} eggs this week</small></span></Link>}
          {ps.data?.livestock && <Link to="/livestock/animals"><span className="fi"><Icon name="livestock" size={18} /></span><span><b>{num(ps.data.livestock.animals, 0)} animals</b><small>{ps.data.livestock.females} female</small></span></Link>}
          {ts.data?.sales && <Link to="/sales/invoices"><span className="fi"><Icon name="cart" size={18} /></span><span><b>{money(ts.data.sales.receivable)}</b><small>customers owe · {money(ts.data.sales.month_sales)} sold this month</small></span></Link>}
          {ts.data?.procurement && <Link to="/procurement/bills"><span className="fi"><Icon name="truck" size={18} /></span><span><b>{money(ts.data.procurement.payable)}</b><small>owed to suppliers · {ts.data.procurement.to_receive} orders to receive</small></span></Link>}
          {pa.data?.people && <Link to="/hr/attendance"><span className="fi"><Icon name="people" size={18} /></span><span><b>{pa.data.people.active} staff</b><small>{pa.data.people.present_today} at work today · {pa.data.people.on_leave} on leave</small></span></Link>}
          {pa.data?.equipment && <Link to="/equipment/assets"><span className="fi"><Icon name="gear" size={18} /></span><span><b>{pa.data.equipment.total} machines</b><small>{pa.data.equipment.service_due} services due · {pa.data.equipment.open_work} open work orders</small></span></Link>}
          {pa.data?.quality && <Link to="/quality/ncrs"><span className="fi"><Icon name="check" size={18} /></span><span><b>{pa.data.quality.open_ncrs} open NCRs</b><small>{pa.data.quality.last_score != null ? `average inspection score ${pa.data.quality.last_score}%` : 'no inspections in 30 days'}</small></span></Link>}
          {ps.data?.vet && <Link to="/vet/cases"><span className="fi"><Icon name="vet" size={18} /></span><span><b>{ps.data.vet.open_cases} open cases</b><small>{ps.data.vet.overdue_vaccinations} vaccinations overdue · {ps.data.vet.on_withdrawal} on withdrawal</small></span></Link>}
        </div>}
        <div className="grid2">
          <div className="panel"><h3><Icon name="alert" size={18} />Needs attention</h3>
            {attention.length ? <ul className="attn">{attention.map(a => <li key={a.label}><span className={`dot ${a.kind}`}><Icon name={a.icon} size={18} /></span>
              <div><b>{num(a.n)}</b><small>{a.label}</small></div><Link to={a.to}>Review <Icon name="arrow" size={14} className="inline" /></Link></li>)}</ul>
              : <ul className="attn"><li><span className="dot ok"><Icon name="check" size={18} /></span><div><b>All clear</b><small>No low stock, expiring batches or pending approvals.</small></div></li></ul>}
          </div>
          {f && <div className="panel"><h3><Icon name="chart" size={18} />Income and spending — last 6 months</h3>
            <div className="chart" role="img" aria-label="Bar chart of monthly income and spending">{f.monthly.map((m: any) => <div className="col" key={m.month}><div className="bars">
              <div className="b i" style={{ height: `${(m.income / max) * 100}%` }} title={`Income ${money(m.income)}`} /><div className="b e" style={{ height: `${(m.expenses / max) * 100}%` }} title={`Spending ${money(m.expenses)}`} /></div></div>)}</div>
            <div className="chart-x">{f.monthly.map((m: any) => <small key={m.month}>{new Date(m.month + '-01T00:00:00').toLocaleDateString(undefined, { month: 'short' })}</small>)}</div>
            <div className="legend"><span><i style={{ background: 'var(--k-leaf)' }} />Income</span><span><i style={{ background: 'var(--k-harvest)' }} />Spending</span></div></div>}
          <div className="panel"><h3><Icon name="box" size={18} />Latest stock movements</h3>
            {d.recent_movements.length ? <ul className="feed">{d.recent_movements.map((m: any) => <li key={m.movement_no + m.item_name}><span className="fi"><Icon name={MOVE_ICON[m.type] || 'box'} size={17} /></span>
              <div><b>{m.item_name}</b><small>{m.type.replace(/_/g, ' ').toLowerCase()} · {m.warehouse_name} · {m.movement_date}</small></div><span className="amt">{num(m.qty)}</span></li>)}</ul>
              : <p className="muted">No stock movements yet.</p>}
            {can('inventory.read') && <p className="mt"><Link to="/inventory/ledger">Open the stock ledger</Link></p>}</div>
          {d.recent_journals && <div className="panel"><h3><Icon name="ledger" size={18} />Latest journals</h3>
            {d.recent_journals.length ? <ul className="feed">{d.recent_journals.map((j: any) => <li key={j.id}><span className="fi"><Icon name="cedi" size={17} /></span>
              <div><b>{j.description || j.journal_no}</b><small>{j.journal_no} · {j.journal_date}</small></div><span className="amt">{money(j.total)}<br /><Badge v={j.status} /></span></li>)}</ul>
              : <p className="muted">No journals yet.</p>}
            <p className="mt"><Link to="/accounting/journals">Open journals</Link></p></div>}
          {d.unavailable.length > 0 && <div className="panel span2"><h3><Icon name="spark" size={18} />Coming to Kayron Farms</h3>
            <p className="muted" style={{ marginTop: 0 }}>These figures need modules that are still being built, so they are left out rather than estimated.</p>
            <ul className="road">{d.unavailable.map((u: string) => <li key={u}>{u}</li>)}</ul></div>}
        </div></>;
    }}</Load></>;
}
