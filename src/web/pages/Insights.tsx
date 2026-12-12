import { useEffect, useMemo, useRef, useState } from 'react';
import { get, money, num, post, put, qs, today } from '../api';
import { useAuth } from '../auth';
import { Icon } from '../icons';
import { cacheAge, cacheGet, cacheSet, capture, discard, flush, onOutbox, outbox, retry } from '../offline';
import { Badge, Card, errMsg, Field, FormModal, Load, Table, Tabs, useLoad, useToast } from '../ui';

/* Weather and water (R13), Reports (R15), AI assistant (R16), Field app (R17). */
const label = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');
const monthName = (m: string) => new Date(m + '-01T00:00:00').toLocaleDateString(undefined, { month: 'short' });
const useFarm = () => { const { me, farmId } = useAuth(); const farms = me?.farms || []; const [f, setF] = useState<number>(farmId || farms[0]?.id || 0); return { farms, f, setF }; };
const FarmSelect = ({ farms, f, setF }: { farms: { id: number; name: string }[]; f: number; setF: (n: number) => void }) =>
  farms.length > 1 ? <select value={f} onChange={e => setF(Number(e.target.value))} aria-label="Farm">{farms.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select> : null;
function Bars({ rows, keys, colors, fmt }: { rows: any[]; keys: string[]; colors: string[]; fmt: (n: number) => string }) {
  const max = Math.max(1, ...rows.flatMap(r => keys.map(k => r[k] || 0)));
  return <><div className="chart" role="img" aria-label="Bar chart">{rows.map(r => <div className="col" key={r.month}><div className="bars">{keys.map((k, i) =>
    <div key={k} className="b" style={{ height: `${((r[k] || 0) / max) * 100}%`, background: colors[i] }} title={`${monthName(r.month)}: ${fmt(r[k] || 0)}`} />)}</div></div>)}</div>
    <div className="chart-x">{rows.map(r => <small key={r.month}>{monthName(r.month)}</small>)}</div></>;
}

// ============================ WEATHER AND WATER ============================
export function Weather() {
  const { can } = useAuth(); const toast = useToast(); const fp = useFarm(); const [tab, setTab] = useState('wx'); const [m, setM] = useState<any>(null);
  const ov = useLoad(() => (fp.f ? get('/weather/overview?farm_id=' + fp.f) : Promise.resolve(null)), [fp.f]);
  const rd = useLoad(() => (fp.f && tab === 'rain' ? get('/weather/readings?farm_id=' + fp.f) : Promise.resolve([])), [fp.f, tab]);
  const ws = useLoad(() => (tab === 'water' || m?.k === 'irr' ? get('/water/sources') : Promise.resolve([])), [tab, m?.k]);
  const irr = useLoad(() => (tab === 'irr' ? get('/water/irrigation') : Promise.resolve([])), [tab]);
  const soil = useLoad(() => (tab === 'soil' ? get('/soil/tests') : Promise.resolve([])), [tab]);
  const fields = useLoad(() => (can('crops.read') ? get('/crops/fields') : Promise.resolve([])), []);
  const fieldOpts = (fields.data || []).filter((x: any) => x.active).map((x: any) => ({ value: x.id, label: `${x.farm_name} — ${x.code} ${x.name}` }));
  const refresh = async () => { try { await post('/weather/refresh', { farm_id: fp.f }); toast('Forecast updated'); ov.reload(); } catch (e) { toast(errMsg(e), 'err'); } };
  return <><div className="bar"><Tabs tabs={[['wx', 'Weather'], ['rain', 'Rain gauge'], ['water', 'Water sources'], ['irr', 'Irrigation'], ['soil', 'Soil tests'], ...(can('settings.manage') ? [['set', 'Settings'] as [string, string]] : [])]} cur={tab} set={setTab} />
    <span style={{ flex: 1 }} /><FarmSelect {...fp} />
    {can('weather.write') && tab === 'wx' && <button className="btn primary" onClick={() => setM({ k: 'rain' })}><Icon name="cloud" size={18} />Record rain</button>}</div>
    {tab === 'wx' && <Load r={ov}>{o => !o ? null : <>
      <div className="cards"><Card icon="cloud" l="Rain, last 7 days" v={`${num(o.rain_7d, 1)} mm`} /><Card icon="cloud" l="Rain, last 30 days" v={`${num(o.rain_30d, 1)} mm`} />
        <Card icon="chart" l="Rain this year" v={`${num(o.rain_ytd, 1)} mm`} /><Card icon="sun" l="Days since rain" v={o.days_since_rain ?? '—'} kind={(o.days_since_rain ?? 0) > 14 ? 'warn' : 'good'} n="1 mm or more" /></div>
      <div className="grid2">
        <div className="panel"><h3><Icon name="sun" size={18} />Next days and spraying</h3>
          {!o.settings.enabled ? <p className="muted">Forecasts are switched off. {can('settings.manage') ? 'Switch them on under Settings.' : 'An administrator can switch them on.'} Rain-gauge readings below always work.</p>
            : o.farm.latitude == null ? <p className="muted">Add this farm's GPS position on the Farms page to get its forecast.</p>
              : o.forecast.length === 0 ? <p className="muted">No forecast yet. {can('weather.write') && <button className="btn sm" onClick={refresh}>Get forecast</button>}</p>
                : <><ul className="fc">{o.forecast.map((x: any) => <li key={x.forecast_date}><b>{new Date(x.forecast_date + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' })}</b>
                  <span>{num(x.temp_min, 0)}–{num(x.temp_max, 0)}°C</span><span><Icon name="cloud" size={14} className="inline" /> {num(x.rain_mm, 1)} mm · {num(x.rain_prob, 0)}%</span><span>wind {num(x.wind_kmh, 0)} km/h</span>
                  {x.spray_ok ? <Badge v="Good to spray" kind="ok" /> : <span title={x.spray_note}><Badge v="Don't spray" kind="bad" /></span>}</li>)}</ul>
                  <p className="muted">Spray advice: no more than {o.settings.spray_rain_limit_mm} mm rain, under 60% chance of rain and wind under {o.settings.spray_wind_limit_kmh} km/h. Forecast from Open-Meteo, updated {o.forecast_fetched_at ? new Date(o.forecast_fetched_at).toLocaleString() : '—'}.
                    {can('weather.write') && <> <button className="btn sm" onClick={refresh}>Update now</button></>}</p></>}</div>
        <div className="panel"><h3><Icon name="chart" size={18} />Rain by month, this year (mm)</h3>
          {o.months.length ? <Bars rows={o.months} keys={['rain_mm']} colors={['var(--k-sky)']} fmt={n => `${num(n, 1)} mm`} /> : <p className="muted">No rain recorded this year yet.</p>}</div></div>
      <div className="panel mt"><h3>Last 30 days</h3><Table name="weather-30d" search={false} rows={o.recent} cols={[{ key: 'd', label: 'Date' }, { key: 'rain', label: 'Rain (mm)', right: true, render: (x: any) => (x.rain == null ? '' : num(x.rain, 1)) },
        { key: 'manual', label: 'From', render: (x: any) => (x.manual ? 'Rain gauge' : 'Forecast service') }, { key: 't', label: 'Temperature', render: (x: any) => (x.tmin == null ? '' : `${num(x.tmin, 0)}–${num(x.tmax, 0)}°C`) }]} /></div></>}</Load>}
    {tab === 'rain' && <Load r={rd}>{rows => <Table name="rain-gauge" rows={rows} empty="No rain-gauge readings yet." cols={[{ key: 'reading_date', label: 'Date' }, { key: 'rain_mm', label: 'Rain (mm)', right: true }, { key: 'temp_min', label: 'Min °C', right: true }, { key: 'temp_max', label: 'Max °C', right: true },
      { key: 'humidity_pct', label: 'Humidity %', right: true }, { key: 'notes', label: 'Notes' }, { key: 'user_name', label: 'Recorded by' }]} />}</Load>}
    {tab === 'water' && <><div className="bar">{can('weather.write') && <button className="btn primary" onClick={() => setM({ k: 'src' })}><Icon name="plus" size={18} />Add water source</button>}</div>
      <Load r={ws}>{rows => <Table name="water-sources" rows={rows} empty="No water sources yet." cols={[{ key: 'name', label: 'Source' }, { key: 'type', label: 'Type', render: (x: any) => label(x.type) }, { key: 'farm_name', label: 'Farm' },
        { key: 'last', label: 'Last reading', render: (x: any) => (x.last ? `${x.last.reading_date}: ${x.last.meter_m3 != null ? num(x.last.meter_m3) + ' m³' : ''}${x.last.level_pct != null ? ` ${x.last.level_pct}% full` : ''}` : '—') },
        { key: 'avg_m3_per_day', label: 'Use (m³/day)', right: true, render: (x: any) => (x.avg_m3_per_day == null ? '' : num(x.avg_m3_per_day, 2)) },
        ...(can('weather.write') ? [{ key: 'a', label: '', render: (x: any) => <button className="btn sm" onClick={() => setM({ k: 'wr', x })}>Add reading</button> }] : [])]} />}</Load></>}
    {tab === 'irr' && <><div className="bar">{can('weather.write') && <button className="btn primary" onClick={() => setM({ k: 'irr' })}><Icon name="plus" size={18} />Record irrigation</button>}</div>
      <Load r={irr}>{rows => <Table name="irrigation" rows={rows} empty="No irrigation recorded." cols={[{ key: 'event_date', label: 'Date' }, { key: 'field_name', label: 'Field', render: (x: any) => `${x.field_code} ${x.field_name}` }, { key: 'cycle_no', label: 'Crop cycle' },
        { key: 'method', label: 'Method', render: (x: any) => label(x.method) }, { key: 'hours', label: 'Hours', right: true }, { key: 'volume_m3', label: 'Water (m³)', right: true }, { key: 'mm', label: 'Depth (mm)', right: true, render: (x: any) => (x.volume_m3 ? num(x.volume_m3 / (x.area_hectares * 10), 1) : '') },
        { key: 'source_name', label: 'Source' }]} />}</Load></>}
    {tab === 'soil' && <><div className="bar">{can('weather.write') && <button className="btn primary" onClick={() => setM({ k: 'soil' })}><Icon name="plus" size={18} />Add soil test</button>}</div>
      <Load r={soil}>{rows => <Table name="soil-tests" rows={rows} empty="No soil tests yet." cols={[{ key: 'sample_date', label: 'Sampled' }, { key: 'field_name', label: 'Field', render: (x: any) => `${x.field_code} ${x.field_name}` }, { key: 'farm_name', label: 'Farm' },
        { key: 'ph', label: 'pH', right: true, render: (x: any) => x.ph == null ? '' : <span className={x.ph < 5.5 || x.ph > 7.5 ? 'warn-text' : ''}>{x.ph}</span> }, { key: 'organic_matter_pct', label: 'Org. matter %', right: true }, { key: 'nitrogen_pct', label: 'N %', right: true },
        { key: 'phosphorus_ppm', label: 'P ppm', right: true }, { key: 'potassium_ppm', label: 'K ppm', right: true }, { key: 'lab', label: 'Lab' }]} />}</Load></>}
    {tab === 'set' && <WeatherSettings />}
    {m?.k === 'rain' && <FormModal title="Rain gauge reading" onClose={() => setM(null)} initial={{ reading_date: today() }} fields={[{ name: 'reading_date', label: 'Date (rain in the 24 hours to the morning)', type: 'date', required: true }, { name: 'rain_mm', label: 'Rain (mm)', type: 'number', required: true },
      { name: 'temp_min', label: 'Min °C', type: 'number', nullable: true }, { name: 'temp_max', label: 'Max °C', type: 'number', nullable: true }, { name: 'humidity_pct', label: 'Humidity %', type: 'number', nullable: true }, { name: 'notes', label: 'Notes', full: true }]}
      onSubmit={async v => { await post('/weather/readings', { ...v, farm_id: fp.f }); toast('Reading saved'); ov.reload(); rd.reload(); }} />}
    {m?.k === 'src' && <FormModal title="Add water source" onClose={() => setM(null)} initial={{ farm_id: fp.f, type: 'BOREHOLE' }} fields={[{ name: 'name', label: 'Name', required: true }, { name: 'farm_id', label: 'Farm', type: 'select', required: true, options: fp.farms.map(x => ({ value: x.id, label: x.name })) },
      { name: 'type', label: 'Type', type: 'select', required: true, options: ['BOREHOLE', 'WELL', 'DAM', 'RIVER', 'MAINS', 'RAINWATER', 'OTHER'].map(x => ({ value: x, label: label(x) })) }, { name: 'capacity_m3', label: 'Storage capacity (m³)', type: 'number', nullable: true },
      { name: 'has_meter', label: 'Has a water meter', type: 'checkbox' }, { name: 'notes', label: 'Notes', full: true }]} onSubmit={async v => { await post('/water/sources', v); toast('Water source added'); ws.reload(); }} />}
    {m?.k === 'wr' && <FormModal title={`Reading — ${m.x.name}`} onClose={() => setM(null)} initial={{ reading_date: today() }} fields={[{ name: 'reading_date', label: 'Date', type: 'date', required: true }, ...(m.x.has_meter ? [{ name: 'meter_m3', label: 'Meter (m³)', type: 'number', nullable: true } as Field] : []),
      { name: 'level_pct', label: 'Level (% full)', type: 'number', nullable: true }, { name: 'notes', label: 'Notes', full: true }]} onSubmit={async v => { await post(`/water/sources/${m.x.id}/readings`, v); toast('Reading saved'); ws.reload(); }} />}
    {m?.k === 'irr' && <FormModal title="Record irrigation" onClose={() => setM(null)} initial={{ event_date: today(), method: 'DRIP' }} fields={[{ name: 'field_id', label: 'Field', type: 'select', required: true, options: fieldOpts }, { name: 'event_date', label: 'Date', type: 'date', required: true },
      { name: 'method', label: 'Method', type: 'select', required: true, options: ['DRIP', 'SPRINKLER', 'FURROW', 'HOSE', 'CAN', 'OTHER'].map(x => ({ value: x, label: label(x) })) }, { name: 'hours', label: 'Hours', type: 'number', nullable: true }, { name: 'volume_m3', label: 'Water used (m³)', type: 'number', nullable: true },
      { name: 'source_id', label: 'Water source', type: 'select', options: (ws.data || []).map((x: any) => ({ value: x.id, label: `${x.farm_name} — ${x.name}` })) }, { name: 'notes', label: 'Notes', full: true }]}
      onSubmit={async v => { await post('/water/irrigation', v); toast('Irrigation recorded'); irr.reload(); }} />}
    {m?.k === 'soil' && <FormModal title="Soil test results" onClose={() => setM(null)} initial={{ sample_date: today() }} fields={[{ name: 'field_id', label: 'Field', type: 'select', required: true, options: fieldOpts }, { name: 'sample_date', label: 'Sampled on', type: 'date', required: true },
      { name: 'ph', label: 'pH', type: 'number', nullable: true }, { name: 'organic_matter_pct', label: 'Organic matter %', type: 'number', nullable: true }, { name: 'nitrogen_pct', label: 'Nitrogen %', type: 'number', nullable: true }, { name: 'phosphorus_ppm', label: 'Phosphorus (ppm)', type: 'number', nullable: true },
      { name: 'potassium_ppm', label: 'Potassium (ppm)', type: 'number', nullable: true }, { name: 'ec_ds_m', label: 'EC (dS/m)', type: 'number', nullable: true }, { name: 'lab', label: 'Laboratory' }, { name: 'notes', label: 'Notes / recommendations', type: 'textarea' }]}
      onSubmit={async v => { await post('/soil/tests', v); toast('Soil test saved'); soil.reload(); }} />}
  </>;
}
function WeatherSettings() {
  const toast = useToast(); const r = useLoad(() => get('/weather/settings'), []); const [v, setV] = useState<any>(null);
  if (r.data && !v) setV({ enabled: r.data.enabled, spray_wind_limit_kmh: r.data.spray_wind_limit_kmh, spray_rain_limit_mm: r.data.spray_rain_limit_mm });
  if (!v) return <Load r={r}>{() => null}</Load>;
  return <form className="panel" onSubmit={async e => { e.preventDefault(); try { await put('/weather/settings', { ...v, provider: v.enabled ? 'OPEN_METEO' : null, spray_wind_limit_kmh: Number(v.spray_wind_limit_kmh), spray_rain_limit_mm: Number(v.spray_rain_limit_mm) }); toast('Saved'); r.reload(); } catch (er) { toast(errMsg(er), 'err'); } }}>
    <h3><Icon name="cloud" size={18} />Weather forecasts</h3>
    <p className="muted">Forecasts come from <b>Open-Meteo</b>. It needs no account or key. When switched on, the server sends each farm's GPS position to Open-Meteo every few hours; nothing else is sent. Open-Meteo's free service is for non-commercial use — for a commercial farm business, check their terms and take their paid plan if needed.</p>
    <label className="f ck"><input type="checkbox" checked={v.enabled} onChange={e => setV({ ...v, enabled: e.target.checked })} />Switch forecasts on</label>
    <div className="form"><label className="f">Do not spray above wind (km/h)<input type="number" step="any" value={v.spray_wind_limit_kmh} onChange={e => setV({ ...v, spray_wind_limit_kmh: e.target.value })} /></label>
      <label className="f">Do not spray if rain over (mm)<input type="number" step="any" value={v.spray_rain_limit_mm} onChange={e => setV({ ...v, spray_rain_limit_mm: e.target.value })} /></label></div>
    <div className="row mt"><button className="btn primary">Save</button></div></form>;
}

// ============================ REPORTS ============================
export function Reports() {
  const { can } = useAuth(); const [tab, setTab] = useState(can('accounting.read') ? 'ent' : can('crops.read') ? 'crops' : 'sales'); const yr = today().slice(0, 4);
  const [from, setFrom] = useState(yr + '-01-01'); const [to, setTo] = useState(today()); const p = qs({ from, to });
  const ent = useLoad(() => (tab === 'ent' ? get('/bi/enterprise' + p) : Promise.resolve(null)), [tab, p]);
  const crops = useLoad(() => (tab === 'crops' ? get('/crops/cycles') : Promise.resolve([])), [tab]);
  const flocks = useLoad(() => (tab === 'poultry' ? get('/poultry/flocks') : Promise.resolve([])), [tab]);
  const sales = useLoad(() => (tab === 'sales' ? get('/bi/sales' + p) : Promise.resolve(null)), [tab, p]);
  const buy = useLoad(() => (tab === 'buy' ? get('/bi/purchases' + p) : Promise.resolve(null)), [tab, p]);
  const lab = useLoad(() => (tab === 'lab' ? get('/bi/labour' + p) : Promise.resolve(null)), [tab, p]);
  const eq = useLoad(() => (tab === 'eq' ? get('/bi/equipment' + p) : Promise.resolve(null)), [tab, p]);
  const tabs: [string, string][] = [...(can('accounting.read') ? [['ent', 'Profit by enterprise'] as [string, string]] : []), ...(can('crops.read') ? [['crops', 'Crops'] as [string, string]] : []), ...(can('poultry.read') ? [['poultry', 'Poultry'] as [string, string]] : []),
    ...(can('sales.read') ? [['sales', 'Sales'] as [string, string]] : []), ...(can('procurement.read') ? [['buy', 'Purchases'] as [string, string]] : []), ...(can('payroll.read') ? [['lab', 'Labour'] as [string, string]] : []), ...(can('equipment.read') ? [['eq', 'Machinery'] as [string, string]] : [])];
  return <><div className="bar"><Tabs tabs={tabs} cur={tab} set={setTab} /><span style={{ flex: 1 }} />{!['crops', 'poultry'].includes(tab) && <><input type="date" value={from} onChange={e => setFrom(e.target.value)} aria-label="From" /><input type="date" value={to} onChange={e => setTo(e.target.value)} aria-label="To" /></>}</div>
    {tab === 'ent' && <Load r={ent}>{d => !d ? null : <>
      <div className="cards"><Card icon="cedi" l="Income" v={money(d.enterprises.reduce((a: number, x: any) => a + x.income, 0))} kind="good" /><Card icon="wallet" l="Costs" v={money(d.enterprises.reduce((a: number, x: any) => a + x.expenses, 0))} />
        <Card icon="chart" l="Result" v={money(d.enterprises.reduce((a: number, x: any) => a + x.result, 0))} kind={d.enterprises.reduce((a: number, x: any) => a + x.result, 0) >= 0 ? 'good' : 'bad'} /></div>
      <div className="panel"><h3>Income and costs by month</h3><Bars rows={d.months} keys={['income', 'expenses']} colors={['var(--k-leaf)', 'var(--k-harvest)']} fmt={money} />
        <div className="legend"><span><i style={{ background: 'var(--k-leaf)' }} />Income</span><span><i style={{ background: 'var(--k-harvest)' }} />Costs</span></div></div>
      <div className="mt"><Table name="profit-by-enterprise" rows={d.enterprises} cols={[{ key: 'name', label: 'Enterprise (cost centre)' }, { key: 'income', label: 'Income', right: true, render: (x: any) => money(x.income) }, { key: 'expenses', label: 'Costs', right: true, render: (x: any) => money(x.expenses) },
        { key: 'result', label: 'Result', right: true, render: (x: any) => <b className={x.result < 0 ? 'err-text' : ''}>{money(x.result)}</b> }, { key: 'margin_pct', label: 'Margin', right: true, render: (x: any) => (x.margin_pct == null ? '' : `${x.margin_pct}%`) }]} /></div>
      <p className="muted">Costs not tagged to an enterprise show as “Not assigned”. Tag costs with a cost centre when posting to see a truer picture.</p></>}</Load>}
    {tab === 'crops' && <Load r={crops}>{rows => <Table name="crop-performance" rows={rows} cols={[{ key: 'cycle_no', label: 'Cycle' }, { key: 'crop_name', label: 'Crop' }, { key: 'field_name', label: 'Field' }, { key: 'season', label: 'Season' }, { key: 'area_hectares', label: 'Hectares', right: true },
      { key: 'total_cost', label: 'Cost', right: true, render: (x: any) => money(x.total_cost) }, { key: 'cost_per_ha', label: 'Cost/ha', right: true, render: (x: any) => money(x.cost_per_ha) }, { key: 'harvested_qty', label: 'Harvested', right: true, render: (x: any) => `${num(x.harvested_qty)} ${x.harvest_unit}` },
      { key: 'yield_per_ha', label: 'Yield/ha', right: true, render: (x: any) => <span className={x.target_yield_per_ha && x.harvested_qty && x.yield_per_ha < x.target_yield_per_ha ? 'warn-text' : ''}>{num(x.yield_per_ha)}{x.target_yield_per_ha ? ` / ${num(x.target_yield_per_ha)}` : ''}</span> },
      { key: 'cost_per_unit', label: 'Cost per unit', right: true, render: (x: any) => (x.cost_per_unit == null ? '' : money(x.cost_per_unit)) }, { key: 'labour_hours', label: 'Labour (h)', right: true }, { key: 'status', label: 'Status', render: (x: any) => <Badge v={x.status} /> }]} />}</Load>}
    {tab === 'poultry' && <Load r={flocks}>{rows => <Table name="flock-performance" rows={rows} cols={[{ key: 'flock_no', label: 'Flock' }, { key: 'purpose', label: 'Type', render: (x: any) => label(x.purpose) }, { key: 'age_weeks', label: 'Age (wks)', right: true },
      { key: 'birds_now', label: 'Birds', right: true }, { key: 'livability_pct', label: 'Livability', right: true, render: (x: any) => `${x.livability_pct}%` }, { key: 'hen_day_pct_7d', label: 'Lay rate (7 d)', right: true, render: (x: any) => (x.hen_day_pct_7d == null ? '' : `${x.hen_day_pct_7d}%`) },
      { key: 'eggs_total', label: 'Eggs', right: true, render: (x: any) => num(x.eggs_total) }, { key: 'feed_total_kg', label: 'Feed (kg)', right: true, render: (x: any) => num(x.feed_total_kg) },
      { key: 'fpd', label: 'Feed per dozen (kg)', right: true, render: (x: any) => (x.eggs_total ? num(x.feed_total_kg / (x.eggs_total / 12), 2) : '') }, { key: 'fcr', label: 'FCR', right: true, render: (x: any) => (x.fcr ?? '') },
      { key: 'feed_cost', label: 'Feed cost', right: true, render: (x: any) => money(x.feed_cost) }]} />}</Load>}
    {tab === 'sales' && <Load r={sales}>{d => !d ? null : <>
      <div className="cards"><Card icon="cart" l="Sales" v={money(d.total)} n={`${d.invoices} invoices`} kind="good" /><Card icon="box" l="Cost of stock sold" v={money(d.cost_of_stock_sold)} /><Card icon="alert" l="Credit notes" v={money(d.credit_notes)} kind={d.credit_notes ? 'warn' : 'good'} /></div>
      <div className="panel"><h3>Sales by month</h3><Bars rows={d.months} keys={['amount']} colors={['var(--k-leaf)']} fmt={money} /></div>
      <div className="grid2 mt"><div><h3>By product</h3><Table name="sales-by-product" search={false} rows={d.by_product} cols={[{ key: 'name', label: 'Product' }, { key: 'qty', label: 'Qty', right: true, render: (x: any) => num(x.qty) }, { key: 'amount', label: 'Sales', right: true, render: (x: any) => money(x.amount) }]} /></div>
        <div><h3>By customer</h3><Table name="sales-by-customer" search={false} rows={d.by_customer} cols={[{ key: 'name', label: 'Customer' }, { key: 'amount', label: 'Sales', right: true, render: (x: any) => money(x.amount) }]} /></div></div></>}</Load>}
    {tab === 'buy' && <Load r={buy}>{d => !d ? null : <><div className="cards"><Card icon="truck" l="Supplier bills" v={money(d.total)} /></div>
      <div className="grid2"><div><h3>By supplier</h3><Table name="purchases-by-supplier" search={false} rows={d.by_supplier} cols={[{ key: 'name', label: 'Supplier' }, { key: 'bills', label: 'Bills', right: true }, { key: 'amount', label: 'Amount', right: true, render: (x: any) => money(x.amount) }, { key: 'variance', label: 'Price differences', right: true, render: (x: any) => money(x.variance) }]} /></div>
        <div><h3>Goods received by item</h3><Table name="purchases-by-item" search={false} rows={d.by_item} cols={[{ key: 'name', label: 'Item' }, { key: 'qty', label: 'Qty', right: true, render: (x: any) => num(x.qty) }, { key: 'avg_price', label: 'Avg price', right: true, render: (x: any) => (x.avg_price == null ? '' : money(x.avg_price)) }, { key: 'value', label: 'Value', right: true, render: (x: any) => money(x.value) }]} /></div></div></>}</Load>}
    {tab === 'lab' && <Load r={lab}>{d => !d ? null : <div className="grid2"><div><h3>Payroll cost</h3><Table name="labour-cost" search={false} rows={d.payroll} empty="No approved payroll in this period." cols={[{ key: 'period', label: 'Month' }, { key: 'farm', label: 'Farm' }, { key: 'staff', label: 'Staff', right: true },
      { key: 'gross', label: 'Gross pay', right: true, render: (x: any) => money(x.gross) }, { key: 'total_cost', label: 'Total cost', right: true, render: (x: any) => money(x.total_cost) }]} /></div>
      <div><h3>Field labour hours by crop cycle</h3><Table name="field-hours" search={false} rows={d.field_hours} cols={[{ key: 'cycle_no', label: 'Cycle' }, { key: 'crop', label: 'Crop' }, { key: 'h', label: 'Hours', right: true, render: (x: any) => num(x.h) }]} /></div></div>}</Load>}
    {tab === 'eq' && <Load r={eq}>{d => !d ? null : <Table name="machinery-cost" rows={d.assets} cols={[{ key: 'name', label: 'Machine' }, { key: 'fuel_litres', label: 'Fuel (L)', right: true, render: (x: any) => num(x.fuel_litres) }, { key: 'fuel_cost', label: 'Fuel', right: true, render: (x: any) => money(x.fuel_cost) },
      { key: 'parts_cost', label: 'Parts', right: true, render: (x: any) => money(x.parts_cost) }, { key: 'repairs_outside', label: 'Mechanics', right: true, render: (x: any) => money(x.repairs_outside) }, { key: 'depreciation', label: 'Depreciation', right: true, render: (x: any) => money(x.depreciation) },
      { key: 'total_cost', label: 'Total', right: true, render: (x: any) => <b>{money(x.total_cost)}</b> }, { key: 'breakdowns', label: 'Breakdowns', right: true }, { key: 'downtime_hours', label: 'Downtime (h)', right: true }]} />}</Load>}
  </>;
}

// ============================ AI ASSISTANT ============================
const EXAMPLES = ['How many eggs did we collect last week, and is lay rate going up or down?', 'Which customers owe us money and how much is overdue?', 'What did we spend most on in the last three months?', 'Which machines need attention?', 'Summarise the farm\'s position this month in five bullet points.'];
export function Assistant() {
  const toast = useToast(); const st = useLoad(() => get('/ai/status'), []); const hist = useLoad(() => get('/ai/history'), []); const [qn, setQn] = useState(''); const [busy, setBusy] = useState(false); const [ans, setAns] = useState<any>(null);
  const ask = async (q: string) => { if (q.trim().length < 3) return; setBusy(true); setAns(null); try { const a = await post('/ai/ask', { question: q }); setAns({ q, a: a.answer }); setQn(''); hist.reload(); } catch (e) { toast(errMsg(e), 'err'); } finally { setBusy(false); } };
  return <Load r={st}>{s => !s.enabled ? <div className="panel empty"><span className="fi"><Icon name="spark" /></span><div><b>The AI assistant is ready but not connected</b>
    <p className="muted">It answers questions using only your own farm records, and only the records the person asking is allowed to see. To switch it on, an administrator adds these settings to the server (on Render: the service's <i>Environment</i> page), then restarts it:</p>
    <pre className="code">AI_PROVIDER = anthropic   (or openai){'\n'}AI_API_KEY  = your key from console.anthropic.com or platform.openai.com{'\n'}AI_MODEL    = optional, to choose a model</pre>
    <p className="muted">The key stays on the server and is never stored in the database or shown in the app. Each question sends a summary of the records you can see to the AI company you choose.</p></div></div>
    : <><div className="panel"><h3><Icon name="spark" size={18} />Ask about your farm</h3>
      <form className="ask" onSubmit={e => { e.preventDefault(); void ask(qn); }}><textarea rows={2} value={qn} onChange={e => setQn(e.target.value)} placeholder="e.g. How is the layer flock doing compared with last week?" maxLength={1000} aria-label="Your question" />
        <button className="btn primary" disabled={busy || qn.trim().length < 3}>{busy ? 'Thinking…' : 'Ask'}</button></form>
      <div className="chips">{EXAMPLES.map(x => <button key={x} type="button" className="chip" disabled={busy} onClick={() => { setQn(x); void ask(x); }}>{x}</button>)}</div>
      {ans && <div className="answer"><small className="muted">{ans.q}</small><div className="pre">{ans.a}</div></div>}
      <p className="muted small">Answers come from {s.provider === 'anthropic' ? 'Anthropic' : 'OpenAI'} ({s.model}) using your records. Check important figures in the reports before acting on them.</p></div>
      <Load r={hist}>{rows => rows.length > 0 && <div className="panel mt"><h3>Your recent questions</h3><ul className="feed">{rows.map((h: any) => <li key={h.id}><div><b>{h.question}</b><small className="pre">{h.ok ? h.answer : `Not answered: ${h.error}`}</small><small className="muted">{h.created_at}</small></div></li>)}</ul></div>}</Load></>}</Load>;
}

// ============================ FIELD APP ============================
type Pos = { lat: number; lng: number; acc: number };
function useGps(on: boolean) {
  const [pos, setPos] = useState<Pos | null>(null); const [err, setErr] = useState('');
  useEffect(() => { if (!on || !navigator.geolocation) { if (on) setErr('This device has no GPS.'); return; }
    const id = navigator.geolocation.watchPosition(p => { setErr(''); setPos({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }); }, e => setErr(e.message || 'GPS not available'), { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
    return () => navigator.geolocation.clearWatch(id); }, [on]);
  return { pos, err };
}
const metres = (a: Pos, b: Pos) => { const R = 6371000, dLat = (b.lat - a.lat) * Math.PI / 180, dLng = (b.lng - a.lng) * Math.PI / 180 * Math.cos(a.lat * Math.PI / 180); return R * Math.sqrt(dLat * dLat + dLng * dLng); };
const areaHa = (pts: Pos[]) => { if (pts.length < 3) return 0; const R = 6371008.8, lat0 = pts.reduce((a, p) => a + p.lat, 0) / pts.length * Math.PI / 180; const xy = pts.map(p => [R * p.lng * Math.PI / 180 * Math.cos(lat0), R * p.lat * Math.PI / 180]);
  let s = 0; for (let i = 0; i < xy.length; i++) { const [x1, y1] = xy[i], [x2, y2] = xy[(i + 1) % xy.length]; s += x1 * y2 - x2 * y1; } return Math.abs(s) / 2 / 10000; };

export function FieldApp() {
  const { can, me } = useAuth(); const toast = useToast(); const [online, setOnline] = useState(navigator.onLine); const [box, setBox] = useState(outbox()); const [form, setForm] = useState('');
  const [lists, setLists] = useState<any>(() => ({ flocks: cacheGet('flocks') || [], cycles: cacheGet('cycles') || [], animals: cacheGet('animals') || [], fields: cacheGet('fields') || [] }));
  useEffect(() => { const a = () => setOnline(true), b = () => setOnline(false); window.addEventListener('online', a); window.addEventListener('offline', b); const off = onOutbox(() => setBox(outbox())); return () => { window.removeEventListener('online', a); window.removeEventListener('offline', b); off(); }; }, []);
  const sync = async () => {
    try { const [flocks, cycles, animals, fields] = await Promise.all([can('poultry.read') ? get('/poultry/flocks?status=ACTIVE') : [], can('crops.read') ? get('/crops/cycles?status=OPEN') : [], can('livestock.read') ? get('/livestock/animals') : [], can('crops.read') ? get('/crops/fields') : []]);
      const slim = { flocks: flocks.map((x: any) => ({ id: x.id, flock_no: x.flock_no, farm_id: x.farm_id, label: `${x.flock_no} · ${x.house_name || x.farm_name} · ${x.birds_now} birds` })), cycles: cycles.map((x: any) => ({ id: x.id, label: `${x.cycle_no} · ${x.crop_name} · ${x.field_name}` })),
        animals: animals.map((x: any) => ({ id: x.id, label: `${x.tag_no}${x.name ? ' ' + x.name : ''} · ${label(x.species)}` })), fields: fields.filter((x: any) => x.active).map((x: any) => ({ id: x.id, farm_id: x.farm_id, label: `${x.code} ${x.name} (${x.area_hectares} ha)`, area: x.area_hectares })) };
      Object.entries(slim).forEach(([k, v]) => cacheSet(k, v)); setLists(slim); const r = await flush(); toast(`Up to date${r.sent ? ` — ${r.sent} saved record(s) sent` : ''}${r.failed ? `, ${r.failed} need attention` : ''}`); }
    catch (e) { toast(navigator.onLine ? errMsg(e) : 'No signal — using the lists saved on this phone', navigator.onLine ? 'err' : undefined); }
  };
  useEffect(() => { if (navigator.onLine) void sync(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const done = (r: 'sent' | 'queued', what: string) => { toast(r === 'sent' ? `${what} saved` : `${what} kept on this phone — it will send when there is signal`); setForm(''); };
  const farms = me?.farms || []; const pending = box.filter(x => !x.failed), failed = box.filter(x => x.failed);
  const tiles = [
    ...(can('weather.write') ? [{ k: 'rain', icon: 'cloud', t: 'Rain gauge', s: 'Morning rain reading' }] : []),
    ...(can('poultry.write') ? [{ k: 'flock', icon: 'poultry', t: 'Flock daily record', s: 'Deaths, feed, water, eggs' }] : []),
    ...(can('crops.write') ? [{ k: 'crop', icon: 'crop', t: 'Field activity', s: 'Spraying, weeding, scouting — with GPS' }] : []),
    ...(can('livestock.write') ? [{ k: 'weigh', icon: 'livestock', t: 'Weigh an animal', s: 'Weight and body condition' }] : []),
    ...(can('crops.write') ? [{ k: 'walk', icon: 'map', t: 'Walk a field boundary', s: 'Measure the real area with GPS' }] : []),
  ];
  return <div className="field">
    <div className={`netbar ${online ? 'on' : 'off'}`}><Icon name={online ? 'check' : 'alert'} size={16} />{online ? 'Online' : 'No signal — records are kept on this phone'}
      <span style={{ flex: 1 }} />{pending.length > 0 && <b>{pending.length} waiting to send</b>}<button className="btn sm" onClick={sync} disabled={!online}>Sync</button></div>
    <p className="muted small">Lists last saved on this phone: {cacheAge() ? new Date(cacheAge()!).toLocaleString() : 'never — open this page once with signal'}. Add this page to your home screen to use it like an app.</p>
    {!form && <div className="ftiles">{tiles.map(x => <button key={x.k} className="ftile" onClick={() => setForm(x.k)}><span className="fi"><Icon name={x.icon} /></span><b>{x.t}</b><small>{x.s}</small></button>)}
      {tiles.length === 0 && <p className="muted">Your role has no field capture permissions. Ask an administrator.</p>}</div>}
    {form === 'rain' && <FieldForm title="Rain gauge" onClose={() => setForm('')} initial={{ farm_id: farms[0]?.id, reading_date: today() }} fields={[{ name: 'farm_id', label: 'Farm', type: 'select', required: true, options: farms.map(f => ({ value: f.id, label: f.name })) },
      { name: 'reading_date', label: 'Date', type: 'date', required: true }, { name: 'rain_mm', label: 'Rain (mm)', type: 'number', required: true }, { name: 'notes', label: 'Notes' }]}
      onSubmit={async v => done(await capture('POST', '/weather/readings', v, `Rain ${v.rain_mm} mm on ${v.reading_date}`), 'Rain reading')} />}
    {form === 'flock' && <FieldForm title="Flock daily record" onClose={() => setForm('')} initial={{ record_date: today(), flock_id: lists.flocks[0]?.id }} fields={[{ name: 'flock_id', label: 'Flock', type: 'select', required: true, options: lists.flocks.map((x: any) => ({ value: x.id, label: x.label })) },
      { name: 'record_date', label: 'Date', type: 'date', required: true }, { name: 'mortality', label: 'Deaths', type: 'number' }, { name: 'culls', label: 'Culls', type: 'number' }, { name: 'feed_kg', label: 'Feed (kg)', type: 'number' }, { name: 'water_l', label: 'Water (litres)', type: 'number' },
      { name: 'eggs_total', label: 'Eggs collected', type: 'number' }, { name: 'eggs_damaged', label: 'Cracked / damaged', type: 'number' }, { name: 'notes', label: 'Notes' }]}
      onSubmit={async v => { const { flock_id, ...b } = v; const body = Object.fromEntries(Object.entries(b).map(([k, x]) => [k, x ?? (k === 'notes' ? null : 0)])); done(await capture('POST', `/poultry/flocks/${flock_id}/daily`, body, `Flock record ${v.record_date}`), 'Flock record'); }} />}
    {form === 'crop' && <CropActivity cycles={lists.cycles} onDone={done} onClose={() => setForm('')} />}
    {form === 'weigh' && <FieldForm title="Weigh an animal" onClose={() => setForm('')} initial={{ weigh_date: today() }} fields={[{ name: 'animal_id', label: 'Animal', type: 'select', required: true, options: lists.animals.map((x: any) => ({ value: x.id, label: x.label })) },
      { name: 'weigh_date', label: 'Date', type: 'date', required: true }, { name: 'weight_kg', label: 'Weight (kg)', type: 'number', required: true }, { name: 'body_condition', label: 'Body condition (1–5)', type: 'number', nullable: true }]}
      onSubmit={async v => { const { animal_id, ...b } = v; done(await capture('POST', `/livestock/animals/${animal_id}/weights`, b, `Weight ${v.weight_kg} kg`), 'Weight'); }} />}
    {form === 'walk' && <BoundaryWalk fields={lists.fields} onDone={done} onClose={() => setForm('')} />}
    {box.length > 0 && <div className="panel mt"><h3>Saved on this phone</h3><ul className="feed">{box.map(x => <li key={x.id}><div><b>{x.label}</b><small className={x.failed ? 'err-text' : 'muted'}>{x.failed ? `Not accepted: ${x.error}` : x.error ? `Waiting — ${x.error}` : 'Waiting for signal'} · {new Date(x.created_at).toLocaleString()}</small></div>
      <span className="row">{x.failed && <button className="btn sm" onClick={() => void retry(x.id)}>Try again</button>}<button className="btn sm" onClick={() => { if (window.confirm('Remove this record from the phone? It has not been saved to the system.')) discard(x.id); }}>Remove</button></span></li>)}</ul>
      {failed.length > 0 && <p className="muted small">Records that were not accepted usually clash with something already saved (for example a record for the same day). Fix it in the main system, then remove it here.</p>}</div>}
  </div>;
}
function FieldForm({ title, fields, initial, onSubmit, onClose, extra }: { title: string; fields: Field[]; initial?: any; onSubmit: (v: any) => Promise<void>; onClose: () => void; extra?: React.ReactNode }) {
  const toast = useToast(); const [v, setV] = useState<any>(() => Object.fromEntries(fields.map(f => [f.name, initial?.[f.name] ?? '']))); const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => { e.preventDefault(); setBusy(true);
    try { await onSubmit(Object.fromEntries(fields.map(f => [f.name, f.type === 'number' ? (v[f.name] === '' ? null : Number(v[f.name])) : f.type === 'select' ? (v[f.name] === '' ? null : Number(v[f.name]) || v[f.name]) : (v[f.name] === '' ? null : v[f.name])]))); } catch (er) { toast(errMsg(er), 'err'); } finally { setBusy(false); } };
  return <form className="panel ffrm" onSubmit={submit}><div className="row"><button type="button" className="btn sm ghost" onClick={onClose}><Icon name="chevron" size={16} className="flip" />Back</button><h3 style={{ margin: 0 }}>{title}</h3></div>
    {fields.map(f => <label key={f.name} className="f">{f.label}{f.required ? ' *' : ''}
      {f.type === 'select' ? <select required={f.required} value={v[f.name]} onChange={e => setV({ ...v, [f.name]: e.target.value })}><option value="">{f.options?.length ? 'Select…' : 'Nothing saved on this phone — sync first'}</option>{f.options?.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
        : <input type={f.type || 'text'} inputMode={f.type === 'number' ? 'decimal' : undefined} step={f.type === 'number' ? 'any' : undefined} required={f.required} value={v[f.name]} onChange={e => setV({ ...v, [f.name]: e.target.value })} />}</label>)}
    {extra}<button className="btn primary big" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button></form>;
}
function CropActivity({ cycles, onDone, onClose }: { cycles: any[]; onDone: (r: 'sent' | 'queued', w: string) => void; onClose: () => void }) {
  const { pos, err } = useGps(true);
  return <FieldForm title="Field activity" onClose={onClose} initial={{ activity_date: today(), type: 'SCOUTING', cycle_id: cycles[0]?.id }}
    fields={[{ name: 'cycle_id', label: 'Crop cycle', type: 'select', required: true, options: cycles.map(x => ({ value: x.id, label: x.label })) }, { name: 'activity_date', label: 'Date', type: 'date', required: true },
      { name: 'type', label: 'Activity', type: 'select', required: true, options: ['SCOUTING', 'SPRAYING', 'WEEDING', 'FERTILISING', 'IRRIGATION', 'PLANTING', 'GERMINATION_CHECK', 'LAND_PREPARATION', 'INSPECTION', 'OTHER'].map(x => ({ value: x, label: label(x) })) },
      { name: 'description', label: 'What was done', required: true }, { name: 'labour_hours', label: 'Labour hours', type: 'number' }, { name: 'findings', label: 'What you found (pests, disease…)' }]}
    extra={<p className="muted small"><Icon name="map" size={14} className="inline" /> {pos ? `GPS: ${pos.lat.toFixed(5)}, ${pos.lng.toFixed(5)} (±${Math.round(pos.acc)} m) — saved with the record` : err || 'Finding your position…'}</p>}
    onSubmit={async v => { const { cycle_id, ...b } = v; onDone(await capture('POST', `/crops/cycles/${cycle_id}/activities`, { ...b, labour_hours: b.labour_hours ?? 0, ...(pos ? { latitude: pos.lat, longitude: pos.lng, gps_accuracy_m: Math.round(pos.acc) } : {}) }, `${label(v.type)} ${v.activity_date}`), 'Field activity'); }} />;
}
function BoundaryWalk({ fields, onDone, onClose }: { fields: any[]; onDone: (r: 'sent' | 'queued', w: string) => void; onClose: () => void }) {
  const toast = useToast(); const [fid, setFid] = useState(''); const [walking, setWalking] = useState(false); const [pts, setPts] = useState<Pos[]>([]); const { pos, err } = useGps(true); const last = useRef<Pos | null>(null);
  useEffect(() => { if (!walking || !pos || pos.acc > 25) return; if (!last.current || metres(last.current, pos) >= 5) { last.current = pos; setPts(p => [...p, pos]); } }, [pos, walking]);
  const ha = useMemo(() => areaHa(pts), [pts]); const field = fields.find(x => String(x.id) === fid);
  const save = async (useArea: boolean) => { if (pts.length < 3) { toast('Walk all the way round first.', 'err'); return; }
    try { onDone(await capture('PUT', `/crops/fields/${fid}/boundary`, { points: pts.map(p => [Math.round(p.lat * 1e7) / 1e7, Math.round(p.lng * 1e7) / 1e7]), use_as_area: useArea }, `Boundary of ${field?.label} — ${num(ha, 2)} ha`), 'Field boundary'); } catch (e) { toast(errMsg(e), 'err'); } };
  return <div className="panel ffrm"><div className="row"><button type="button" className="btn sm ghost" onClick={onClose}><Icon name="chevron" size={16} className="flip" />Back</button><h3 style={{ margin: 0 }}>Walk a field boundary</h3></div>
    <label className="f">Field *<select value={fid} disabled={walking} onChange={e => setFid(e.target.value)}><option value="">{fields.length ? 'Select…' : 'Nothing saved on this phone — sync first'}</option>{fields.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}</select></label>
    <p className="muted small">{pos ? `GPS accuracy ±${Math.round(pos.acc)} m${pos.acc > 25 ? ' — too weak, move into the open' : ''}` : err || 'Finding your position…'}</p>
    <div className="walk"><b>{pts.length}</b><small>points</small><b>{num(ha, 2)} ha</b><small>{field ? `recorded: ${field.area} ha` : 'area so far'}</small></div>
    <p className="muted small">Stand at a corner, press Start, then walk slowly along the edge all the way round. A point is added every 5 metres. Press Finish back at the start.</p>
    {!walking ? <div className="row"><button className="btn primary big" disabled={!fid || !pos} onClick={() => { setPts(pos && pos.acc <= 25 ? [pos] : []); last.current = pos && pos.acc <= 25 ? pos : null; setWalking(true); }}>{pts.length ? 'Start again' : 'Start'}</button>
      {pts.length >= 3 && <><button className="btn big" onClick={() => void save(false)}>Save boundary</button><button className="btn big" onClick={() => void save(true)}>Save and use as field area</button></>}</div>
      : <div className="row"><button className="btn primary big" onClick={() => setWalking(false)}>Finish</button>{pos && <button className="btn big" onClick={() => { last.current = pos; setPts(p => [...p, pos]); }}>Add corner here</button>}</div>}
  </div>;
}
