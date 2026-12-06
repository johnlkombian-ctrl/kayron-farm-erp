import { useMemo, useState } from 'react';
import { get, money, num, post, put, qs, today } from '../api';
import { useAuth } from '../auth';
import { Badge, Card, Field, FormModal, Load, Modal, Table, Tabs, useLoad, useToast, errMsg } from '../ui';

const CATS = ['SEED', 'FERTILIZER', 'CHEMICAL', 'FEED', 'MEDICINE', 'VACCINE', 'FUEL', 'TOOLS', 'PACKAGING', 'SPARE_PARTS', 'PRODUCE', 'OTHER'];
const useRefs = () => {
  const items = useLoad(() => get('/inventory/items'), []); const locs = useLoad(() => get('/locations'), []);
  const wh = useMemo(() => (locs.data || []).filter((l: any) => ['WAREHOUSE', 'STORE'].includes(l.type) && l.active), [locs.data]);
  return { items: items.data || [], wh };
};
const whOpts = (wh: any[]) => wh.map(w => ({ value: w.id, label: `${w.farm_name} — ${w.name}` }));
const itemOpts = (it: any[]) => it.filter(i => i.active).map(i => ({ value: i.id, label: `${i.sku} — ${i.name} (${i.unit})` }));

export function Items() {
  const { can } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/inventory/items?include_inactive=1'), []); const [m, setM] = useState<any>(null);
  const fields: Field[] = [{ name: 'sku', label: 'SKU (blank = auto)' }, { name: 'name', label: 'Name', required: true }, { name: 'category', label: 'Category', type: 'select', required: true, options: CATS.map(c => ({ value: c, label: c })) }, { name: 'unit', label: 'Unit', required: true },
    { name: 'barcode', label: 'Barcode' }, { name: 'reorder_level', label: 'Reorder level', type: 'number' }, { name: 'min_stock', label: 'Minimum stock', type: 'number' }, { name: 'max_stock', label: 'Maximum stock', type: 'number' }, { name: 'withdrawal_days', label: 'Withdrawal period (days)', type: 'number' },
    { name: 'track_batch', label: 'Track batches', type: 'checkbox' }, { name: 'track_expiry', label: 'Track expiry', type: 'checkbox' }, { name: 'is_medicine', label: 'Veterinary medicine', type: 'checkbox' }, { name: 'active', label: 'Active', type: 'checkbox' }, { name: 'notes', label: 'Notes', type: 'textarea' }];
  const clean = (v: any) => ({ ...v, sku: v.sku || undefined, reorder_level: v.reorder_level ?? 0, min_stock: v.min_stock ?? 0, max_stock: v.max_stock ?? 0, withdrawal_days: Math.round(v.withdrawal_days ?? 0) });
  return <><div className="bar">{can('inventory.items') && <button className="btn primary" onClick={() => setM({})}>+ New item</button>}</div>
    <Load r={r}>{rows => <Table name="items" rows={rows} cols={[{ key: 'sku', label: 'SKU' }, { key: 'name', label: 'Item' }, { key: 'category', label: 'Category' }, { key: 'unit', label: 'Unit' }, { key: 'reorder_level', label: 'Reorder', right: true }, { key: 'track_expiry', label: 'Expiry', render: (x: any) => x.track_expiry ? 'Yes' : '—', csv: (x: any) => x.track_expiry ? 'Yes' : 'No' },
      { key: 'active', label: 'Status', render: (x: any) => <Badge v={x.active ? 'Active' : 'Inactive'} kind={x.active ? 'ok' : 'bad'} /> }, ...(can('inventory.items') ? [{ key: 'e', label: '', render: (x: any) => <button className="btn sm" onClick={() => setM(x)}>Edit</button> }] : [])]} />}</Load>
    {m && <FormModal title={m.id ? `Edit ${m.name}` : 'New item'} fields={fields} initial={m.id ? { ...m, track_batch: !!m.track_batch, track_expiry: !!m.track_expiry, is_medicine: !!m.is_medicine, active: !!m.active } : { unit: 'unit', active: true, category: 'OTHER' }} onClose={() => setM(null)}
      onSubmit={async v => { if (m.id) await put('/inventory/items/' + m.id, clean({ ...v, sku: v.sku || m.sku })); else await post('/inventory/items', clean(v)); toast('Item saved'); r.reload(); }} />}</>;
}

export function Stock() {
  const { farmId } = useAuth(); const r = useLoad(() => get('/inventory/stock' + qs({ farm_id: farmId })), [farmId]);
  return <Load r={r}>{rows => <Table name="stock-on-hand" rows={rows} cols={[{ key: 'sku', label: 'SKU' }, { key: 'item_name', label: 'Item' }, { key: 'farm_name', label: 'Farm' }, { key: 'warehouse_name', label: 'Warehouse' }, { key: 'batch_no', label: 'Batch' }, { key: 'expiry_date', label: 'Expiry' },
    { key: 'qty', label: 'Quantity', right: true, render: (x: any) => `${num(x.qty)} ${x.unit}`, csv: (x: any) => x.qty }, { key: 'status', label: 'Status', render: (x: any) => <Badge v={x.status} /> }]} />}</Load>;
}

function Movement({ kind }: { kind: 'receive' | 'issue' }) {
  const { items, wh } = useRefs(); const toast = useToast(); const [v, setV] = useState<any>({ movement_date: today(), type: kind === 'receive' ? 'RECEIPT' : 'ISSUE' }); const [busy, setBusy] = useState(false); const [last, setLast] = useState<any>(null);
  const batches = useLoad(() => (kind === 'issue' && v.item_id ? get('/inventory/stock' + qs({ item_id: v.item_id, warehouse_id: v.warehouse_id })) : Promise.resolve([])), [kind, v.item_id, v.warehouse_id]);
  const item = items.find((i: any) => String(i.id) === String(v.item_id)); const set = (k: string, x: any) => setV((p: any) => ({ ...p, [k]: x }));
  const submit = async (e: React.FormEvent) => { e.preventDefault(); setBusy(true);
    try { const body: any = { warehouse_id: +v.warehouse_id, item_id: +v.item_id, qty: +v.qty, movement_date: v.movement_date, reference: v.reference || null, notes: v.notes || null, type: v.type };
      if (kind === 'receive') Object.assign(body, { unit_cost: +v.unit_cost, batch_no: v.batch_no || null, expiry_date: v.expiry_date || null, supplier_name: v.supplier_name || null, credit_account_code: v.credit_account_code || undefined });
      else { if (v.batch_id) body.batch_id = +v.batch_id; body.related_activity = v.related_activity || null; body.cost_account_code = v.cost_account_code || undefined; }
      const out = await post('/inventory/' + kind, body); setLast(out); toast(kind === 'receive' ? 'Stock received' : 'Stock issued'); setV((p: any) => ({ ...p, qty: '', batch_no: '', notes: '', reference: '' })); batches.reload();
    } catch (x) { toast(errMsg(x), 'err'); } finally { setBusy(false); } };
  return <form className="panel glass" onSubmit={submit}><h3>{kind === 'receive' ? 'Receive stock into a warehouse' : 'Issue stock from a warehouse'}</h3>
    <div className="form">
      <label className="f">Warehouse *<select required value={v.warehouse_id || ''} onChange={e => set('warehouse_id', e.target.value)}><option value="">Select…</option>{whOpts(wh).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
      <label className="f">Item *<select required value={v.item_id || ''} onChange={e => set('item_id', e.target.value)}><option value="">Select…</option>{itemOpts(items).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
      <label className="f">Quantity *<input type="number" step="any" min="0" required value={v.qty || ''} onChange={e => set('qty', e.target.value)} /></label>
      <label className="f">Date *<input type="date" required value={v.movement_date} onChange={e => set('movement_date', e.target.value)} /></label>
      {kind === 'receive' ? <>
        <label className="f">Unit cost (GH₵) *<input type="number" step="any" min="0" required value={v.unit_cost || ''} onChange={e => set('unit_cost', e.target.value)} /></label>
        <label className="f">Type<select value={v.type} onChange={e => set('type', e.target.value)}><option value="RECEIPT">Purchase / receipt</option><option value="OPENING">Opening balance</option><option value="RETURN_IN">Return in</option></select></label>
        {item?.track_batch ? <label className="f">Batch number{item.track_expiry ? ' *' : ''}<input value={v.batch_no || ''} onChange={e => set('batch_no', e.target.value)} /></label> : null}
        {item?.track_expiry ? <label className="f">Expiry date *<input type="date" required value={v.expiry_date || ''} onChange={e => set('expiry_date', e.target.value)} /></label> : null}
        <label className="f">Supplier<input value={v.supplier_name || ''} onChange={e => set('supplier_name', e.target.value)} /></label>
        <label className="f">Credit account code<input placeholder="Default by type" value={v.credit_account_code || ''} onChange={e => set('credit_account_code', e.target.value)} /></label></> : <>
        <label className="f">Batch (blank = automatic FEFO/FIFO)<select value={v.batch_id || ''} onChange={e => set('batch_id', e.target.value)}><option value="">Automatic</option>{(batches.data || []).map((b: any) => <option key={b.batch_id} value={b.batch_id}>{b.batch_no} — {num(b.qty)} on hand{b.expiry_date ? `, exp ${b.expiry_date}` : ''} {b.status !== 'OK' ? `(${b.status})` : ''}</option>)}</select></label>
        <label className="f">Reason<select value={v.type} onChange={e => set('type', e.target.value)}><option value="ISSUE">Normal issue / consumption</option><option value="DAMAGE">Damage</option><option value="SPOILAGE">Spoilage</option><option value="EXPIRED">Expired write-off</option></select></label>
        <label className="f">Used for (activity)<input value={v.related_activity || ''} onChange={e => set('related_activity', e.target.value)} /></label>
        <label className="f">Cost account code<input placeholder="Default by category" value={v.cost_account_code || ''} onChange={e => set('cost_account_code', e.target.value)} /></label></>}
      <label className="f">Reference<input value={v.reference || ''} onChange={e => set('reference', e.target.value)} /></label>
      <label className="f full">Notes<input value={v.notes || ''} onChange={e => set('notes', e.target.value)} /></label></div>
    <div className="row mt"><button className="btn primary" disabled={busy}>{busy ? 'Posting…' : kind === 'receive' ? 'Receive stock' : 'Issue stock'}</button></div>
    {last && <div className="note mt">Posted{last.journal_id ? ` · journal #${last.journal_id}` : ''}{last.value != null ? ` · value ${money(last.value)}` : ''}</div>}</form>;
}
export const Receive = () => <Movement kind="receive" />;
export const Issue = () => <Movement kind="issue" />;

export function Valuation() {
  const { farmId } = useAuth(); const r = useLoad(() => get('/inventory/valuation'), []);
  return <Load r={r}>{d => { const rows = d.rows.filter((x: any) => !farmId || x.farm_id === farmId); return <>
    <div className="cards"><Card l="Total stock value" v={money(rows.reduce((s: number, x: any) => s + x.value, 0))} kind="good" n={`Method: ${d.method}`} /><Card l="Lines" v={rows.length} /></div>
    <Table name="valuation" rows={rows} cols={[{ key: 'sku', label: 'SKU' }, { key: 'item_name', label: 'Item' }, { key: 'category', label: 'Category' }, { key: 'farm_name', label: 'Farm' }, { key: 'warehouse_name', label: 'Warehouse' }, { key: 'qty', label: 'Qty', right: true, render: (x: any) => num(x.qty) }, { key: 'avg_cost', label: 'Avg cost', right: true, render: (x: any) => money(x.avg_cost), csv: (x: any) => x.avg_cost.toFixed(4) }, { key: 'value', label: 'Value', right: true, render: (x: any) => money(x.value), csv: (x: any) => x.value }]} /></>; }}</Load>;
}

export function Ledger() {
  const { items } = useRefs(); const [item, setItem] = useState(''); const r = useLoad(() => get('/inventory/ledger' + qs({ item_id: item, limit: 500 })), [item]);
  return <><div className="bar"><select style={{ maxWidth: 360 }} aria-label="Filter by item" value={item} onChange={e => setItem(e.target.value)}><option value="">All items</option>{itemOpts(items).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select></div>
    <Load r={r}>{rows => <Table name="stock-ledger" rows={rows} cols={[{ key: 'movement_no', label: 'No.' }, { key: 'movement_date', label: 'Date' }, { key: 'type', label: 'Type' }, { key: 'item_name', label: 'Item' }, { key: 'warehouse_name', label: 'Warehouse' }, { key: 'batch_no', label: 'Batch' }, { key: 'qty', label: 'Qty', right: true, render: (x: any) => num(x.qty) }, { key: 'unit_cost', label: 'Unit cost', right: true, render: (x: any) => money(x.unit_cost) }, { key: 'value', label: 'Value', right: true, render: (x: any) => money(x.value) }, { key: 'username', label: 'By' }]} />}</Load></>;
}

export function Batches() {
  const { can } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/inventory/batches'), []); const [rc, setRc] = useState<any>(null);
  return <><div className="note">Recalling a batch blocks it from being issued or transferred. Write-offs (expired / damage) remain possible so the stock can be removed.</div>
    <Load r={r}>{rows => <Table name="batches" rows={rows} cols={[{ key: 'sku', label: 'SKU' }, { key: 'item_name', label: 'Item' }, { key: 'batch_no', label: 'Batch' }, { key: 'expiry_date', label: 'Expiry' }, { key: 'supplier_name', label: 'Supplier' }, { key: 'recalled', label: 'Status', render: (x: any) => x.recalled ? <Badge v="RECALLED" /> : (x.expiry_date && x.expiry_date < today() ? <Badge v="EXPIRED" /> : <Badge v="OK" />), csv: (x: any) => x.recalled ? 'RECALLED' : 'OK' },
      ...(can('inventory.recall') ? [{ key: 'a', label: '', render: (x: any) => <button className="btn sm danger" onClick={() => setRc(x)}>{x.recalled ? 'Release' : 'Recall'}</button> }] : [])]} />}</Load>
    {rc && <FormModal title={`${rc.recalled ? 'Release' : 'Recall'} batch ${rc.batch_no}`} fields={[{ name: 'reason', label: 'Reason', required: !rc.recalled, full: true }]} onClose={() => setRc(null)} submitLabel="Confirm" onSubmit={async v => { await post(`/inventory/batches/${rc.id}/recall`, { recalled: !rc.recalled, reason: v.reason || undefined }); toast('Batch updated'); r.reload(); }} />}</>;
}

export function Alerts() {
  const r = useLoad(() => get('/inventory/alerts'), []);
  return <Load r={r}>{d => <div className="grid2">
    <div className="panel glass"><h3>Low stock ({d.low_stock.length})</h3><Table name="low-stock" search={false} rows={d.low_stock} cols={[{ key: 'sku', label: 'SKU' }, { key: 'name', label: 'Item' }, { key: 'qty', label: 'On hand', right: true, render: (x: any) => num(x.qty) }, { key: 'reorder_level', label: 'Reorder at', right: true }]} /></div>
    <div className="panel glass"><h3>Expiring within 30 days ({d.expiring_soon.length})</h3><Table name="expiring" search={false} rows={d.expiring_soon} cols={[{ key: 'item_name', label: 'Item' }, { key: 'batch_no', label: 'Batch' }, { key: 'expiry_date', label: 'Expiry' }, { key: 'qty', label: 'Qty', right: true, render: (x: any) => num(x.qty) }, { key: 'warehouse_name', label: 'Warehouse' }]} /></div>
    <div className="panel glass"><h3>Expired stock on hand ({d.expired_on_hand.length})</h3><Table name="expired" search={false} rows={d.expired_on_hand} cols={[{ key: 'item_name', label: 'Item' }, { key: 'batch_no', label: 'Batch' }, { key: 'expiry_date', label: 'Expired' }, { key: 'qty', label: 'Qty', right: true, render: (x: any) => num(x.qty) }, { key: 'warehouse_name', label: 'Warehouse' }]} /></div>
    <div className="panel glass"><h3>Recalled batches on hand ({d.recalled_on_hand.length})</h3><Table name="recalled" search={false} rows={d.recalled_on_hand} cols={[{ key: 'item_name', label: 'Item' }, { key: 'batch_no', label: 'Batch' }, { key: 'recall_reason', label: 'Reason' }, { key: 'qty', label: 'Qty', right: true, render: (x: any) => num(x.qty) }]} /></div></div>}</Load>;
}

function Decide({ title, onDone, onClose, path }: { title: string; onDone: () => void; onClose: () => void; path: string }) {
  const toast = useToast();
  return <FormModal title={title} fields={[{ name: 'approve', label: 'Approve (untick to reject)', type: 'checkbox' }, { name: 'reason', label: 'Reason / comment', full: true }]} initial={{ approve: true }} onClose={onClose} submitLabel="Submit decision"
    onSubmit={async v => { await post(path, { approve: v.approve, reason: v.reason || undefined }); toast('Decision recorded'); onDone(); }} />;
}
export function Adjustments() {
  const { can } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/inventory/adjustments'), []); const { items, wh } = useRefs(); const [m, setM] = useState<'new' | null>(null); const [dec, setDec] = useState<any>(null);
  const [lines, setLines] = useState<any[]>([{}]);
  return <><div className="bar">{can('inventory.adjust') && <button className="btn primary" onClick={() => { setLines([{}]); setM('new'); }}>+ New adjustment</button>}</div>
    <div className="note">Adjustments above the company threshold wait for approval by a different user. Approved adjustments post to stock and the ledger.</div>
    <Load r={r}>{rows => <Table name="adjustments" rows={rows} cols={[{ key: 'adj_no', label: 'No.' }, { key: 'created_at', label: 'Created', render: (x: any) => String(x.created_at).slice(0, 10) }, { key: 'warehouse_name', label: 'Warehouse' }, { key: 'reason_type', label: 'Reason' }, { key: 'lines', label: 'Lines', render: (x: any) => x.lines.map((l: any) => `${l.item_name} ${l.qty_delta > 0 ? '+' : ''}${num(l.qty_delta)}`).join('; '), csv: (x: any) => x.lines.length },
      { key: 'total_value', label: 'Value', right: true, render: (x: any) => money(x.total_value) }, { key: 'requested_by_name', label: 'Requested' }, { key: 'approved_by_name', label: 'Decided by' }, { key: 'status', label: 'Status', render: (x: any) => <Badge v={x.status} /> },
      ...(can('inventory.approve') ? [{ key: 'a', label: '', render: (x: any) => x.status === 'PENDING_APPROVAL' ? <button className="btn sm" onClick={() => setDec(x)}>Review</button> : null }] : [])]} />}</Load>
    {dec && <Decide title={`Decision for ${dec.adj_no}`} path={`/inventory/adjustments/${dec.id}/decide`} onClose={() => setDec(null)} onDone={r.reload} />}
    {m && <Modal title="New stock adjustment" onClose={() => setM(null)}><AdjForm wh={wh} items={items} lines={lines} setLines={setLines} onDone={() => { setM(null); r.reload(); toast('Adjustment submitted'); }} /></Modal>}</>;
}
function AdjForm({ wh, items, lines, setLines, onDone }: any) {
  const toast = useToast(); const [w, setW] = useState(''); const [reason, setReason] = useState('CORRECTION'); const [notes, setNotes] = useState('');
  const stock = useLoad(() => (w ? get('/inventory/stock?warehouse_id=' + w) : Promise.resolve([])), [w]);
  const submit = async (e: React.FormEvent) => { e.preventDefault(); try {
    await post('/inventory/adjustments', { warehouse_id: +w, reason_type: reason, notes: notes || null, lines: lines.filter((l: any) => l.item_id && l.qty_delta).map((l: any) => ({ item_id: +l.item_id, batch_id: l.batch_id ? +l.batch_id : null, qty_delta: +l.qty_delta, unit_cost: l.unit_cost ? +l.unit_cost : null })) }); onDone(); } catch (x) { toast(errMsg(x), 'err'); } };
  const upd = (i: number, k: string, v: any) => setLines(lines.map((l: any, j: number) => j === i ? { ...l, [k]: v } : l));
  return <form onSubmit={submit}><div className="form"><label className="f">Warehouse *<select required value={w} onChange={e => setW(e.target.value)}><option value="">Select…</option>{whOpts(wh).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
    <label className="f">Reason *<select value={reason} onChange={e => setReason(e.target.value)}>{['CORRECTION', 'COUNT_VARIANCE', 'DAMAGE', 'SPOILAGE', 'EXPIRED', 'FOUND'].map(x => <option key={x}>{x}</option>)}</select></label><label className="f full">Notes<input value={notes} onChange={e => setNotes(e.target.value)} /></label></div>
    <h3 className="mt">Lines</h3><p className="muted">Use a negative quantity to remove stock and a positive quantity to add found stock. Positive lines need a unit cost; negative lines pick a batch.</p>
    {lines.map((l: any, i: number) => <div className="form mt" key={i}>
      <label className="f">Item<select value={l.item_id || ''} onChange={e => upd(i, 'item_id', e.target.value)}><option value="">Select…</option>{itemOpts(items).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
      <label className="f">Batch<select value={l.batch_id || ''} onChange={e => upd(i, 'batch_id', e.target.value)}><option value="">—</option>{(stock.data || []).filter((s: any) => String(s.item_id) === String(l.item_id)).map((s: any) => <option key={s.batch_id} value={s.batch_id}>{s.batch_no} ({num(s.qty)})</option>)}</select></label>
      <label className="f">Quantity change<input type="number" step="any" value={l.qty_delta || ''} onChange={e => upd(i, 'qty_delta', e.target.value)} /></label>
      <label className="f">Unit cost (for additions)<input type="number" step="any" min="0" value={l.unit_cost || ''} onChange={e => upd(i, 'unit_cost', e.target.value)} /></label></div>)}
    <div className="row mt"><button type="button" className="btn sm" onClick={() => setLines([...lines, {}])}>+ Add line</button><button className="btn primary">Submit adjustment</button></div></form>;
}

export function Stocktake() {
  const { wh } = useRefs(); const toast = useToast(); const [w, setW] = useState(''); const stock = useLoad(() => (w ? get('/inventory/stock?warehouse_id=' + w) : Promise.resolve([])), [w]);
  const [counts, setCounts] = useState<Record<string, string>>({}); const [prev, setPrev] = useState<any[] | null>(null); const [res, setRes] = useState<any>(null);
  const payload = () => ({ warehouse_id: +w, counts: (stock.data || []).filter((s: any) => counts[s.batch_id + ''] !== undefined && counts[s.batch_id + ''] !== '').map((s: any) => ({ item_id: s.item_id, batch_id: s.batch_id, counted_qty: +counts[s.batch_id + ''] })) });
  const preview = async () => { try { setPrev(await post('/inventory/stocktake/preview', payload())); } catch (x) { toast(errMsg(x), 'err'); } };
  const submit = async () => { try { setRes(await post('/inventory/stocktake/submit', { ...payload(), notes: 'Stocktake' })); setPrev(null); setCounts({}); toast('Stocktake submitted'); stock.reload(); } catch (x) { toast(errMsg(x), 'err'); } };
  return <><div className="bar"><select style={{ maxWidth: 380 }} aria-label="Warehouse" value={w} onChange={e => { setW(e.target.value); setCounts({}); setPrev(null); setRes(null); }}><option value="">Select warehouse…</option>{whOpts(wh).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select></div>
    {res && <div className="note">Result: {res.status === 'NO_VARIANCE' ? 'no variance found' : `adjustment ${res.adj_no || res.id} — ${res.status}`}</div>}
    {w && <Load r={stock}>{rows => <><p className="muted">Enter the physically counted quantity for each batch. Leave blank to skip.</p>
      <div className="tw"><table><thead><tr><th>Item</th><th>Batch</th><th className="r">System qty</th><th className="r">Counted</th></tr></thead><tbody>{rows.map((s: any) => <tr key={s.batch_id}><td>{s.item_name}</td><td>{s.batch_no}</td><td className="r">{num(s.qty)}</td><td className="r"><input style={{ maxWidth: 120 }} aria-label={`Counted ${s.item_name}`} type="number" step="any" min="0" value={counts[s.batch_id] ?? ''} onChange={e => setCounts({ ...counts, [s.batch_id]: e.target.value })} /></td></tr>)}</tbody></table></div>
      <div className="row mt"><button className="btn" onClick={preview} disabled={!Object.values(counts).some(x => x !== '')}>Preview variances</button></div></>}</Load>}
    {prev && <div className="panel glass mt"><h3>Variance preview</h3><Table name="stocktake" search={false} rows={prev} cols={[{ key: 'item_name', label: 'Item' }, { key: 'batch_no', label: 'Batch' }, { key: 'system_qty', label: 'System', right: true, render: (x: any) => num(x.system_qty) }, { key: 'counted_qty', label: 'Counted', right: true, render: (x: any) => num(x.counted_qty) }, { key: 'variance', label: 'Variance', right: true, render: (x: any) => num(x.variance) }]} />
      <div className="row mt"><button className="btn primary" onClick={submit}>Submit variances as adjustment</button></div></div>}</>;
}

export function Transfers() {
  const { can } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/inventory/transfers'), []); const { items, wh } = useRefs(); const [m, setM] = useState(false); const [dec, setDec] = useState<any>(null);
  const act = async (t: any, a: string) => { try { await post(`/inventory/transfers/${t.id}/${a}`, {}); toast('Transfer updated'); r.reload(); } catch (x) { toast(errMsg(x), 'err'); } };
  return <><div className="bar">{can('inventory.transfer') && <button className="btn primary" onClick={() => setM(true)}>+ New transfer</button>}</div>
    <div className="note">Same-farm transfers move immediately. Inter-farm transfers need approval by another user, then dispatch, then receipt at the destination; stock stays “in transit” until received and is never recorded as income.</div>
    <Load r={r}>{rows => <Table name="transfers" rows={rows} cols={[{ key: 'transfer_no', label: 'No.' }, { key: 'from_farm', label: 'From', render: (x: any) => `${x.from_farm} / ${x.from_warehouse}`, csv: (x: any) => `${x.from_farm}/${x.from_warehouse}` }, { key: 'to_farm', label: 'To', render: (x: any) => `${x.to_farm} / ${x.to_warehouse}`, csv: (x: any) => `${x.to_farm}/${x.to_warehouse}` },
      { key: 'lines', label: 'Items', render: (x: any) => x.lines.map((l: any) => `${l.item_name} × ${num(l.qty)}`).join('; '), csv: (x: any) => x.lines.length }, { key: 'status', label: 'Status', render: (x: any) => <Badge v={x.status} /> },
      { key: 'a', label: '', render: (x: any) => <div className="row">{x.status === 'DRAFT' && can('inventory.approve') && <button className="btn sm" onClick={() => setDec(x)}>Review</button>}
        {x.status === 'APPROVED' && x.from_farm_id !== x.to_farm_id && can('inventory.transfer') && <button className="btn sm" onClick={() => act(x, 'dispatch')}>Dispatch</button>}
        {x.status === 'DISPATCHED' && can('inventory.transfer') && <button className="btn sm" onClick={() => act(x, 'receive')}>Receive all</button>}</div> }]} />}</Load>
    {dec && <Decide title={`Decision for ${dec.transfer_no}`} path={`/inventory/transfers/${dec.id}/decide`} onClose={() => setDec(null)} onDone={r.reload} />}
    {m && <TransferForm wh={wh} items={items} onClose={() => setM(false)} onDone={() => { setM(false); r.reload(); toast('Transfer created'); }} />}</>;
}
function TransferForm({ wh, items, onClose, onDone }: any) {
  const toast = useToast(); const [f, setF] = useState(''); const [t, setT] = useState(''); const [reason, setReason] = useState(''); const [lines, setLines] = useState<any[]>([{}]);
  const stock = useLoad(() => (f ? get('/inventory/stock?warehouse_id=' + f) : Promise.resolve([])), [f]);
  const upd = (i: number, k: string, v: any) => setLines(lines.map((l, j) => j === i ? { ...l, [k]: v } : l));
  const submit = async (e: React.FormEvent) => { e.preventDefault(); try { await post('/inventory/transfers', { from_warehouse_id: +f, to_warehouse_id: +t, reason: reason || undefined, lines: lines.filter(l => l.item_id && l.qty).map(l => ({ item_id: +l.item_id, batch_id: l.batch_id ? +l.batch_id : null, qty: +l.qty })) }); onDone(); } catch (x) { toast(errMsg(x), 'err'); } };
  return <Modal title="New stock transfer" onClose={onClose}><form onSubmit={submit}><div className="form">
    <label className="f">From warehouse *<select required value={f} onChange={e => setF(e.target.value)}><option value="">Select…</option>{whOpts(wh).map((o: any) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
    <label className="f">To warehouse *<select required value={t} onChange={e => setT(e.target.value)}><option value="">Select…</option>{whOpts(wh).filter((o: any) => String(o.value) !== f).map((o: any) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
    <label className="f full">Reason<input value={reason} onChange={e => setReason(e.target.value)} /></label></div>
    {lines.map((l, i) => <div className="form mt" key={i}><label className="f">Item<select value={l.item_id || ''} onChange={e => upd(i, 'item_id', e.target.value)}><option value="">Select…</option>{itemOpts(items).map((o: any) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
      <label className="f">Batch (blank = automatic)<select value={l.batch_id || ''} onChange={e => upd(i, 'batch_id', e.target.value)}><option value="">Automatic</option>{(stock.data || []).filter((s: any) => String(s.item_id) === String(l.item_id)).map((s: any) => <option key={s.batch_id} value={s.batch_id}>{s.batch_no} ({num(s.qty)})</option>)}</select></label>
      <label className="f">Quantity<input type="number" step="any" min="0" value={l.qty || ''} onChange={e => upd(i, 'qty', e.target.value)} /></label></div>)}
    <div className="row mt"><button type="button" className="btn sm" onClick={() => setLines([...lines, {}])}>+ Add line</button><button className="btn primary">Create transfer</button></div></form></Modal>;
}
