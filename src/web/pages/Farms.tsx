import { useState } from 'react';
import { get, post, put } from '../api';
import { useAuth } from '../auth';
import { Badge, Field, FormModal, Load, Table, Tabs, useLoad, useToast } from '../ui';

const ENT = ['CROP', 'POULTRY', 'LIVESTOCK'];
const LT = ['WAREHOUSE', 'STORE', 'OFFICE', 'POULTRY_HOUSE', 'LIVESTOCK_SECTION', 'LAND_PLOT'];
export function Farms() {
  const { can, refresh } = useAuth(); const toast = useToast(); const [tab, setTab] = useState('farms'); const [edit, setEdit] = useState<any>(null); const [add, setAdd] = useState<'farm' | 'loc' | null>(null);
  const farms = useLoad(() => get('/farms'), []); const locs = useLoad(() => get('/locations'), []);
  const write = can('farms.write');
  const farmFields: Field[] = [{ name: 'code', label: 'Code', required: true }, { name: 'name', label: 'Name', required: true }, { name: 'enterprise_types', label: 'Enterprises (comma separated: CROP, POULTRY, LIVESTOCK)', full: true, hint: 'Allowed: CROP, POULTRY, LIVESTOCK' },
    { name: 'location', label: 'Location / address' }, { name: 'area_hectares', label: 'Area (hectares)', type: 'number', nullable: true }, { name: 'latitude', label: 'Latitude', type: 'number', nullable: true }, { name: 'longitude', label: 'Longitude', type: 'number', nullable: true }, { name: 'active', label: 'Active', type: 'checkbox' }];
  const locFields: Field[] = [{ name: 'farm_id', label: 'Farm', type: 'select', required: true, options: (farms.data || []).map((f: any) => ({ value: f.id, label: f.name })) }, { name: 'type', label: 'Type', type: 'select', required: true, options: LT.map(x => ({ value: x, label: x })) },
    { name: 'code', label: 'Code', required: true }, { name: 'name', label: 'Name', required: true }, { name: 'area_hectares', label: 'Area (ha)', type: 'number', nullable: true }, { name: 'active', label: 'Active', type: 'checkbox' }];
  const body = (v: any) => ({ ...v, enterprise_types: String(v.enterprise_types || '').split(',').map((s: string) => s.trim().toUpperCase()).filter(Boolean) });
  void ENT;
  return <>
    <Tabs tabs={[['farms', 'Farms'], ['locs', 'Locations and warehouses']]} cur={tab} set={setTab} />
    {tab === 'farms' ? <><div className="bar">{write && <button className="btn primary" onClick={() => setAdd('farm')}>+ New farm</button>}</div>
      <Load r={farms}>{rows => <Table name="farms" rows={rows} cols={[{ key: 'code', label: 'Code' }, { key: 'name', label: 'Farm' }, { key: 'enterprise_types', label: 'Enterprises' }, { key: 'location', label: 'Location' }, { key: 'area_hectares', label: 'Hectares', right: true }, { key: 'locations', label: 'Locations', right: true },
        { key: 'active', label: 'Status', render: (r: any) => <Badge v={r.active ? 'Active' : 'Inactive'} kind={r.active ? 'ok' : 'bad'} /> }, ...(write ? [{ key: 'x', label: '', render: (r: any) => <button className="btn sm" onClick={() => setEdit(r)}>Edit</button> }] : [])]} />}</Load></>
      : <><div className="bar">{write && <button className="btn primary" onClick={() => setAdd('loc')}>+ New location</button>}</div>
        <Load r={locs}>{rows => <Table name="locations" rows={rows} cols={[{ key: 'farm_name', label: 'Farm' }, { key: 'type', label: 'Type' }, { key: 'code', label: 'Code' }, { key: 'name', label: 'Name' }, { key: 'area_hectares', label: 'Hectares', right: true }, { key: 'active', label: 'Status', render: (r: any) => <Badge v={r.active ? 'Active' : 'Inactive'} kind={r.active ? 'ok' : 'bad'} /> }]} />}</Load></>}
    {add === 'farm' && <FormModal title="New farm" fields={farmFields} initial={{ active: true, enterprise_types: ENT.join(',') }} onClose={() => setAdd(null)} onSubmit={async v => { await post('/farms', body(v)); toast('Farm created'); farms.reload(); refresh(); }} />}
    {edit && <FormModal title={`Edit ${edit.name}`} fields={farmFields} initial={{ ...edit, active: !!edit.active, enterprise_types: edit.enterprise_types }} onClose={() => setEdit(null)} onSubmit={async v => { await put('/farms/' + edit.id, body(v)); toast('Farm updated'); farms.reload(); }} />}
    {add === 'loc' && <FormModal title="New location" fields={locFields} initial={{ active: true }} onClose={() => setAdd(null)} onSubmit={async v => { await post('/locations', v); toast('Location created'); locs.reload(); farms.reload(); }} />}
  </>;
}
