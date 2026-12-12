import { useMemo, useState } from 'react';
import { get, money, num, post, put, qs, today } from '../api';
import { useAuth } from '../auth';
import { Icon } from '../icons';
import { Badge, Card, Field, FormModal, Load, Modal, Table, Tabs, useLoad, useToast } from '../ui';

/* Crops (R2), Poultry (R3), Livestock (R4) and Animal health (R5) screens. */

const useRefs = (needStock = true) => {
  const { me, can } = useAuth();
  const items = useLoad(() => (needStock && can('inventory.read') ? get('/inventory/items') : Promise.resolve([])), []);
  const locs = useLoad(() => get('/locations'), []);
  return { farms: me?.farms || [], items: (items.data || []) as any[], locs: (locs.data || []) as any[] };
};
const farmOpts = (f: any[]) => f.map(x => ({ value: x.id, label: x.name }));
const locOpts = (locs: any[], farm: any, types: string[]) => locs.filter(l => types.includes(l.type) && l.active && (!farm || String(l.farm_id) === String(farm))).map(l => ({ value: l.id, label: `${l.farm_name} — ${l.name}` }));
const itemOpts = (items: any[], cats?: string[]) => items.filter(i => i.active && (!cats || cats.includes(i.category))).map(i => ({ value: i.id, label: `${i.sku} — ${i.name} (${i.unit})` }));
const label = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');
const opts = (xs: string[]) => xs.map(x => ({ value: x, label: label(x) }));
const pct = (v: number | null | undefined) => (v == null ? '—' : `${num(v, 1)}%`);
const Stat = ({ l, v }: { l: string; v: React.ReactNode }) => <div className="stat"><small>{l}</small><b>{v}</b></div>;
const Empty = ({ icon, title, children }: { icon: string; title: string; children?: React.ReactNode }) => <div className="panel empty"><span className="fi"><Icon name={icon} /></span><div><b>{title}</b><p className="muted">{children}</p></div></div>;
/** Issue stock to a production unit (feed, seed, fertiliser, medicine): the cost lands on that unit. */
function IssueModal({ title, url, farmId, cats, onDone, onClose }: { title: string; url: string; farmId: number; cats: string[]; onDone: () => void; onClose: () => void }) {
  const { items, locs } = useRefs(); const toast = useToast();
  return <FormModal title={title} submitLabel="Issue from stock" onClose={onClose} initial={{ movement_date: today() }} fields={[
    { name: 'warehouse_id', label: 'From store', type: 'select', required: true, options: locOpts(locs, farmId, ['WAREHOUSE', 'STORE']) },
    { name: 'item_id', label: 'Item', type: 'select', required: true, options: itemOpts(items, cats), full: true },
    { name: 'qty', label: 'Quantity', type: 'number', required: true }, { name: 'movement_date', label: 'Date', type: 'date', required: true }, { name: 'notes', label: 'Notes', full: true }]}
    onSubmit={async v => { const o = await post(url, v); toast(`Issued — ${money(o.value)} charged`); onDone(); }} />;
}

// ============================ CROPS ============================
export function CropCycles() {
  const { can, farmId } = useAuth(); const toast = useToast(); const [st, setSt] = useState('OPEN'); const [add, setAdd] = useState(false); const [open, setOpen] = useState<number | null>(null);
  const r = useLoad(() => get('/crops/cycles' + qs({ farm_id: farmId, status: st === 'ALL' ? undefined : st })), [farmId, st]);
  const fields = useLoad(() => get('/crops/fields'), []); const crops = useLoad(() => get('/crops/catalog'), []);
  const w = can('crops.write');
  return <>
    <div className="bar"><Tabs tabs={[['OPEN', 'In the ground'], ['CLOSED', 'Closed'], ['ALL', 'All']]} cur={st} set={setSt} /><span style={{ flex: 1 }} />
      {w && <button className="btn primary" onClick={() => setAdd(true)}><Icon name="plus" size={18} />New crop cycle</button>}</div>
    <Load r={r}>{rows => rows.length ? <div className="tiles">{rows.map((c: any) => <button key={c.id} className="tile" onClick={() => setOpen(c.id)}>
      <div className="tile-h"><span className="fi"><Icon name="crop" size={18} /></span><div><b>{c.crop_name}{c.variety ? ` · ${c.variety}` : ''}</b><small>{c.field_code} {c.field_name} · {c.farm_name}</small></div><Badge v={c.status} kind={c.status === 'CLOSED' ? 'ok' : c.status === 'FAILED' ? 'bad' : 'warn'} /></div>
      <div className="stats"><Stat l="Area" v={`${num(c.area_hectares, 2)} ha`} /><Stat l="Day" v={c.days_since_planting ?? '—'} /><Stat l="Cost" v={money(c.total_cost)} /><Stat l="Yield / ha" v={c.harvested_qty ? `${num(c.yield_per_ha, 1)} ${c.harvest_unit}` : '—'} /></div>
      <small className="muted">{c.cycle_no}{c.expected_harvest_date ? ` · harvest due ${c.expected_harvest_date}` : ''}</small></button>)}</div>
      : <Empty icon="crop" title="No crop cycles here yet">Register your fields and crops, then start a crop cycle to track inputs, field work, harvest and cost per hectare.</Empty>}</Load>
    {add && <FormModal title="New crop cycle" onClose={() => setAdd(false)} initial={{ status: 'PLANNED', planting_date: today() }} fields={[
      { name: 'field_id', label: 'Field', type: 'select', required: true, options: (fields.data || []).filter((f: any) => f.active).map((f: any) => ({ value: f.id, label: `${f.farm_name} — ${f.code} ${f.name} (${f.area_hectares} ha)` })), full: true },
      { name: 'crop_id', label: 'Crop', type: 'select', required: true, options: (crops.data || []).filter((c: any) => c.active).map((c: any) => ({ value: c.id, label: c.name + (c.variety ? ` (${c.variety})` : '') })) },
      { name: 'season', label: 'Season', hint: 'e.g. Major season 2026' }, { name: 'area_hectares', label: 'Area planted (ha)', type: 'number', required: true },
      { name: 'planting_date', label: 'Planting date', type: 'date' }, { name: 'expected_harvest_date', label: 'Expected harvest', type: 'date', hint: 'Blank = from the crop\'s days to maturity' },
      { name: 'target_yield_per_ha', label: 'Target yield per ha', type: 'number' }, { name: 'status', label: 'Status', type: 'select', required: true, options: opts(['PLANNED', 'ACTIVE']) },
      { name: 'notes', label: 'Notes', type: 'textarea' }]}
      onSubmit={async v => { const o = await post('/crops/cycles', v); toast(`Crop cycle ${o.cycle_no} created`); r.reload(); }} />}
    {open && <CycleDetail id={open} onClose={() => { setOpen(null); r.reload(); }} />}
  </>;
}
function CycleDetail({ id, onClose }: { id: number; onClose: () => void }) {
  const { can } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/crops/cycles/' + id), [id]); const [tab, setTab] = useState('work'); const [m, setM] = useState('');
  const { items, locs } = useRefs(); const fields = useLoad(() => get('/crops/fields'), []); const crops = useLoad(() => get('/crops/catalog'), []);
  return <Modal title="Crop cycle" onClose={onClose}><Load r={r}>{c => { const w = can('crops.write') && !['CLOSED', 'FAILED'].includes(c.status); return <>
    <div className="detail-h"><span className="fi"><Icon name="crop" /></span><div><h3>{c.crop_name}{c.variety ? ` · ${c.variety}` : ''}</h3><small className="muted">{c.cycle_no} · {c.field_code} {c.field_name} · {c.farm_name}{c.season ? ` · ${c.season}` : ''}</small></div><Badge v={c.status} /></div>
    <div className="stats wide"><Stat l="Area" v={`${num(c.area_hectares, 2)} ha`} /><Stat l="Planted" v={c.planting_date || '—'} /><Stat l="Harvest due" v={c.expected_harvest_date || '—'} />
      <Stat l="Inputs from stock" v={money(c.input_cost)} /><Stat l="Other costs" v={money(c.other_cost)} /><Stat l="Total cost" v={money(c.total_cost)} /><Stat l="Cost per ha" v={money(c.cost_per_ha)} />
      <Stat l="Harvested" v={`${num(c.harvested_qty)} ${c.harvest_unit}`} /><Stat l="Yield per ha" v={c.harvested_qty ? `${num(c.yield_per_ha, 1)}${c.target_yield_per_ha ? ` / ${num(c.target_yield_per_ha)}` : ''}` : '—'} />
      <Stat l={`Cost per ${c.harvest_unit}`} v={c.cost_per_unit != null ? money(c.cost_per_unit) : '—'} /><Stat l="Labour hours" v={num(c.labour_hours, 1)} /></div>
    <div className="row mt">{w && <><button className="btn primary sm" onClick={() => setM('act')}><Icon name="check" size={16} />Record field work</button>
      {can('inventory.issue') && <button className="btn sm" onClick={() => setM('input')}><Icon name="outbox" size={16} />Use seed or fertiliser</button>}
      <button className="btn sm" onClick={() => setM('harvest')}><Icon name="inbox" size={16} />Record harvest</button></>}
      {can('crops.write') && <button className="btn sm" onClick={() => setM('edit')}>Edit or close</button>}</div>
    <div className="mt"><Tabs tabs={[['work', `Field work (${c.activities.length})`], ['inputs', `Inputs (${c.inputs.length})`], ['harvests', `Harvests (${c.harvests.length})`]]} cur={tab} set={setTab} /></div>
    {tab === 'work' && <Table name="field-work" rows={c.activities} search={false} cols={[{ key: 'activity_date', label: 'Date' }, { key: 'type', label: 'Work', render: (x: any) => label(x.type) }, { key: 'description', label: 'Description' },
      { key: 'labour_hours', label: 'Hours', right: true }, { key: 'other_cost', label: 'Cost', right: true, render: (x: any) => money(x.other_cost) }, { key: 'findings', label: 'Findings' }, { key: 'user_name', label: 'By' }]} />}
    {tab === 'inputs' && <Table name="crop-inputs" rows={c.inputs} search={false} cols={[{ key: 'movement_date', label: 'Date' }, { key: 'item_name', label: 'Item' }, { key: 'qty', label: 'Qty', right: true, render: (x: any) => `${num(x.qty)} ${x.unit}` },
      { key: 'value', label: 'Cost', right: true, render: (x: any) => money(x.value) }, { key: 'warehouse_name', label: 'From' }, { key: 'movement_no', label: 'Movement' }]} />}
    {tab === 'harvests' && <Table name="harvests" rows={c.harvests} search={false} cols={[{ key: 'harvest_date', label: 'Date' }, { key: 'qty', label: 'Quantity', right: true, render: (x: any) => `${num(x.qty)} ${c.harvest_unit}` },
      { key: 'grade', label: 'Grade' }, { key: 'moisture_pct', label: 'Moisture %', right: true }, { key: 'warehouse_name', label: 'Stored in', render: (x: any) => x.warehouse_name ? `${x.item_name} · ${x.warehouse_name}` : 'Not stocked' }]} />}
    {m === 'act' && <FormModal title="Record field work" onClose={() => setM('')} initial={{ activity_date: today(), type: 'WEEDING' }} fields={[
      { name: 'activity_date', label: 'Date', type: 'date', required: true }, { name: 'type', label: 'Work', type: 'select', required: true, options: opts(['LAND_PREPARATION', 'PLANTING', 'GERMINATION_CHECK', 'FERTILISING', 'SPRAYING', 'WEEDING', 'IRRIGATION', 'SCOUTING', 'INSPECTION', 'OTHER']) },
      { name: 'description', label: 'What was done', required: true, full: true }, { name: 'labour_hours', label: 'Labour hours', type: 'number' }, { name: 'other_cost', label: 'Other cost (GH₵)', type: 'number', hint: 'Hired services, transport…' },
      { name: 'findings', label: 'Findings (pests, disease, germination…)', type: 'textarea' }]}
      onSubmit={async v => { await post(`/crops/cycles/${id}/activities`, { ...v, labour_hours: v.labour_hours ?? 0, other_cost: v.other_cost ?? 0 }); toast('Field work recorded'); r.reload(); }} />}
    {m === 'input' && <IssueModal title="Use seed, fertiliser or chemicals" url={`/crops/cycles/${id}/inputs`} farmId={c.farm_id} cats={['SEED', 'FERTILIZER', 'AGROCHEMICAL', 'FUEL']} onDone={r.reload} onClose={() => setM('')} />}
    {m === 'harvest' && <FormModal title="Record harvest" onClose={() => setM('')} initial={{ harvest_date: today() }} fields={[
      { name: 'harvest_date', label: 'Date', type: 'date', required: true }, { name: 'qty', label: `Quantity (${c.harvest_unit})`, type: 'number', required: true }, { name: 'grade', label: 'Grade' },
      { name: 'moisture_pct', label: 'Moisture %', type: 'number' }, ...(can('inventory.receive') ? [
        { name: 'item_id', label: 'Put into stock as (optional)', type: 'select', options: itemOpts(items, ['HARVESTED_CROP']) } as Field,
        { name: 'warehouse_id', label: 'Store', type: 'select', options: locOpts(locs, c.farm_id, ['WAREHOUSE', 'STORE']) } as Field,
        { name: 'unit_cost', label: 'Value per unit in stock (GH₵)', type: 'number', hint: 'Leave blank to stock at no value' } as Field] : []),
      { name: 'notes', label: 'Notes', type: 'textarea' }]}
      onSubmit={async v => { await post(`/crops/cycles/${id}/harvests`, { ...v, unit_cost: v.unit_cost ?? 0 }); toast('Harvest recorded'); r.reload(); }} />}
    {m === 'edit' && <FormModal title={`Edit ${c.cycle_no}`} onClose={() => setM('')} initial={c} fields={[
      { name: 'field_id', label: 'Field', type: 'select', required: true, options: (fields.data || []).filter((f: any) => f.farm_id === c.farm_id).map((f: any) => ({ value: f.id, label: `${f.code} ${f.name}` })) },
      { name: 'crop_id', label: 'Crop', type: 'select', required: true, options: (crops.data || []).map((x: any) => ({ value: x.id, label: x.name + (x.variety ? ` (${x.variety})` : '') })) },
      { name: 'season', label: 'Season' }, { name: 'area_hectares', label: 'Area (ha)', type: 'number', required: true }, { name: 'planting_date', label: 'Planting date', type: 'date' },
      { name: 'expected_harvest_date', label: 'Expected harvest', type: 'date' }, { name: 'target_yield_per_ha', label: 'Target yield per ha', type: 'number' },
      { name: 'status', label: 'Status', type: 'select', required: true, options: opts(['PLANNED', 'ACTIVE', 'HARVESTING', 'CLOSED', 'FAILED']) }, { name: 'notes', label: 'Notes', type: 'textarea' }]}
      onSubmit={async v => { await put('/crops/cycles/' + id, v); toast('Crop cycle updated'); r.reload(); }} />}
  </>; }}</Load></Modal>;
}
export function FieldsAndCrops() {
  const { can } = useAuth(); const toast = useToast(); const [tab, setTab] = useState('fields'); const [m, setM] = useState<any>(null); const { farms } = useRefs(false);
  const fields = useLoad(() => get('/crops/fields'), []); const crops = useLoad(() => get('/crops/catalog'), []); const w = can('crops.write');
  const fieldF: Field[] = [{ name: 'farm_id', label: 'Farm', type: 'select', required: true, options: farmOpts(farms) }, { name: 'code', label: 'Code', required: true }, { name: 'name', label: 'Name', required: true },
    { name: 'area_hectares', label: 'Area (ha)', type: 'number', required: true }, { name: 'soil_type', label: 'Soil type' }, { name: 'irrigation', label: 'Irrigation', hint: 'Rain-fed, drip, furrow…' },
    { name: 'latitude', label: 'Latitude', type: 'number', nullable: true }, { name: 'longitude', label: 'Longitude', type: 'number', nullable: true }, { name: 'active', label: 'In use', type: 'checkbox' }, { name: 'notes', label: 'Notes', type: 'textarea' }];
  const cropF: Field[] = [{ name: 'name', label: 'Crop', required: true }, { name: 'variety', label: 'Variety' }, { name: 'category', label: 'Type', type: 'select', required: true, options: opts(['GRAIN', 'LEGUME', 'VEGETABLE', 'FRUIT', 'TUBER', 'CASH_CROP', 'FODDER', 'OTHER']) },
    { name: 'harvest_unit', label: 'Harvest unit', required: true, hint: 'kg, bag, crate, tonne…' }, { name: 'days_to_maturity', label: 'Days to maturity', type: 'number', nullable: true }, { name: 'active', label: 'Active', type: 'checkbox' }, { name: 'notes', label: 'Notes', type: 'textarea' }];
  return <>
    <div className="bar"><Tabs tabs={[['fields', 'Fields and plots'], ['crops', 'Crops and varieties']]} cur={tab} set={setTab} /><span style={{ flex: 1 }} />
      {w && <button className="btn primary" onClick={() => setM({ kind: tab })}><Icon name="plus" size={18} />{tab === 'fields' ? 'New field' : 'New crop'}</button>}</div>
    {tab === 'fields' ? <Load r={fields}>{rows => <Table name="fields" rows={rows} cols={[{ key: 'farm_name', label: 'Farm' }, { key: 'code', label: 'Code' }, { key: 'name', label: 'Field' }, { key: 'area_hectares', label: 'Hectares', right: true },
      { key: 'soil_type', label: 'Soil' }, { key: 'current_crop', label: 'Now growing', render: (x: any) => x.current_crop || <span className="muted">Fallow</span> }, { key: 'cycles', label: 'Cycles', right: true },
      ...(w ? [{ key: 'e', label: '', render: (x: any) => <button className="btn sm" onClick={() => setM({ kind: 'fields', row: x })}>Edit</button> }] : [])]} />}</Load>
      : <Load r={crops}>{rows => <Table name="crops" rows={rows} cols={[{ key: 'name', label: 'Crop' }, { key: 'variety', label: 'Variety' }, { key: 'category', label: 'Type', render: (x: any) => label(x.category) }, { key: 'harvest_unit', label: 'Unit' },
        { key: 'days_to_maturity', label: 'Days to maturity', right: true }, { key: 'active', label: 'Status', render: (x: any) => <Badge v={x.active ? 'Active' : 'Inactive'} kind={x.active ? 'ok' : 'bad'} /> },
        ...(w ? [{ key: 'e', label: '', render: (x: any) => <button className="btn sm" onClick={() => setM({ kind: 'crops', row: x })}>Edit</button> }] : [])]} />}</Load>}
    {m && <FormModal title={m.row ? `Edit ${m.row.name}` : m.kind === 'fields' ? 'New field' : 'New crop'} fields={m.kind === 'fields' ? fieldF : cropF} onClose={() => setM(null)}
      initial={m.row ? { ...m.row, active: !!m.row.active } : { active: true, harvest_unit: 'kg', category: 'GRAIN', farm_id: farms.length === 1 ? farms[0].id : '' }}
      onSubmit={async v => { const base = m.kind === 'fields' ? '/crops/fields' : '/crops/catalog'; if (m.row) await put(`${base}/${m.row.id}`, v); else await post(base, v);
        toast('Saved'); (m.kind === 'fields' ? fields : crops).reload(); }} />}
  </>;
}

// ============================ POULTRY ============================
export function Flocks() {
  const { can, farmId } = useAuth(); const toast = useToast(); const [st, setSt] = useState('ACTIVE'); const [add, setAdd] = useState(false); const [open, setOpen] = useState<number | null>(null);
  const r = useLoad(() => get('/poultry/flocks' + qs({ farm_id: farmId, status: st === 'ALL' ? undefined : st })), [farmId, st]); const { farms, locs } = useRefs(false);
  return <>
    <div className="bar"><Tabs tabs={[['ACTIVE', 'Active flocks'], ['CLOSED', 'Closed'], ['ALL', 'All']]} cur={st} set={setSt} /><span style={{ flex: 1 }} />
      {can('poultry.write') && <button className="btn primary" onClick={() => setAdd(true)}><Icon name="plus" size={18} />Place a new flock</button>}</div>
    <Load r={r}>{rows => rows.length ? <div className="tiles">{rows.map((f: any) => <button key={f.id} className="tile" onClick={() => setOpen(f.id)}>
      <div className="tile-h"><span className="fi"><Icon name="poultry" size={18} /></span><div><b>{f.flock_no} · {label(f.purpose)}</b><small>{f.breed || 'Breed not set'} · {f.house_name || f.farm_name}</small></div><Badge v={f.status} kind={f.status === 'ACTIVE' ? 'ok' : ''} /></div>
      <div className="stats"><Stat l="Birds" v={num(f.birds_now, 0)} /><Stat l="Age" v={`${f.age_weeks} wk`} /><Stat l="Livability" v={pct(f.livability_pct)} />
        <Stat l={f.purpose === 'BROILER' ? 'FCR' : 'Hen-day (7d)'} v={f.purpose === 'BROILER' ? (f.fcr ?? '—') : pct(f.hen_day_pct_7d)} /></div>
      <small className={f.status === 'ACTIVE' && f.last_record !== today() ? 'warn-text' : 'muted'}>{f.last_record ? `Last record ${f.last_record}` : 'No daily records yet'}</small></button>)}</div>
      : <Empty icon="poultry" title="No flocks yet">Place a flock to start daily records of mortality, feed, water and eggs. Livability, hen-day production and feed conversion are worked out for you.</Empty>}</Load>
    {add && <FormModal title="Place a new flock" onClose={() => setAdd(false)} initial={{ placed_date: today(), age_at_placement_days: 1, purpose: 'LAYER', farm_id: farms.length === 1 ? farms[0].id : '' }} fields={[
      { name: 'farm_id', label: 'Farm', type: 'select', required: true, options: farmOpts(farms) }, { name: 'house_id', label: 'Poultry house', type: 'select', options: locOpts(locs, null, ['POULTRY_HOUSE']) },
      { name: 'purpose', label: 'Purpose', type: 'select', required: true, options: opts(['LAYER', 'BROILER', 'BREEDER', 'COCKEREL', 'OTHER']) }, { name: 'breed', label: 'Breed / strain' },
      { name: 'placed_date', label: 'Date placed', type: 'date', required: true }, { name: 'age_at_placement_days', label: 'Age when placed (days)', type: 'number' },
      { name: 'opening_count', label: 'Number of birds', type: 'number', required: true }, { name: 'chick_cost', label: 'Cost of birds (GH₵)', type: 'number' }, { name: 'notes', label: 'Notes', type: 'textarea' }]}
      onSubmit={async v => { const o = await post('/poultry/flocks', { ...v, chick_cost: v.chick_cost ?? 0, age_at_placement_days: v.age_at_placement_days ?? 1 }); toast(`Flock ${o.flock_no} placed`); r.reload(); }} />}
    {open && <FlockDetail id={open} onClose={() => { setOpen(null); r.reload(); }} />}
  </>;
}
function FlockDetail({ id, onClose }: { id: number; onClose: () => void }) {
  const { can } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/poultry/flocks/' + id), [id]); const [tab, setTab] = useState('daily'); const [m, setM] = useState<any>(''); const { items, locs } = useRefs();
  const dailyF: Field[] = [{ name: 'record_date', label: 'Date', type: 'date', required: true }, { name: 'mortality', label: 'Deaths', type: 'number' }, { name: 'culls', label: 'Culled', type: 'number' }, { name: 'sold', label: 'Sold / removed', type: 'number' },
    { name: 'feed_kg', label: 'Feed eaten (kg)', type: 'number' }, { name: 'water_l', label: 'Water (litres)', type: 'number' }, { name: 'eggs_total', label: 'Eggs collected', type: 'number' }, { name: 'eggs_damaged', label: 'Cracked / damaged eggs', type: 'number' },
    { name: 'avg_weight_kg', label: 'Average bird weight (kg)', type: 'number', nullable: true }, { name: 'notes', label: 'Notes', type: 'textarea' }];
  const zero = (v: any) => ({ ...v, mortality: v.mortality ?? 0, culls: v.culls ?? 0, sold: v.sold ?? 0, feed_kg: v.feed_kg ?? 0, water_l: v.water_l ?? 0, eggs_total: v.eggs_total ?? 0, eggs_damaged: v.eggs_damaged ?? 0 });
  return <Modal title="Flock" onClose={onClose}><Load r={r}>{f => { const w = can('poultry.write') && f.status === 'ACTIVE'; return <>
    <div className="detail-h"><span className="fi"><Icon name="poultry" /></span><div><h3>{f.flock_no} · {label(f.purpose)}</h3><small className="muted">{f.breed || 'Breed not set'} · {f.house_name || '—'} · {f.farm_name} · placed {f.placed_date}</small></div><Badge v={f.status} /></div>
    <div className="stats wide"><Stat l="Birds now" v={num(f.birds_now, 0)} /><Stat l="Placed" v={num(f.opening_count, 0)} /><Stat l="Age" v={`${f.age_weeks} wk (${f.age_days} d)`} /><Stat l="Deaths" v={`${num(f.mortality_total, 0)} (${pct(f.mortality_pct)})`} />
      <Stat l="Livability" v={pct(f.livability_pct)} /><Stat l="Feed eaten" v={`${num(f.feed_total_kg)} kg`} /><Stat l="Feed per bird" v={f.feed_per_bird_g != null ? `${num(f.feed_per_bird_g / 1000, 2)} kg` : '—'} />
      {f.purpose !== 'BROILER' && <><Stat l="Eggs collected" v={num(f.eggs_total, 0)} /><Stat l="Hen-day, last 7 days" v={pct(f.hen_day_pct_7d)} /></>}
      {f.avg_weight_kg && <Stat l="Average weight" v={`${num(f.avg_weight_kg, 2)} kg`} />}{f.fcr != null && <Stat l="Feed conversion (FCR)" v={f.fcr} />}
      <Stat l="Feed and medicine cost" v={money(f.feed_cost)} /><Stat l="Birds cost" v={money(f.chick_cost)} /><Stat l="Total cost" v={money(f.total_cost)} /></div>
    <div className="row mt">{w && <><button className="btn primary sm" onClick={() => setM({ k: 'daily' })}><Icon name="plus" size={16} />Today's record</button>
      {can('inventory.issue') && <button className="btn sm" onClick={() => setM({ k: 'feed' })}><Icon name="outbox" size={16} />Issue feed</button>}
      {can('inventory.receive') && f.purpose !== 'BROILER' && <button className="btn sm" onClick={() => setM({ k: 'eggs' })}><Icon name="inbox" size={16} />Send eggs to store</button>}
      <button className="btn sm" onClick={() => setM({ k: 'edit' })}>Edit</button><button className="btn sm danger" onClick={() => setM({ k: 'close' })}>Close flock</button></>}</div>
    <div className="mt"><Tabs tabs={[['daily', `Daily records (${f.daily.length})`], ['inputs', `Feed and inputs (${f.inputs.length})`], ['health', `Health (${f.treatments.length})`]]} cur={tab} set={setTab} /></div>
    {tab === 'daily' && <Table name="flock-daily" rows={f.daily} search={false} cols={[{ key: 'record_date', label: 'Date' }, { key: 'mortality', label: 'Deaths', right: true }, { key: 'culls', label: 'Culls', right: true }, { key: 'sold', label: 'Sold', right: true },
      { key: 'feed_kg', label: 'Feed kg', right: true }, { key: 'water_l', label: 'Water L', right: true }, { key: 'eggs_total', label: 'Eggs', right: true }, { key: 'eggs_damaged', label: 'Damaged', right: true }, { key: 'avg_weight_kg', label: 'Avg kg', right: true },
      ...(w ? [{ key: 'e', label: '', render: (x: any) => <button className="btn sm" onClick={() => setM({ k: 'daily', row: x })}>Edit</button> }] : [])]} />}
    {tab === 'inputs' && <Table name="flock-inputs" rows={f.inputs} search={false} cols={[{ key: 'movement_date', label: 'Date' }, { key: 'item_name', label: 'Item' }, { key: 'qty', label: 'Qty', right: true, render: (x: any) => `${num(x.qty)} ${x.unit}` },
      { key: 'value', label: 'Cost', right: true, render: (x: any) => money(x.value) }, { key: 'warehouse_name', label: 'From' }]} />}
    {tab === 'health' && <Table name="flock-health" rows={f.treatments} search={false} cols={[{ key: 'treat_date', label: 'Date' }, { key: 'kind', label: 'Kind', render: (x: any) => label(x.kind) }, { key: 'item_name', label: 'Product' }, { key: 'dose_note', label: 'Dose' }, { key: 'withdrawal_until', label: 'Withdrawal until' }]} />}
    {m.k === 'daily' && <FormModal title={m.row ? `Edit record ${m.row.record_date}` : 'Daily flock record'} fields={dailyF} initial={m.row || { record_date: today() }} onClose={() => setM('')}
      onSubmit={async v => { if (m.row) await put('/poultry/daily/' + m.row.id, zero(v)); else await post(`/poultry/flocks/${id}/daily`, zero(v)); toast('Daily record saved'); r.reload(); }} />}
    {m.k === 'feed' && <IssueModal title="Issue feed or supplements" url={`/poultry/flocks/${id}/feed`} farmId={f.farm_id} cats={['POULTRY_FEED', 'VET_MEDICINE', 'VACCINE', 'PACKAGING']} onDone={r.reload} onClose={() => setM('')} />}
    {m.k === 'eggs' && <FormModal title="Send eggs to store" onClose={() => setM('')} initial={{ movement_date: today() }} fields={[{ name: 'item_id', label: 'Egg item', type: 'select', required: true, options: itemOpts(items, ['EGGS', 'POULTRY_PRODUCT']) },
      { name: 'warehouse_id', label: 'Store', type: 'select', required: true, options: locOpts(locs, f.farm_id, ['WAREHOUSE', 'STORE']) }, { name: 'qty', label: 'Quantity (item unit, e.g. crates)', type: 'number', required: true },
      { name: 'unit_cost', label: 'Value per unit (GH₵)', type: 'number' }, { name: 'movement_date', label: 'Date', type: 'date', required: true }, { name: 'notes', label: 'Notes' }]}
      onSubmit={async v => { await post(`/poultry/flocks/${id}/eggs-to-store`, { ...v, unit_cost: v.unit_cost ?? 0 }); toast('Eggs received into store'); r.reload(); }} />}
    {m.k === 'edit' && <FormModal title={`Edit ${f.flock_no}`} onClose={() => setM('')} initial={{ ...f }} fields={[{ name: 'farm_id', label: 'Farm', type: 'select', required: true, options: [{ value: f.farm_id, label: f.farm_name }] },
      { name: 'house_id', label: 'Poultry house', type: 'select', options: locOpts(locs, f.farm_id, ['POULTRY_HOUSE']) }, { name: 'purpose', label: 'Purpose', type: 'select', required: true, options: opts(['LAYER', 'BROILER', 'BREEDER', 'COCKEREL', 'OTHER']) },
      { name: 'breed', label: 'Breed' }, { name: 'placed_date', label: 'Date placed', type: 'date', required: true }, { name: 'age_at_placement_days', label: 'Age when placed (days)', type: 'number' },
      { name: 'opening_count', label: 'Birds placed', type: 'number', required: true }, { name: 'chick_cost', label: 'Cost of birds (GH₵)', type: 'number' }, { name: 'notes', label: 'Notes', type: 'textarea' }]}
      onSubmit={async v => { await put('/poultry/flocks/' + id, { ...v, chick_cost: v.chick_cost ?? 0, age_at_placement_days: v.age_at_placement_days ?? 1 }); toast('Flock updated'); r.reload(); }} />}
    {m.k === 'close' && <FormModal title={`Close ${f.flock_no}`} submitLabel="Close flock" onClose={() => setM('')} initial={{ closed_date: today() }} fields={[{ name: 'closed_date', label: 'Close date', type: 'date', required: true }, { name: 'notes', label: 'Reason / notes', type: 'textarea' }]}
      onSubmit={async v => { await post(`/poultry/flocks/${id}/close`, v); toast('Flock closed'); r.reload(); }} />}
  </>; }}</Load></Modal>;
}
export function Hatchery() {
  const { can } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/poultry/incubations'), []); const fl = useLoad(() => get('/poultry/flocks'), []); const [m, setM] = useState<any>(null); const { farms } = useRefs(false);
  const fields: Field[] = [{ name: 'farm_id', label: 'Farm', type: 'select', required: true, options: farmOpts(farms) }, { name: 'source_flock_id', label: 'Eggs from flock', type: 'select', options: (fl.data || []).map((f: any) => ({ value: f.id, label: `${f.flock_no} (${f.farm_name})` })) },
    { name: 'set_date', label: 'Date set', type: 'date', required: true }, { name: 'eggs_set', label: 'Eggs set', type: 'number', required: true }, { name: 'candling_date', label: 'Candling date', type: 'date' }, { name: 'infertile', label: 'Infertile / clear eggs', type: 'number', nullable: true },
    { name: 'hatch_date', label: 'Hatch date', type: 'date' }, { name: 'chicks_hatched', label: 'Chicks hatched', type: 'number', nullable: true }, { name: 'chicks_grade_a', label: 'Grade A chicks', type: 'number', nullable: true },
    { name: 'status', label: 'Status', type: 'select', required: true, options: opts(['INCUBATING', 'HATCHED', 'FAILED']) }, { name: 'notes', label: 'Notes', type: 'textarea' }];
  return <><div className="bar">{can('poultry.write') && <button className="btn primary" onClick={() => setM({})}><Icon name="plus" size={18} />Set eggs</button>}</div>
    <Load r={r}>{rows => <Table name="hatchery" rows={rows} cols={[{ key: 'batch_no', label: 'Batch' }, { key: 'farm_name', label: 'Farm' }, { key: 'flock_no', label: 'From flock' }, { key: 'set_date', label: 'Set' }, { key: 'eggs_set', label: 'Eggs set', right: true },
      { key: 'expected_hatch', label: 'Hatch due' }, { key: 'fertility_pct', label: 'Fertility', right: true, render: (x: any) => pct(x.fertility_pct) }, { key: 'chicks_hatched', label: 'Hatched', right: true },
      { key: 'hatch_of_fertile_pct', label: 'Hatch of fertile', right: true, render: (x: any) => pct(x.hatch_of_fertile_pct) }, { key: 'status', label: 'Status', render: (x: any) => <Badge v={x.status} kind={x.status === 'HATCHED' ? 'ok' : x.status === 'FAILED' ? 'bad' : 'warn'} /> },
      ...(can('poultry.write') ? [{ key: 'e', label: '', render: (x: any) => <button className="btn sm" onClick={() => setM(x)}>Update</button> }] : [])]} />}</Load>
    {m && <FormModal title={m.id ? `Update ${m.batch_no}` : 'Set eggs for hatching'} fields={fields} initial={m.id ? m : { set_date: today(), status: 'INCUBATING', farm_id: farms.length === 1 ? farms[0].id : '' }} onClose={() => setM(null)}
      onSubmit={async v => { if (m.id) await put('/poultry/incubations/' + m.id, v); else await post('/poultry/incubations', v); toast('Hatchery batch saved'); r.reload(); }} />}</>;
}

// ============================ LIVESTOCK ============================
const SPECIES = ['CATTLE', 'GOAT', 'SHEEP', 'PIG', 'RABBIT', 'OTHER'];
export function Animals() {
  const { can, farmId } = useAuth(); const toast = useToast(); const [st, setSt] = useState('ACTIVE'); const [sp, setSp] = useState(''); const [m, setM] = useState<any>(null); const [open, setOpen] = useState<number | null>(null);
  const r = useLoad(() => get('/livestock/animals' + qs({ farm_id: farmId, status: st, species: sp || undefined })), [farmId, st, sp]); const sum = useLoad(() => get('/livestock/summary'), []);
  const all = useLoad(() => get('/livestock/animals?status=ALL'), []); const { farms, locs } = useRefs(false);
  const fields = (row?: any): Field[] => [{ name: 'tag_no', label: 'Tag / ear number', required: true }, { name: 'name', label: 'Name' }, { name: 'farm_id', label: 'Farm', type: 'select', required: true, options: row ? [{ value: row.farm_id, label: row.farm_name }] : farmOpts(farms) },
    { name: 'location_id', label: 'Pen / paddock', type: 'select', options: locOpts(locs, row?.farm_id, ['LIVESTOCK_SECTION', 'LAND_PLOT']) }, { name: 'species', label: 'Species', type: 'select', required: true, options: opts(SPECIES) },
    { name: 'breed', label: 'Breed' }, { name: 'sex', label: 'Sex', type: 'select', required: true, options: [{ value: 'F', label: 'Female' }, { value: 'M', label: 'Male' }] }, { name: 'birth_date', label: 'Birth date', type: 'date' },
    { name: 'source', label: 'Source', type: 'select', required: true, options: opts(['BORN', 'PURCHASED', 'GIFTED']) }, { name: 'acquired_date', label: 'Date acquired', type: 'date' }, { name: 'purchase_price', label: 'Purchase price (GH₵)', type: 'number' },
    { name: 'dam_id', label: 'Dam (mother)', type: 'select', options: (all.data || []).filter((a: any) => a.sex === 'F' && a.id !== row?.id).map((a: any) => ({ value: a.id, label: `${a.tag_no} ${label(a.species)}` })) },
    { name: 'sire_id', label: 'Sire (father)', type: 'select', options: (all.data || []).filter((a: any) => a.sex === 'M' && a.id !== row?.id).map((a: any) => ({ value: a.id, label: `${a.tag_no} ${label(a.species)}` })) }, { name: 'notes', label: 'Notes', type: 'textarea' }];
  return <>
    <Load r={sum}>{s => s.length > 0 && <div className="cards">{s.map((x: any) => <Card key={x.species} icon="livestock" l={label(x.species)} v={num(x.total, 0)} n={`${x.females} female · ${x.males} male`} />)}</div>}</Load>
    <div className="bar"><Tabs tabs={[['ACTIVE', 'On the farm'], ['SOLD', 'Sold'], ['DIED', 'Died'], ['ALL', 'All']]} cur={st} set={setSt} />
      <select aria-label="Species" style={{ width: 'auto' }} value={sp} onChange={e => setSp(e.target.value)}><option value="">All species</option>{SPECIES.map(x => <option key={x} value={x}>{label(x)}</option>)}</select><span style={{ flex: 1 }} />
      {can('livestock.write') && <button className="btn primary" onClick={() => setM({})}><Icon name="plus" size={18} />Register animal</button>}</div>
    <Load r={r}>{rows => <Table name="animals" rows={rows} cols={[{ key: 'tag_no', label: 'Tag', render: (x: any) => <button className="link" onClick={() => setOpen(x.id)}>{x.tag_no}{x.name ? ` · ${x.name}` : ''}</button>, csv: (x: any) => x.tag_no },
      { key: 'species', label: 'Species', render: (x: any) => label(x.species) }, { key: 'breed', label: 'Breed' }, { key: 'sex', label: 'Sex', render: (x: any) => (x.sex === 'F' ? 'Female' : 'Male') },
      { key: 'age_months', label: 'Age', right: true, render: (x: any) => (x.age_months == null ? '—' : x.age_months >= 24 ? `${Math.floor(x.age_months / 12)} yr` : `${x.age_months} mo`) },
      { key: 'last_weight_kg', label: 'Weight', right: true, render: (x: any) => (x.last_weight_kg ? `${num(x.last_weight_kg, 1)} kg` : '—') }, { key: 'location_name', label: 'Pen / paddock' }, { key: 'farm_name', label: 'Farm' },
      { key: 'status', label: 'Status', render: (x: any) => x.on_withdrawal ? <Badge v="WITHDRAWAL" kind="warn" /> : <Badge v={x.status} kind={x.status === 'ACTIVE' ? 'ok' : ''} /> }]} />}</Load>
    {m && <FormModal title="Register animal" fields={fields()} initial={{ source: 'BORN', farm_id: farms.length === 1 ? farms[0].id : '' }} onClose={() => setM(null)}
      onSubmit={async v => { await post('/livestock/animals', { ...v, purchase_price: v.purchase_price ?? 0 }); toast('Animal registered'); r.reload(); sum.reload(); all.reload(); }} />}
    {open && <AnimalDetail id={open} fields={fields} onClose={() => { setOpen(null); r.reload(); sum.reload(); }} />}
  </>;
}
function AnimalDetail({ id, fields, onClose }: { id: number; fields: (row?: any) => Field[]; onClose: () => void }) {
  const { can } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/livestock/animals/' + id), [id]); const [tab, setTab] = useState('weights'); const [m, setM] = useState(''); const { locs } = useRefs(false);
  const males = useLoad(() => get('/livestock/animals?status=ACTIVE'), []);
  return <Modal title="Animal" onClose={onClose}><Load r={r}>{a => { const w = can('livestock.write') && a.status === 'ACTIVE'; const gain = a.weights.length > 1 ? (a.weights[0].weight_kg - a.weights[a.weights.length - 1].weight_kg) / Math.max(1, (Date.parse(a.weights[0].weigh_date) - Date.parse(a.weights[a.weights.length - 1].weigh_date)) / 864e5) : null;
    return <>
    <div className="detail-h"><span className="fi"><Icon name="livestock" /></span><div><h3>{a.tag_no}{a.name ? ` · ${a.name}` : ''}</h3><small className="muted">{label(a.species)} · {a.breed || 'breed not set'} · {a.sex === 'F' ? 'Female' : 'Male'} · {a.location_name || a.farm_name}</small></div>
      {a.on_withdrawal ? <Badge v={`Withdrawal until ${a.withdrawal_until}`} kind="warn" /> : <Badge v={a.status} />}</div>
    <div className="stats wide"><Stat l="Born" v={a.birth_date || '—'} /><Stat l="Age" v={a.age_months != null ? `${a.age_months} months` : '—'} /><Stat l="Weight" v={a.last_weight_kg ? `${num(a.last_weight_kg, 1)} kg` : '—'} />
      <Stat l="Daily gain" v={gain != null ? `${num(gain * 1000, 0)} g/day` : '—'} /><Stat l="Dam" v={a.dam_tag || '—'} /><Stat l="Sire" v={a.sire_tag || '—'} /><Stat l="Offspring" v={a.offspring.length} />
      <Stat l="Source" v={label(a.source)} />{a.purchase_price > 0 && <Stat l="Purchase price" v={money(a.purchase_price)} />}{a.exit_date && <Stat l="Left the farm" v={`${a.exit_date} · ${label(a.status)}`} />}</div>
    <div className="row mt">{w && <><button className="btn primary sm" onClick={() => setM('weight')}>Record weight</button><button className="btn sm" onClick={() => setM('move')}>Move</button>
      {a.sex === 'F' && <button className="btn sm" onClick={() => setM('breed')}>Breeding event</button>}{can('inventory.issue') && <button className="btn sm" onClick={() => setM('feed')}>Issue feed</button>}
      <button className="btn sm" onClick={() => setM('edit')}>Edit</button><button className="btn sm danger" onClick={() => setM('exit')}>Sold, died or culled</button></>}</div>
    <div className="mt"><Tabs tabs={[['weights', `Weights (${a.weights.length})`], ['moves', `Moves (${a.moves.length})`], ['breeding', `Breeding (${a.breeding.length})`], ['offspring', `Offspring (${a.offspring.length})`], ['health', `Health (${a.treatments.length})`]]} cur={tab} set={setTab} /></div>
    {tab === 'weights' && <Table name="weights" rows={a.weights} search={false} cols={[{ key: 'weigh_date', label: 'Date' }, { key: 'weight_kg', label: 'Weight kg', right: true }, { key: 'body_condition', label: 'Body condition (1–5)', right: true }]} />}
    {tab === 'moves' && <Table name="moves" rows={a.moves} search={false} cols={[{ key: 'move_date', label: 'Date' }, { key: 'from_name', label: 'From' }, { key: 'to_name', label: 'To' }, { key: 'reason', label: 'Reason' }]} />}
    {tab === 'breeding' && <Table name="breeding" rows={a.breeding} search={false} cols={[{ key: 'event_date', label: 'Date' }, { key: 'event_type', label: 'Event', render: (x: any) => label(x.event_type) }, { key: 'male_tag', label: 'Male' }, { key: 'result', label: 'Result' }, { key: 'expected_due_date', label: 'Due' }, { key: 'offspring_count', label: 'Born', right: true }]} />}
    {tab === 'offspring' && <Table name="offspring" rows={a.offspring} search={false} cols={[{ key: 'tag_no', label: 'Tag' }, { key: 'sex', label: 'Sex' }, { key: 'birth_date', label: 'Born' }, { key: 'status', label: 'Status', render: (x: any) => <Badge v={x.status} /> }]} />}
    {tab === 'health' && <Table name="animal-health" rows={a.treatments} search={false} cols={[{ key: 'treat_date', label: 'Date' }, { key: 'kind', label: 'Kind', render: (x: any) => label(x.kind) }, { key: 'item_name', label: 'Product' }, { key: 'dose_note', label: 'Dose' }, { key: 'withdrawal_until', label: 'Withdrawal until' }]} />}
    {m === 'weight' && <FormModal title={`Weigh ${a.tag_no}`} onClose={() => setM('')} initial={{ weigh_date: today() }} fields={[{ name: 'weigh_date', label: 'Date', type: 'date', required: true }, { name: 'weight_kg', label: 'Weight (kg)', type: 'number', required: true }, { name: 'body_condition', label: 'Body condition score (1–5)', type: 'number', nullable: true }]}
      onSubmit={async v => { await post(`/livestock/animals/${id}/weights`, v); toast('Weight recorded'); r.reload(); }} />}
    {m === 'move' && <FormModal title={`Move ${a.tag_no}`} onClose={() => setM('')} initial={{ move_date: today() }} fields={[{ name: 'move_date', label: 'Date', type: 'date', required: true }, { name: 'to_location_id', label: 'To pen / paddock', type: 'select', required: true, options: locOpts(locs, a.farm_id, ['LIVESTOCK_SECTION', 'LAND_PLOT']) }, { name: 'reason', label: 'Reason', full: true }]}
      onSubmit={async v => { await post(`/livestock/animals/${id}/moves`, v); toast('Move recorded'); r.reload(); }} />}
    {m === 'breed' && <FormModal title={`Breeding — ${a.tag_no}`} onClose={() => setM('')} initial={{ event_date: today(), event_type: 'MATING', female_id: a.id }} fields={[{ name: 'event_type', label: 'Event', type: 'select', required: true, options: opts(['HEAT', 'MATING', 'INSEMINATION', 'PREGNANCY_CHECK', 'BIRTH', 'ABORTION']) },
      { name: 'event_date', label: 'Date', type: 'date', required: true }, { name: 'male_id', label: 'Male', type: 'select', options: (males.data || []).filter((x: any) => x.sex === 'M' && x.species === a.species).map((x: any) => ({ value: x.id, label: x.tag_no })) },
      { name: 'result', label: 'Result', hint: 'e.g. pregnant, not pregnant, twins' }, { name: 'expected_due_date', label: 'Due date', type: 'date', hint: 'Blank = worked out from the species' }, { name: 'offspring_count', label: 'Number born', type: 'number', nullable: true }, { name: 'notes', label: 'Notes', type: 'textarea' }]}
      onSubmit={async v => { const o = await post('/livestock/breeding', { ...v, female_id: a.id }); toast(o.expected_due_date ? `Recorded — due around ${o.expected_due_date}` : 'Recorded'); r.reload(); }} />}
    {m === 'feed' && <IssueModal title={`Issue feed to ${a.tag_no}`} url={`/livestock/animals/${id}/feed`} farmId={a.farm_id} cats={['LIVESTOCK_FEED']} onDone={r.reload} onClose={() => setM('')} />}
    {m === 'edit' && <FormModal title={`Edit ${a.tag_no}`} fields={fields(a)} initial={a} onClose={() => setM('')} onSubmit={async v => { await put('/livestock/animals/' + id, { ...v, purchase_price: v.purchase_price ?? 0 }); toast('Saved'); r.reload(); }} />}
    {m === 'exit' && <FormModal title={`${a.tag_no} leaves the farm`} submitLabel="Record" onClose={() => setM('')} initial={{ exit_date: today(), status: 'SOLD' }} fields={[{ name: 'status', label: 'What happened', type: 'select', required: true, options: opts(['SOLD', 'DIED', 'CULLED', 'SLAUGHTERED']) },
      { name: 'exit_date', label: 'Date', type: 'date', required: true }, { name: 'exit_reason', label: 'Reason / buyer', type: 'textarea' }]}
      onSubmit={async v => { await post(`/livestock/animals/${id}/exit`, v); toast('Recorded'); r.reload(); }} />}
  </>; }}</Load></Modal>;
}
export function Breeding() {
  const r = useLoad(() => get('/livestock/breeding'), []); const up = useMemo(() => (r.data || []).filter((b: any) => b.expected_due_date && b.expected_due_date >= today()).sort((x: any, y: any) => x.expected_due_date.localeCompare(y.expected_due_date)), [r.data]);
  return <>{up.length > 0 && <div className="panel"><h3><Icon name="clock" size={18} />Expected births</h3><ul className="feed">{up.slice(0, 8).map((b: any) => <li key={b.id}><span className="fi"><Icon name="livestock" size={17} /></span>
    <div><b>{b.female_tag}</b><small>{label(b.species)} · {label(b.event_type)} {b.event_date}{b.male_tag ? ` with ${b.male_tag}` : ''}</small></div><span className="amt">{b.expected_due_date}</span></li>)}</ul></div>}
    <Load r={r}>{rows => <Table name="breeding" rows={rows} cols={[{ key: 'event_date', label: 'Date' }, { key: 'female_tag', label: 'Female' }, { key: 'species', label: 'Species', render: (x: any) => label(x.species) }, { key: 'event_type', label: 'Event', render: (x: any) => label(x.event_type) },
      { key: 'male_tag', label: 'Male' }, { key: 'result', label: 'Result' }, { key: 'expected_due_date', label: 'Due' }, { key: 'offspring_count', label: 'Born', right: true }, { key: 'farm_name', label: 'Farm' }]} />}</Load>
    <p className="muted">Record breeding events from the animal's page (Livestock → Animal register → open the female).</p></>;
}

// ============================ ANIMAL HEALTH ============================
const useSubjects = () => { const a = useLoad(() => get('/livestock/animals'), []); const f = useLoad(() => get('/poultry/flocks?status=ACTIVE'), []); const { can } = useAuth();
  return { animals: can('livestock.read') ? (a.data || []) : [], flocks: can('poultry.read') ? (f.data || []) : [] }; };
const subjectFields = (s: { animals: any[]; flocks: any[] }): Field[] => [{ name: 'subject_type', label: 'For', type: 'select', required: true, options: [{ value: 'ANIMAL', label: 'An animal' }, { value: 'FLOCK', label: 'A poultry flock' }] },
  { name: 'animal_id', label: 'Animal (if an animal)', type: 'select', options: s.animals.map((a: any) => ({ value: a.id, label: `${a.tag_no} · ${label(a.species)} · ${a.farm_name}` })) },
  { name: 'flock_id', label: 'Flock (if a flock)', type: 'select', options: s.flocks.map((f: any) => ({ value: f.id, label: `${f.flock_no} · ${label(f.purpose)} · ${f.farm_name}` })) }];
export function HealthCases() {
  const { can } = useAuth(); const toast = useToast(); const [tab, setTab] = useState('cases'); const [m, setM] = useState<any>(null); const sj = useSubjects(); const { items, locs } = useRefs();
  const cases = useLoad(() => get('/vet/cases'), []); const tr = useLoad(() => get('/vet/treatments'), []); const w = can('vet.write');
  const caseF: Field[] = [...subjectFields(sj), { name: 'opened_date', label: 'Date noticed', type: 'date', required: true }, { name: 'symptoms', label: 'Signs / symptoms', type: 'textarea', required: true }, { name: 'diagnosis', label: 'Diagnosis' },
    { name: 'affected_count', label: 'Number affected', type: 'number' }, { name: 'vet_name', label: 'Vet / officer' }, { name: 'status', label: 'Status', type: 'select', required: true, options: opts(['OPEN', 'RECOVERED', 'DIED', 'CLOSED']) },
    { name: 'quarantined', label: 'Isolated / quarantined', type: 'checkbox' }, { name: 'notifiable', label: 'Notifiable disease (report to authorities)', type: 'checkbox' }, { name: 'notes', label: 'Notes', type: 'textarea' }];
  const trF: Field[] = [...subjectFields(sj), { name: 'case_id', label: 'For case', type: 'select', options: (cases.data || []).filter((c: any) => c.status === 'OPEN').map((c: any) => ({ value: c.id, label: `${c.case_no} · ${c.tag_no || c.flock_no} · ${c.diagnosis || c.symptoms}` })) },
    { name: 'kind', label: 'Kind', type: 'select', required: true, options: opts(['TREATMENT', 'VACCINATION', 'DEWORMING', 'SUPPLEMENT']) }, { name: 'treat_date', label: 'Date', type: 'date', required: true },
    ...(can('inventory.issue') ? [{ name: 'item_id', label: 'Medicine from stock (optional)', type: 'select', options: itemOpts(items, ['VET_MEDICINE', 'VACCINE', 'LIVESTOCK_FEED', 'POULTRY_FEED']) } as Field,
      { name: 'warehouse_id', label: 'From store', type: 'select', options: locOpts(locs, null, ['WAREHOUSE', 'STORE']) } as Field, { name: 'qty', label: 'Quantity used', type: 'number', nullable: true } as Field] : []),
    { name: 'dose_note', label: 'Dose and route', hint: 'e.g. 2 ml IM, in drinking water' }, { name: 'administered_by', label: 'Given by' }, { name: 'notes', label: 'Notes', type: 'textarea' }];
  return <>
    <div className="bar"><Tabs tabs={[['cases', 'Health cases'], ['treat', 'Treatments and vaccinations']]} cur={tab} set={setTab} /><span style={{ flex: 1 }} />
      {w && <><button className="btn primary" onClick={() => setM({ k: 'case' })}><Icon name="plus" size={18} />Report a case</button><button className="btn" onClick={() => setM({ k: 'treat' })}>Record treatment</button></>}</div>
    {tab === 'cases' ? <Load r={cases}>{rows => <Table name="health-cases" rows={rows} cols={[{ key: 'case_no', label: 'Case' }, { key: 'opened_date', label: 'Opened' }, { key: 'subject', label: 'Animal / flock', render: (x: any) => x.tag_no || x.flock_no, csv: (x: any) => x.tag_no || x.flock_no },
      { key: 'symptoms', label: 'Signs' }, { key: 'diagnosis', label: 'Diagnosis' }, { key: 'affected_count', label: 'Affected', right: true }, { key: 'flags', label: '', render: (x: any) => <>{x.quarantined ? <Badge v="Quarantine" kind="warn" /> : null} {x.notifiable ? <Badge v="Notifiable" kind="bad" /> : null}</> },
      { key: 'status', label: 'Status', render: (x: any) => <Badge v={x.status} kind={x.status === 'OPEN' ? 'warn' : x.status === 'DIED' ? 'bad' : 'ok'} /> }, { key: 'farm_name', label: 'Farm' },
      ...(w ? [{ key: 'e', label: '', render: (x: any) => <button className="btn sm" onClick={() => setM({ k: 'case', row: x })}>Update</button> }] : [])]} />}</Load>
      : <Load r={tr}>{rows => <Table name="treatments" rows={rows} cols={[{ key: 'treat_date', label: 'Date' }, { key: 'subject', label: 'Animal / flock', render: (x: any) => x.tag_no || x.flock_no, csv: (x: any) => x.tag_no || x.flock_no }, { key: 'kind', label: 'Kind', render: (x: any) => label(x.kind) },
        { key: 'item_name', label: 'Product' }, { key: 'qty', label: 'Qty', right: true, render: (x: any) => (x.qty ? `${num(x.qty)} ${x.unit}` : '—') }, { key: 'dose_note', label: 'Dose' }, { key: 'case_no', label: 'Case' },
        { key: 'withdrawal_until', label: 'Withdrawal until', render: (x: any) => x.withdrawal_until ? <Badge v={x.withdrawal_until} kind={x.withdrawal_until >= today() ? 'warn' : ''} /> : '—' }, { key: 'farm_name', label: 'Farm' }]} />}</Load>}
    {m?.k === 'case' && <FormModal title={m.row ? `Update ${m.row.case_no}` : 'Report a health case'} fields={caseF} onClose={() => setM(null)}
      initial={m.row ? { ...m.row, quarantined: !!m.row.quarantined, notifiable: !!m.row.notifiable } : { subject_type: 'ANIMAL', opened_date: today(), status: 'OPEN', affected_count: 1 }}
      onSubmit={async v => { const b = { ...v, affected_count: v.affected_count ?? 1 }; if (m.row) await put('/vet/cases/' + m.row.id, b); else await post('/vet/cases', b); toast('Case saved'); cases.reload(); }} />}
    {m?.k === 'treat' && <FormModal title="Record treatment or vaccination" fields={trF} onClose={() => setM(null)} initial={{ subject_type: 'ANIMAL', kind: 'TREATMENT', treat_date: today() }}
      onSubmit={async v => { const o = await post('/vet/treatments', v); toast(o.withdrawal_until ? `Recorded — withdrawal until ${o.withdrawal_until}` : 'Recorded'); tr.reload(); }} />}
  </>;
}
export function Vaccinations() {
  const { can } = useAuth(); const toast = useToast(); const plans = useLoad(() => get('/vet/vaccinations'), []); const wd = useLoad(() => get('/vet/withdrawals'), []); const sj = useSubjects(); const [m, setM] = useState<any>(null);
  return <>
    <Load r={wd}>{rows => rows.length > 0 && <div className="panel"><h3><Icon name="alert" size={18} />On medicine withdrawal — do not sell eggs, milk or meat</h3><ul className="attn">{rows.map((x: any, i: number) => <li key={i}><span className="dot warn"><Icon name="clock" size={18} /></span>
      <div><b>{x.tag_no || x.flock_no}</b><small>{x.medicines} · {x.farm_name}</small></div><span className="amt">until {x.withdrawal_until}</span></li>)}</ul></div>}</Load>
    <div className="bar">{can('vet.write') && <button className="btn primary" onClick={() => setM({ k: 'plan' })}><Icon name="plus" size={18} />Schedule vaccination</button>}</div>
    <Load r={plans}>{rows => <Table name="vaccinations" rows={rows} cols={[{ key: 'due_date', label: 'Due' }, { key: 'subject', label: 'Animal / flock', render: (x: any) => x.tag_no || x.flock_no, csv: (x: any) => x.tag_no || x.flock_no }, { key: 'vaccine', label: 'Vaccine' },
      { key: 'status', label: 'Status', render: (x: any) => <Badge v={x.overdue ? 'OVERDUE' : x.status} kind={x.overdue ? 'bad' : x.status === 'DONE' ? 'ok' : x.status === 'DUE' ? 'warn' : ''} /> }, { key: 'farm_name', label: 'Farm' }, { key: 'notes', label: 'Notes' },
      ...(can('vet.write') ? [{ key: 'e', label: '', render: (x: any) => x.status === 'DUE' ? <span className="row"><button className="btn sm primary" onClick={() => setM({ k: 'done', row: x })}>Mark done</button><button className="btn sm" onClick={() => setM({ k: 'skip', row: x })}>Skip</button></span> : null }] : [])]} />}</Load>
    <p className="muted">Schedules are records you enter. They should follow the programme set by a qualified veterinary officer.</p>
    {m?.k === 'plan' && <FormModal title="Schedule a vaccination" onClose={() => setM(null)} initial={{ subject_type: 'FLOCK', due_date: today() }} fields={[...subjectFields(sj), { name: 'vaccine', label: 'Vaccine', required: true, hint: 'e.g. Newcastle (Lasota), Gumboro, PPR' }, { name: 'due_date', label: 'Due date', type: 'date', required: true }, { name: 'notes', label: 'Notes', type: 'textarea' }]}
      onSubmit={async v => { await post('/vet/vaccinations', v); toast('Vaccination scheduled'); plans.reload(); }} />}
    {m?.k === 'done' && <FormModal title={`Vaccinate — ${m.row.vaccine}`} submitLabel="Record vaccination" onClose={() => setM(null)} initial={{ treat_date: today() }} fields={[{ name: 'treat_date', label: 'Date given', type: 'date', required: true }, { name: 'dose_note', label: 'Dose and route' }, { name: 'administered_by', label: 'Given by' }, { name: 'notes', label: 'Notes', type: 'textarea' }]}
      onSubmit={async v => { await post('/vet/treatments', { ...v, kind: 'VACCINATION', subject_type: m.row.subject_type, animal_id: m.row.animal_id, flock_id: m.row.flock_id, plan_id: m.row.id }); toast('Vaccination recorded'); plans.reload(); }} />}
    {m?.k === 'skip' && <FormModal title="Skip vaccination" submitLabel="Skip" onClose={() => setM(null)} fields={[{ name: 'reason', label: 'Reason', required: true, full: true }]}
      onSubmit={async v => { await post(`/vet/vaccinations/${m.row.id}/skip`, v); toast('Marked as skipped'); plans.reload(); }} />}
  </>;
}
