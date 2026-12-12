import { useMemo, useState } from 'react';
import { get, money, num, post, put, today } from '../api';
import { useAuth } from '../auth';
import { Icon } from '../icons';
import { Badge, Card, errMsg, Field, FormModal, Load, Modal, Table, Tabs, useLoad, useToast } from '../ui';

/* Equipment (R11) and quality (R12). */
const label = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');
const kindOf = (st: string) => (['IN_SERVICE', 'DONE', 'OK', 'PASS', 'CLOSED', 'GOOD'].includes(st) ? 'ok' : ['UNDER_REPAIR', 'DUE', 'FAIL', 'URGENT', 'CRITICAL', 'POOR', 'DISPOSED'].includes(st) ? 'bad' : 'warn');
const St = ({ v }: { v: string }) => <Badge v={v} kind={kindOf(v)} />;
const meterU = (u: string) => (u === 'HOURS' ? 'h' : u === 'KM' ? 'km' : '');
const lastMonth = () => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 7); };
const useStores = () => { const l = useLoad(() => get('/locations'), []); return useMemo(() => (l.data || []).filter((x: any) => ['WAREHOUSE', 'STORE'].includes(x.type) && x.active), [l.data]); };
const useItems = () => { const { can } = useAuth(); const r = useLoad(() => (can('inventory.read') ? get('/inventory/items') : Promise.resolve([])), []); return (r.data || []).filter((i: any) => i.active); };
const CATS = ['TRACTOR', 'VEHICLE', 'IMPLEMENT', 'PUMP', 'GENERATOR', 'BUILDING', 'IRRIGATION', 'PROCESSING', 'OTHER'];

// ============================ EQUIPMENT ============================
export function Equipment() {
  const { can, me } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/equipment/assets'), []); const [m, setM] = useState<any>(null); const [open, setOpen] = useState<number | null>(null);
  const locs = useLoad(() => get('/locations'), []); const farms = me?.farms || [];
  const fields: Field[] = [{ name: 'name', label: 'Name', required: true }, { name: 'farm_id', label: 'Farm', type: 'select', required: true, options: farms.map(f => ({ value: f.id, label: f.name })) },
    { name: 'category', label: 'Type', type: 'select', required: true, options: CATS.map(c => ({ value: c, label: label(c) })) }, { name: 'location_id', label: 'Kept at', type: 'select', options: (locs.data || []).map((l: any) => ({ value: l.id, label: `${l.farm_name} — ${l.name}` })) },
    { name: 'make', label: 'Make' }, { name: 'model', label: 'Model' }, { name: 'serial_no', label: 'Serial / chassis no.' }, { name: 'registration_no', label: 'Registration no.' },
    { name: 'meter_unit', label: 'Meter', type: 'select', required: true, options: [{ value: 'NONE', label: 'None' }, { value: 'HOURS', label: 'Hour meter' }, { value: 'KM', label: 'Odometer (km)' }] }, { name: 'meter_reading', label: 'Current reading', type: 'number' },
    { name: 'condition', label: 'Condition', type: 'select', required: true, options: ['GOOD', 'FAIR', 'POOR'].map(c => ({ value: c, label: label(c) })) },
    { name: 'purchase_date', label: 'Bought on', type: 'date' }, { name: 'cost', label: 'Cost (GH₵)', type: 'number' }, { name: 'residual_value', label: 'Expected value at end of life (GH₵)', type: 'number' },
    { name: 'useful_life_months', label: 'Useful life (months)', type: 'number', nullable: true, hint: 'Needed for monthly depreciation' }, { name: 'notes', label: 'Notes', type: 'textarea' }];
  return <>
    <Load r={r}>{rows => { const act = rows.filter((x: any) => x.status !== 'DISPOSED'); return <div className="cards">
      <Card icon="gear" l="Machines and equipment" v={act.length} n={`${act.filter((x: any) => x.status === 'IN_SERVICE').length} working`} kind="good" />
      <Card icon="alert" l="Under repair" v={act.filter((x: any) => x.status === 'UNDER_REPAIR').length} kind={act.some((x: any) => x.status === 'UNDER_REPAIR') ? 'bad' : 'good'} />
      <Card icon="clock" l="Services due" v={act.reduce((a: number, x: any) => a + x.due, 0)} n={`${act.reduce((a: number, x: any) => a + x.due_soon, 0)} due soon`} kind={act.some((x: any) => x.due) ? 'warn' : 'good'} />
      <Card icon="cedi" l="Book value" v={money(act.reduce((a: number, x: any) => a + x.book_value, 0))} n="Cost less depreciation" /></div>; }}</Load>
    <div className="bar"><span style={{ flex: 1 }} />{can('equipment.write') && <button className="btn primary" onClick={() => setM({})}><Icon name="plus" size={18} />Add equipment</button>}</div>
    <Load r={r}>{rows => <Table name="equipment" rows={rows} cols={[{ key: 'asset_no', label: 'No.' }, { key: 'name', label: 'Equipment', render: (x: any) => <button className="link" onClick={() => setOpen(x.id)}>{x.name}</button>, csv: (x: any) => x.name },
      { key: 'category', label: 'Type', render: (x: any) => label(x.category) }, { key: 'farm_name', label: 'Farm' }, { key: 'registration_no', label: 'Reg. no.' },
      { key: 'meter_reading', label: 'Meter', right: true, render: (x: any) => (x.meter_unit === 'NONE' ? '—' : `${num(x.meter_reading)} ${meterU(x.meter_unit)}`) },
      { key: 'due', label: 'Service', render: (x: any) => (x.due ? <Badge v={`${x.due} due`} kind="bad" /> : x.due_soon ? <Badge v="Due soon" kind="warn" /> : <span className="muted">OK</span>), csv: (x: any) => x.due },
      { key: 'running_cost', label: 'Fuel and parts', right: true, render: (x: any) => money(x.running_cost) }, { key: 'book_value', label: 'Book value', right: true, render: (x: any) => money(x.book_value) },
      { key: 'condition', label: 'Condition', render: (x: any) => <St v={x.condition} /> }, { key: 'status', label: 'Status', render: (x: any) => <St v={x.status} /> }]} />}</Load>
    {m && <FormModal title={m.id ? `Edit ${m.name}` : 'Add equipment'} fields={fields} onClose={() => setM(null)}
      initial={m.id ? m : { farm_id: farms.length === 1 ? farms[0].id : '', category: 'TRACTOR', meter_unit: 'NONE', meter_reading: 0, condition: 'GOOD', cost: 0, residual_value: 0 }}
      onSubmit={async v => { const b = { ...v, cost: v.cost ?? 0, residual_value: v.residual_value ?? 0, meter_reading: v.meter_reading ?? 0 }; if (m.id) await put('/equipment/assets/' + m.id, b); else await post('/equipment/assets', b); toast('Saved'); r.reload(); }} />}
    {open && <AssetDetail id={open} onClose={() => { setOpen(null); r.reload(); }} onEdit={(a: any) => { setOpen(null); setM(a); }} />}
  </>;
}
function AssetDetail({ id, onClose, onEdit }: { id: number; onClose: () => void; onEdit: (a: any) => void }) {
  const { can } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/equipment/assets/' + id), [id]); const [m, setM] = useState(''); const [tab, setTab] = useState('plans');
  const stores = useStores(); const items = useItems();
  return <Modal title="Equipment" onClose={onClose}><Load r={r}>{a => <>
    <div className="detail-h"><span className="fi"><Icon name="gear" /></span><div><h3>{a.name}</h3><small className="muted">{a.asset_no} · {label(a.category)} · {a.farm_name}{a.make ? ` · ${a.make} ${a.model || ''}` : ''}{a.registration_no ? ` · ${a.registration_no}` : ''}</small></div><St v={a.status} /></div>
    <div className="stats wide"><div className="stat"><small>Meter</small><b>{a.meter_unit === 'NONE' ? '—' : `${num(a.meter_reading)} ${meterU(a.meter_unit)}`}</b></div><div className="stat"><small>Fuel and parts used</small><b>{money(a.running_cost)}</b></div>
      <div className="stat"><small>Cost</small><b>{money(a.cost)}</b></div><div className="stat"><small>Book value</small><b>{money(a.book_value)}</b></div></div>
    {can('equipment.write') && a.status !== 'DISPOSED' && <div className="row mt"><button className="btn sm primary" onClick={() => setM('wo')}>Report a fault / new work order</button>
      {can('inventory.issue') && <button className="btn sm" onClick={() => setM('fuel')}>Record fuel</button>}<button className="btn sm" onClick={() => setM('plan')}>Add service schedule</button>
      <button className="btn sm" onClick={() => onEdit(a)}>Edit</button><button className="btn sm" onClick={() => setM('status')}>Change status</button></div>}
    <div className="mt"><Tabs tabs={[['plans', 'Service schedule'], ['wo', 'Work orders'], ['fuel', 'Fuel'], ['dep', 'Depreciation']]} cur={tab} set={setTab} /></div>
    {tab === 'plans' && <Table name="plans" search={false} rows={a.plans} empty="No service schedule yet." cols={[{ key: 'task', label: 'Service' }, { key: 'every', label: 'Every', render: (p: any) => [p.every_days ? `${p.every_days} days` : '', p.every_meter ? `${num(p.every_meter)} ${meterU(a.meter_unit)}` : ''].filter(Boolean).join(' or ') },
      { key: 'last', label: 'Last done', render: (p: any) => [p.last_done_date, p.last_done_meter != null && a.meter_unit !== 'NONE' ? `${num(p.last_done_meter)} ${meterU(a.meter_unit)}` : ''].filter(Boolean).join(' · ') || '—' },
      { key: 'next', label: 'Next due', render: (p: any) => [p.next_date, p.next_meter != null ? `${num(p.next_meter)} ${meterU(a.meter_unit)}` : ''].filter(Boolean).join(' or ') }, { key: 'state', label: '', render: (p: any) => <St v={p.state} /> },
      ...(can('equipment.write') ? [{ key: 'x', label: '', render: (p: any) => <button className="btn sm" onClick={async () => { await post(`/equipment/plans/${p.id}/deactivate`, {}); r.reload(); }}>Remove</button> }] : [])]} />}
    {tab === 'wo' && <Table name="work-orders" search={false} rows={a.work_orders} empty="No work orders." cols={[{ key: 'wo_no', label: 'No.' }, { key: 'reported_date', label: 'Reported' }, { key: 'type', label: 'Type', render: (x: any) => label(x.type) }, { key: 'description', label: 'Problem / task' },
      { key: 'work_done', label: 'Work done' }, { key: 'total_cost', label: 'Cost', right: true, render: (x: any) => money(x.total_cost) }, { key: 'status', label: 'Status', render: (x: any) => <St v={x.status} /> }]} />}
    {tab === 'fuel' && <Table name="fuel" search={false} rows={a.fuel} empty="No fuel recorded." cols={[{ key: 'log_date', label: 'Date' }, { key: 'litres', label: 'Litres', right: true, render: (x: any) => num(x.litres) },
      { key: 'meter_reading', label: 'Meter', right: true, render: (x: any) => (x.meter_reading == null ? '' : num(x.meter_reading)) }, { key: 'operator', label: 'Operator' }, { key: 'value', label: 'Cost', right: true, render: (x: any) => money(x.value) }]} />}
    {tab === 'dep' && <Table name="depreciation" search={false} rows={a.depreciation} empty={a.useful_life_months ? 'Not depreciated yet.' : 'Add a purchase date, cost and useful life to depreciate this.'} cols={[{ key: 'period', label: 'Month' }, { key: 'amount', label: 'Depreciation', right: true, render: (x: any) => money(x.amount) }]} />}
    {m === 'wo' && <FormModal title={`Work order — ${a.name}`} submitLabel="Create work order" onClose={() => setM('')} initial={{ type: 'BREAKDOWN', priority: 'NORMAL', reported_date: today() }}
      fields={[{ name: 'type', label: 'Type', type: 'select', required: true, options: [{ value: 'BREAKDOWN', label: 'Breakdown / repair' }, { value: 'PREVENTIVE', label: 'Scheduled service' }, { value: 'INSPECTION', label: 'Inspection' }] },
        ...(a.plans.length ? [{ name: 'plan_id', label: 'For service schedule', type: 'select', options: a.plans.map((p: any) => ({ value: p.id, label: p.task })) } as Field] : []),
        { name: 'priority', label: 'Priority', type: 'select', required: true, options: ['LOW', 'NORMAL', 'HIGH', 'URGENT'].map(x => ({ value: x, label: label(x) })) }, { name: 'reported_date', label: 'Date', type: 'date', required: true },
        { name: 'assigned_to', label: 'Mechanic / workshop' }, { name: 'description', label: 'What is wrong / what to do', type: 'textarea', required: true }]}
      onSubmit={async v => { const o = await post('/equipment/work-orders', { ...v, asset_id: a.id }); toast(`${o.wo_no} created`); r.reload(); }} />}
    {m === 'fuel' && <FormModal title={`Fuel — ${a.name}`} submitLabel="Issue fuel" onClose={() => setM('')} initial={{ log_date: today(), warehouse_id: stores.find((s: any) => s.farm_id === a.farm_id)?.id ?? '', item_id: items.find((i: any) => i.category === 'FUEL')?.id ?? '' }}
      fields={[{ name: 'warehouse_id', label: 'From store', type: 'select', required: true, options: stores.filter((s: any) => s.farm_id === a.farm_id).map((s: any) => ({ value: s.id, label: s.name })) },
        { name: 'item_id', label: 'Fuel', type: 'select', required: true, options: items.filter((i: any) => i.category === 'FUEL').map((i: any) => ({ value: i.id, label: i.name })) }, { name: 'litres', label: 'Litres', type: 'number', required: true },
        { name: 'log_date', label: 'Date', type: 'date', required: true }, ...(a.meter_unit !== 'NONE' ? [{ name: 'meter_reading', label: `Meter now (${meterU(a.meter_unit)})`, type: 'number', nullable: true } as Field] : []), { name: 'operator', label: 'Operator / driver' }]}
      onSubmit={async v => { const o = await post(`/equipment/assets/${a.id}/fuel`, v); toast(`Fuel recorded — ${money(o.value)} taken from stock`); r.reload(); }} />}
    {m === 'plan' && <FormModal title={`Service schedule — ${a.name}`} onClose={() => setM('')} fields={[{ name: 'task', label: 'Service', required: true, full: true }, { name: 'every_days', label: 'Every (days)', type: 'number', nullable: true },
      ...(a.meter_unit !== 'NONE' ? [{ name: 'every_meter', label: `Every (${meterU(a.meter_unit)})`, type: 'number', nullable: true } as Field, { name: 'last_done_meter', label: `Last done at (${meterU(a.meter_unit)})`, type: 'number', nullable: true } as Field] : []),
      { name: 'last_done_date', label: 'Last done on', type: 'date' }]} onSubmit={async v => { await post(`/equipment/assets/${a.id}/plans`, v); toast('Schedule added'); r.reload(); }} />}
    {m === 'status' && <FormModal title={`Status — ${a.name}`} onClose={() => setM('')} initial={{ status: a.status, date: today() }} fields={[{ name: 'status', label: 'Status', type: 'select', required: true, options: ['IN_SERVICE', 'UNDER_REPAIR', 'IDLE', 'DISPOSED'].map(x => ({ value: x, label: label(x) })) },
      { name: 'date', label: 'Date', type: 'date' }, { name: 'note', label: 'Note (required when disposing)', full: true }]} onSubmit={async v => { await post(`/equipment/assets/${a.id}/status`, v); toast('Status updated'); r.reload(); }} />}
  </>}</Load></Modal>;
}
export function Maintenance() {
  const { can } = useAuth(); const toast = useToast(); const [tab, setTab] = useState('wo'); const due = useLoad(() => get('/equipment/due'), []); const wo = useLoad(() => get('/equipment/work-orders'), []);
  const fuel = useLoad(() => get('/equipment/fuel'), []); const dep = useLoad(() => get('/equipment/depreciation'), []); const stores = useStores(); const items = useItems(); const [m, setM] = useState<any>(null);
  const reload = () => { due.reload(); wo.reload(); };
  return <><div className="bar"><Tabs tabs={[['wo', 'Work orders'], ['due', 'Services due'], ['fuel', 'Fuel log'], ['dep', 'Depreciation']]} cur={tab} set={setTab} /></div>
    {tab === 'wo' && <Load r={wo}>{rows => <Table name="work-orders" rows={rows} cols={[{ key: 'wo_no', label: 'No.' }, { key: 'reported_date', label: 'Reported' }, { key: 'asset_name', label: 'Equipment' }, { key: 'farm_name', label: 'Farm' },
      { key: 'type', label: 'Type', render: (x: any) => label(x.type) }, { key: 'description', label: 'Problem / task' }, { key: 'priority', label: 'Priority', render: (x: any) => <St v={x.priority} /> }, { key: 'assigned_to', label: 'Mechanic' },
      { key: 'total_cost', label: 'Cost', right: true, render: (x: any) => money(x.total_cost) }, { key: 'status', label: 'Status', render: (x: any) => <St v={x.status} /> },
      ...(can('equipment.write') ? [{ key: 'a', label: '', render: (x: any) => ['OPEN', 'IN_PROGRESS'].includes(x.status) ? <span className="row">
        {x.status === 'OPEN' && <button className="btn sm" onClick={async () => { await post(`/equipment/work-orders/${x.id}/start`, {}); wo.reload(); }}>Start</button>}
        {can('inventory.issue') && <button className="btn sm" onClick={() => setM({ k: 'parts', x })}>Use parts</button>}<button className="btn sm primary" onClick={() => setM({ k: 'done', x })}>Complete</button></span> : null }] : [])]} />}</Load>}
    {tab === 'due' && <Load r={due}>{rows => <Table name="services-due" rows={rows} empty="No service schedules yet. Open a machine and add one." cols={[{ key: 'asset_name', label: 'Equipment' }, { key: 'farm_name', label: 'Farm' }, { key: 'task', label: 'Service' },
      { key: 'next', label: 'Due', render: (p: any) => [p.next_date, p.next_meter != null ? `${num(p.next_meter)} ${meterU(p.meter_unit)} (now ${num(p.meter_reading)})` : ''].filter(Boolean).join(' or ') },
      { key: 'state', label: '', render: (p: any) => <St v={p.state} /> }, { key: 'a', label: '', render: (p: any) => p.open_wo ? <span className="muted">{p.open_wo} open</span> : can('equipment.write') && p.state !== 'OK' ? <button className="btn sm primary"
        onClick={async () => { try { const o = await post('/equipment/work-orders', { asset_id: p.asset_id, plan_id: p.id, type: 'PREVENTIVE', reported_date: today(), description: p.task }); toast(`${o.wo_no} created`); reload(); } catch (e) { toast(errMsg(e), 'err'); } }}>Create work order</button> : null }]} />}</Load>}
    {tab === 'fuel' && <Load r={fuel}>{rows => <Table name="fuel-log" rows={rows} cols={[{ key: 'log_date', label: 'Date' }, { key: 'asset_name', label: 'Equipment' }, { key: 'litres', label: 'Litres', right: true, render: (x: any) => num(x.litres) },
      { key: 'meter_reading', label: 'Meter', right: true, render: (x: any) => (x.meter_reading == null ? '' : `${num(x.meter_reading)} ${meterU(x.meter_unit)}`) }, { key: 'usage', label: 'Consumption', render: (x: any) => (x.usage == null ? '' : `${num(x.usage, 2)} ${x.usage_unit}`) },
      { key: 'operator', label: 'Operator' }, { key: 'value', label: 'Cost', right: true, render: (x: any) => money(x.value) }]} />}</Load>}
    {tab === 'dep' && <>{can('equipment.depreciate') && <div className="row"><button className="btn primary sm" onClick={() => setM({ k: 'dep' })}>Run monthly depreciation</button></div>}
      <Load r={dep}>{rows => <div className="mt"><Table name="depreciation-runs" rows={rows} empty="Depreciation has not been run yet." cols={[{ key: 'period', label: 'Month' }, { key: 'assets', label: 'Machines', right: true }, { key: 'amount', label: 'Depreciation', right: true, render: (x: any) => money(x.amount) }, { key: 'created_by_name', label: 'Run by' }, { key: 'created_at', label: 'On' }]} /></div>}</Load></>}
    {m?.k === 'parts' && <FormModal title={`Parts for ${m.x.wo_no} — ${m.x.asset_name}`} submitLabel="Take from store" onClose={() => setM(null)} initial={{ date: today() }}
      fields={[{ name: 'warehouse_id', label: 'Store', type: 'select', required: true, options: stores.filter((s: any) => s.farm_id === m.x.farm_id).map((s: any) => ({ value: s.id, label: s.name })) },
        { name: 'item_id', label: 'Part / material', type: 'select', required: true, options: items.map((i: any) => ({ value: i.id, label: `${i.name} (${i.unit})` })) }, { name: 'qty', label: 'Quantity', type: 'number', required: true }, { name: 'date', label: 'Date', type: 'date', required: true }]}
      onSubmit={async v => { const o = await post(`/equipment/work-orders/${m.x.id}/parts`, v); toast(`Parts worth ${money(o.value)} charged to ${m.x.wo_no}`); wo.reload(); }} />}
    {m?.k === 'done' && <FormModal title={`Complete ${m.x.wo_no} — ${m.x.asset_name}`} submitLabel="Complete" onClose={() => setM(null)} initial={{ completed_date: today(), outside_cost: 0 }}
      fields={[{ name: 'completed_date', label: 'Completed on', type: 'date', required: true }, ...(m.x.meter_unit !== 'NONE' ? [{ name: 'meter_at_completion', label: `Meter now (${meterU(m.x.meter_unit)})`, type: 'number', nullable: true } as Field] : []),
        { name: 'downtime_hours', label: 'Hours out of use', type: 'number', nullable: true }, { name: 'outside_cost', label: 'Mechanic / workshop charge (GH₵)', type: 'number' },
        { name: 'outside_account_code', label: 'Paid by', type: 'select', options: [{ value: '1000', label: 'Cash' }, { value: '1020', label: 'Mobile money' }, { value: '1010', label: 'Bank' }, { value: '2200', label: 'Not paid yet (owed)' }] },
        { name: 'outside_reference', label: 'Receipt / reference' }, { name: 'asset_condition', label: 'Condition now', type: 'select', options: ['GOOD', 'FAIR', 'POOR'].map(c => ({ value: c, label: label(c) })) },
        { name: 'work_done', label: 'Work done', type: 'textarea', required: true }]}
      onSubmit={async v => { await post(`/equipment/work-orders/${m.x.id}/complete`, { ...v, outside_cost: v.outside_cost ?? 0 }); toast('Work order completed'); reload(); }} />}
    {m?.k === 'dep' && <FormModal title="Run monthly depreciation" submitLabel="Run and post" onClose={() => setM(null)} initial={{ period: lastMonth() }} fields={[{ name: 'period', label: 'Month (YYYY-MM)', required: true, hint: 'Straight-line, for every machine with a cost, purchase date and useful life. Each month can only be run once.' }]}
      onSubmit={async v => { const o = await post('/equipment/depreciation', v); toast(`Depreciation of ${money(o.amount)} posted`); dep.reload(); }} />}
  </>;
}

// ============================ QUALITY ============================
export function Inspections() {
  const { can, me } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/quality/inspections'), []); const cl = useLoad(() => get('/quality/checklists'), []); const [m, setM] = useState<any>(null); const [view, setView] = useState<any>(null);
  return <>
    <Load r={r}>{rows => { const recent = rows.filter((x: any) => x.insp_date >= new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10)); return <div className="cards">
      <Card icon="check" l="Inspections (30 days)" v={recent.length} n={`${recent.filter((x: any) => x.result === 'FAIL').length} failed`} kind={recent.some((x: any) => x.result === 'FAIL') ? 'warn' : 'good'} />
      <Card icon="chart" l="Average score" v={recent.length ? `${num(recent.reduce((a: number, x: any) => a + x.score, 0) / recent.length, 1)}%` : '—'} kind="good" /></div>; }}</Load>
    <div className="bar"><span style={{ flex: 1 }} />{can('quality.write') && <button className="btn primary" onClick={() => setM({ k: 'pick' })}><Icon name="plus" size={18} />New inspection</button>}</div>
    <Load r={r}>{rows => <Table name="inspections" rows={rows} cols={[{ key: 'insp_no', label: 'No.', render: (x: any) => <button className="link" onClick={() => setView(x)}>{x.insp_no}</button>, csv: (x: any) => x.insp_no }, { key: 'insp_date', label: 'Date' },
      { key: 'checklist_name', label: 'Checklist' }, { key: 'subject', label: 'What / where' }, { key: 'farm_name', label: 'Farm' }, { key: 'score', label: 'Score', right: true, render: (x: any) => `${num(x.score, 1)}%` },
      { key: 'result', label: 'Result', render: (x: any) => <St v={x.result} /> }, { key: 'ncrs', label: 'NCRs', right: true }, { key: 'inspector_name', label: 'Inspector' }]} />}</Load>
    {m?.k === 'pick' && <FormModal title="New inspection" submitLabel="Start" onClose={() => setM(null)} initial={{ farm_id: (me?.farms || []).length === 1 ? me!.farms[0].id : '' }}
      fields={[{ name: 'checklist_id', label: 'Checklist', type: 'select', required: true, options: (cl.data || []).filter((c: any) => c.active).map((c: any) => ({ value: c.id, label: `${c.name} (${label(c.area)})` })) },
        { name: 'farm_id', label: 'Farm', type: 'select', required: true, options: (me?.farms || []).map(f => ({ value: f.id, label: f.name })) }, { name: 'subject', label: 'What / where (e.g. Layer house 1)' }]}
      onSubmit={async v => { setM({ k: 'do', ...v, c: (cl.data || []).find((c: any) => c.id === v.checklist_id) }); throw Object.assign(new Error(''), { keepOpen: true }); }} />}
    {m?.k === 'do' && <DoInspection m={m} onClose={() => setM(null)} onDone={(o: any) => { toast(o.result === 'PASS' ? `Passed — ${o.score}%` : `Failed — ${o.score}%. ${o.ncrs.length} NCR(s) raised: ${o.ncrs.join(', ')}`); r.reload(); }} />}
    {view && <Modal title={`${view.insp_no} — ${view.checklist_name}`} onClose={() => setView(null)}>
      <p className="muted">{view.farm_name}{view.subject ? ` · ${view.subject}` : ''} · {view.insp_date} · {view.inspector_name} · score {num(view.score, 1)}%</p>
      <ul className="checklist">{view.answers.map((a: any, i: number) => <li key={i} className={a.ok ? 'ok' : 'bad'}><Icon name={a.ok ? 'check' : 'alert'} size={16} /><span>{a.q}{a.note && <small>{a.note}</small>}</span></li>)}</ul>
      {view.notes && <p>{view.notes}</p>}</Modal>}
  </>;
}
function DoInspection({ m, onClose, onDone }: { m: any; onClose: () => void; onDone: (o: any) => void }) {
  const toast = useToast(); const qs: string[] = m.c.items; const [ans, setAns] = useState(qs.map(q => ({ q, ok: null as boolean | null, note: '' }))); const [d, setD] = useState(today()); const [notes, setNotes] = useState(''); const [ncr, setNcr] = useState(true); const [busy, setBusy] = useState(false);
  const submit = async () => { if (ans.some(a => a.ok === null)) { toast('Answer every question.', 'err'); return; } setBusy(true);
    try { const o = await post('/quality/inspections', { farm_id: m.farm_id, checklist_id: m.checklist_id, subject: m.subject || null, insp_date: d, notes: notes || null, raise_ncrs: ncr, answers: ans.map(a => ({ q: a.q, ok: !!a.ok, note: a.note || null })) }); onDone(o); onClose(); }
    catch (e) { toast(errMsg(e), 'err'); } finally { setBusy(false); } };
  return <Modal title={m.c.name} onClose={onClose}>
    <div className="row"><label className="f">Date<input type="date" value={d} max={today()} onChange={e => setD(e.target.value)} /></label></div>
    <ol className="checklist do">{ans.map((a, i) => <li key={i}><span>{a.q}</span><div className="seg">
      <button type="button" className={a.ok === true ? 'on ok' : ''} onClick={() => setAns(ans.map((x, j) => (j === i ? { ...x, ok: true } : x)))}>Yes</button>
      <button type="button" className={a.ok === false ? 'on bad' : ''} onClick={() => setAns(ans.map((x, j) => (j === i ? { ...x, ok: false } : x)))}>No</button></div>
      {a.ok === false && <input placeholder="What did you find? (required)" value={a.note} onChange={e => setAns(ans.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)))} />}</li>)}</ol>
    <label className="f full">Notes<textarea rows={2} value={notes} onChange={e => setNotes(e.target.value)} /></label>
    <label className="f ck"><input type="checkbox" checked={ncr} onChange={e => setNcr(e.target.checked)} />Raise an NCR for each “No”</label>
    <div className="row mt"><button className="btn primary" disabled={busy} onClick={submit}>{busy ? 'Saving…' : 'Submit inspection'}</button><button className="btn" onClick={onClose}>Cancel</button></div></Modal>;
}
export function Ncrs() {
  const { can, me } = useAuth(); const toast = useToast(); const [st, setSt] = useState('open'); const r = useLoad(() => get('/quality/ncrs' + (st === 'open' ? '?open=1' : '')), [st]); const [m, setM] = useState<any>(null);
  const AREAS = ['CROP', 'POULTRY', 'LIVESTOCK', 'STORE', 'PACKHOUSE', 'BIOSECURITY', 'EQUIPMENT', 'OTHER'];
  return <><div className="bar"><Tabs tabs={[['open', 'Open'], ['all', 'All']]} cur={st} set={setSt} /><span style={{ flex: 1 }} />{can('quality.write') && <button className="btn primary" onClick={() => setM({ k: 'new' })}><Icon name="plus" size={18} />Raise NCR</button>}</div>
    <Load r={r}>{rows => rows.length ? rows.map((n: any) => <div className="panel" key={n.id}><div className="detail-h"><span className={`fi ${n.severity === 'CRITICAL' ? 'bad' : ''}`}><Icon name="alert" /></span><div><h3>{n.ncr_no} · {n.description}</h3>
      <small className="muted">{n.farm_name} · {label(n.area)} · raised {n.raised_date} by {n.raised_by_name}{n.insp_no ? ` from ${n.insp_no}` : ''}{n.owner ? ` · owner ${n.owner}` : ''}{n.due_date ? ` · due ${n.due_date}` : ''}</small></div>
      <span className="row"><St v={n.severity} />{n.overdue && <Badge v="Overdue" kind="bad" />}<St v={n.status} /></span></div>
      {n.corrective_action && <p className="mt"><b>Cause:</b> {n.root_cause}<br /><b>Action:</b> {n.corrective_action} <small className="muted">({n.action_date}, {n.action_by_name})</small></p>}
      {n.verification_note && <p className="muted">{n.status === 'CLOSED' ? `Verified by ${n.closed_by_name}: ` : ''}{n.verification_note}</p>}
      <div className="row">{n.status !== 'CLOSED' && can('quality.write') && <button className="btn sm" onClick={() => setM({ k: 'act', n })}>{n.status === 'ACTION_TAKEN' ? 'Update action' : 'Record corrective action'}</button>}
        {n.status === 'ACTION_TAKEN' && can('quality.close') && n.action_by !== me?.user.id && <button className="btn sm primary" onClick={() => setM({ k: 'close', n })}>Verify and close</button>}</div></div>)
      : <div className="panel empty"><span className="fi"><Icon name="check" /></span><div><b>No open NCRs</b><p className="muted">Non-conformances found in inspections, or raised by hand, show here until someone verifies the fix.</p></div></div>}</Load>
    {m?.k === 'new' && <FormModal title="Raise NCR" onClose={() => setM(null)} initial={{ raised_date: today(), severity: 'MINOR', farm_id: (me?.farms || []).length === 1 ? me!.farms[0].id : '' }}
      fields={[{ name: 'farm_id', label: 'Farm', type: 'select', required: true, options: (me?.farms || []).map(f => ({ value: f.id, label: f.name })) }, { name: 'area', label: 'Area', type: 'select', required: true, options: AREAS.map(a => ({ value: a, label: label(a) })) },
        { name: 'severity', label: 'Severity', type: 'select', required: true, options: [{ value: 'MINOR', label: 'Minor (fix within 7 days)' }, { value: 'MAJOR', label: 'Major (3 days)' }, { value: 'CRITICAL', label: 'Critical (1 day)' }] },
        { name: 'raised_date', label: 'Date', type: 'date', required: true }, { name: 'owner', label: 'Who will fix it' }, { name: 'due_date', label: 'Due (blank = by severity)', type: 'date' }, { name: 'description', label: 'What is wrong', type: 'textarea', required: true }]}
      onSubmit={async v => { const o = await post('/quality/ncrs', v); toast(`${o.ncr_no} raised`); r.reload(); }} />}
    {m?.k === 'act' && <FormModal title={`Corrective action — ${m.n.ncr_no}`} onClose={() => setM(null)} initial={{ action_date: today(), root_cause: m.n.root_cause || '', corrective_action: m.n.corrective_action || '', owner: m.n.owner || '' }}
      fields={[{ name: 'root_cause', label: 'Why did it happen?', type: 'textarea', required: true }, { name: 'corrective_action', label: 'What was done to fix it and stop it happening again?', type: 'textarea', required: true }, { name: 'action_date', label: 'Date', type: 'date', required: true }, { name: 'owner', label: 'Owner' }]}
      onSubmit={async v => { await post(`/quality/ncrs/${m.n.id}/action`, v); toast('Action recorded — waiting for verification'); r.reload(); }} />}
    {m?.k === 'close' && <FormModal title={`Verify ${m.n.ncr_no}`} submitLabel="Save" onClose={() => setM(null)} initial={{ effective: true }} fields={[{ name: 'effective', label: 'The fix worked — close the NCR', type: 'checkbox' }, { name: 'verification_note', label: 'What you checked', type: 'textarea', required: true }]}
      onSubmit={async v => { await post(`/quality/ncrs/${m.n.id}/close`, v); toast(v.effective ? 'NCR closed' : 'Re-opened — action not effective'); r.reload(); }} />}
  </>;
}
export function Checklists() {
  const { can } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/quality/checklists'), []); const [m, setM] = useState(false);
  return <><div className="bar"><span style={{ flex: 1 }} />{can('quality.close') && <button className="btn primary" onClick={() => setM(true)}><Icon name="plus" size={18} />New checklist</button>}</div>
    <Load r={r}>{rows => <div className="tiles">{rows.map((c: any) => <div className="tile" key={c.id}><b>{c.name}</b><small className="muted">{label(c.area)} · {c.items.length} questions{c.active ? '' : ' · inactive'}</small>
      <ul className="small-list">{c.items.slice(0, 4).map((q: string) => <li key={q}>{q}</li>)}{c.items.length > 4 && <li className="muted">…and {c.items.length - 4} more</li>}</ul>
      {can('quality.close') && <button className="btn sm" onClick={async () => { await post(`/quality/checklists/${c.id}/active`, { active: !c.active }); r.reload(); }}>{c.active ? 'Deactivate' : 'Activate'}</button>}</div>)}</div>}</Load>
    {m && <FormModal title="New checklist" onClose={() => setM(false)} initial={{ area: 'BIOSECURITY' }} fields={[{ name: 'name', label: 'Name', required: true }, { name: 'area', label: 'Area', type: 'select', required: true, options: ['CROP', 'POULTRY', 'LIVESTOCK', 'STORE', 'PACKHOUSE', 'BIOSECURITY', 'EQUIPMENT', 'OTHER'].map(a => ({ value: a, label: label(a) })) },
      { name: 'items', label: 'Questions — one per line, each answered Yes or No', type: 'textarea', required: true }]}
      onSubmit={async v => { await post('/quality/checklists', { ...v, items: String(v.items).split('\n').map(x => x.trim()).filter(Boolean) }); toast('Checklist saved'); r.reload(); }} />}
  </>;
}
