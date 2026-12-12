import { useMemo, useState } from 'react';
import { get, money, num, post, put, qs, today } from '../api';
import { useAuth } from '../auth';
import { Icon } from '../icons';
import { Badge, Card, errMsg, Field, FormModal, Load, Modal, Table, Tabs, useLoad, useToast } from '../ui';

/* Procurement (R7) and Sales (R8) screens. */
const label = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');
const kindOf = (st: string) => (['PAID', 'RECEIVED', 'APPROVED', 'DISPATCHED', 'CREDITED', 'ORDERED'].includes(st) ? 'ok' : ['OVERDUE', 'REJECTED', 'CANCELLED'].includes(st) ? 'bad' : 'warn');
const St = ({ v }: { v: string }) => <Badge v={v} kind={kindOf(v)} />;
const METHOD_ACCOUNTS: Record<string, string> = { CASH: '1000', BANK: '1010', CHEQUE: '1010', MOBILE_MONEY: '1020' };
const methodOpts = [{ value: 'CASH', label: 'Cash' }, { value: 'MOBILE_MONEY', label: 'Mobile money' }, { value: 'BANK', label: 'Bank transfer' }, { value: 'CHEQUE', label: 'Cheque' }];
const useStores = () => { const l = useLoad(() => get('/locations'), []); return useMemo(() => (l.data || []).filter((x: any) => ['WAREHOUSE', 'STORE'].includes(x.type) && x.active), [l.data]); };
const useItems = () => { const { can } = useAuth(); const r = useLoad(() => (can('inventory.read') ? get('/inventory/items') : Promise.resolve([])), []); return (r.data || []).filter((i: any) => i.active); };
const Sum = ({ rows }: { rows: [string, React.ReactNode][] }) => <div className="stats wide">{rows.map(([l, v]) => <div className="stat" key={l}><small>{l}</small><b>{v}</b></div>)}</div>;

/** Generic modal with header fields and an editable list of lines. */
function LinesModal({ title, submitLabel = 'Save', header, lineFields, initialLines, initial = {}, onSubmit, onClose, footer }: {
  title: string; submitLabel?: string; header: Field[]; lineFields: (Field & { width?: string })[]; initialLines?: any[]; initial?: any;
  onSubmit: (v: any, lines: any[]) => Promise<void>; onClose: () => void; footer?: (v: any, lines: any[]) => React.ReactNode }) {
  const [v, setV] = useState<any>(() => Object.fromEntries(header.map(f => [f.name, initial[f.name] ?? (f.type === 'checkbox' ? false : '')])));
  const blank = () => Object.fromEntries(lineFields.map(f => [f.name, '']));
  const [lines, setLines] = useState<any[]>(() => (initialLines?.length ? initialLines : [blank()])); const [busy, setBusy] = useState(false); const toast = useToast();
  const conv = (f: Field, x: any) => (f.type === 'number' ? (x === '' || x == null ? null : Number(x)) : f.type === 'select' && x !== '' && f.options?.every(o => typeof o.value === 'number') ? Number(x) : x === '' ? null : x);
  const submit = async (e: React.FormEvent) => { e.preventDefault(); setBusy(true);
    try { const hv = Object.fromEntries(header.map(f => [f.name, conv(f, v[f.name])])); const lv = lines.map(l => Object.fromEntries(lineFields.map(f => [f.name, conv(f, l[f.name])]))).filter(l => Object.values(l).some(x => x != null && x !== ''));
      await onSubmit(hv, lv); onClose(); } catch (er) { toast(errMsg(er), 'err'); } finally { setBusy(false); } };
  const input = (f: Field, val: any, set: (x: any) => void) => f.type === 'select' ? <select required={f.required} value={val ?? ''} onChange={e => set(e.target.value)}><option value="">{f.required ? 'Select…' : '—'}</option>{f.options?.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
    : f.type === 'checkbox' ? <input type="checkbox" checked={!!val} onChange={e => set(e.target.checked)} /> : f.type === 'textarea' ? <textarea rows={2} value={val ?? ''} onChange={e => set(e.target.value)} />
      : <input type={f.type || 'text'} step={f.type === 'number' ? 'any' : undefined} required={f.required} value={val ?? ''} onChange={e => set(e.target.value)} autoComplete="off" />;
  return <Modal title={title} onClose={onClose}><form onSubmit={submit}>
    <div className="form">{header.map(f => <label key={f.name} className={`f ${f.full || f.type === 'textarea' ? 'full' : ''} ${f.type === 'checkbox' ? 'ck' : ''}`}>{f.type === 'checkbox' ? <>{input(f, v[f.name], x => setV({ ...v, [f.name]: x }))}{f.label}</> : <>{f.label}{f.required ? ' *' : ''}{input(f, v[f.name], x => setV({ ...v, [f.name]: x }))}{f.hint && <small>{f.hint}</small>}</>}</label>)}</div>
    <div className="tw mt"><table className="lines"><thead><tr>{lineFields.map(f => <th key={f.name} style={{ width: f.width }}>{f.label}{f.required ? ' *' : ''}</th>)}<th style={{ width: 40 }} /></tr></thead>
      <tbody>{lines.map((l, i) => <tr key={i}>{lineFields.map(f => <td key={f.name}>{input(f, l[f.name], x => setLines(ls => ls.map((y, j) => (j === i ? { ...y, [f.name]: x } : y))))}</td>)}
        <td><button type="button" className="btn sm ghost" aria-label="Remove line" onClick={() => setLines(ls => (ls.length > 1 ? ls.filter((_, j) => j !== i) : [blank()]))}><Icon name="close" size={16} /></button></td></tr>)}</tbody></table></div>
    <div className="row mt"><button type="button" className="btn sm" onClick={() => setLines(ls => [...ls, blank()])}><Icon name="plus" size={16} />Add line</button><span style={{ flex: 1 }} />{footer?.(v, lines)}</div>
    <div className="row mt"><button className="btn primary" disabled={busy}>{busy ? 'Saving…' : submitLabel}</button><button type="button" className="btn" onClick={onClose}>Cancel</button></div></form></Modal>;
}
const lineTotal = (lines: any[], q = 'qty', p = 'unit_cost') => lines.reduce((a, l) => a + (Number(l[q]) || 0) * (Number(l[p]) || 0), 0);

// ============================ PROCUREMENT ============================
export function Suppliers() {
  const { can } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/procurement/suppliers'), []); const [m, setM] = useState<any>(null);
  const fields: Field[] = [{ name: 'name', label: 'Supplier name', required: true }, { name: 'code', label: 'Code (blank = automatic)' }, { name: 'contact_person', label: 'Contact person' }, { name: 'phone', label: 'Phone' },
    { name: 'momo_number', label: 'Mobile money number' }, { name: 'email', label: 'Email' }, { name: 'tin', label: 'TIN' }, { name: 'payment_terms_days', label: 'Pays within (days)', type: 'number' },
    { name: 'address', label: 'Address', full: true }, { name: 'active', label: 'Active', type: 'checkbox' }, { name: 'notes', label: 'Notes', type: 'textarea' }];
  return <><div className="bar">{can('procurement.write') && <button className="btn primary" onClick={() => setM({})}><Icon name="plus" size={18} />New supplier</button>}</div>
    <Load r={r}>{rows => <Table name="suppliers" rows={rows} cols={[{ key: 'code', label: 'Code' }, { key: 'name', label: 'Supplier' }, { key: 'contact_person', label: 'Contact' }, { key: 'phone', label: 'Phone' }, { key: 'momo_number', label: 'MoMo' },
      { key: 'payment_terms_days', label: 'Terms', right: true, render: (x: any) => `${x.payment_terms_days} d` }, { key: 'open_orders', label: 'Open orders', right: true }, { key: 'balance', label: 'We owe', right: true, render: (x: any) => money(x.balance) },
      { key: 'active', label: 'Status', render: (x: any) => <Badge v={x.active ? 'Active' : 'Inactive'} kind={x.active ? 'ok' : 'bad'} /> }, ...(can('procurement.write') ? [{ key: 'e', label: '', render: (x: any) => <button className="btn sm" onClick={() => setM(x)}>Edit</button> }] : [])]} />}</Load>
    {m && <FormModal title={m.id ? `Edit ${m.name}` : 'New supplier'} fields={fields} initial={m.id ? { ...m, active: !!m.active } : { active: true, payment_terms_days: 30 }} onClose={() => setM(null)}
      onSubmit={async v => { const b = { ...v, payment_terms_days: v.payment_terms_days ?? 30 }; if (m.id) await put('/procurement/suppliers/' + m.id, b); else await post('/procurement/suppliers', b); toast('Supplier saved'); r.reload(); }} />}</>;
}
export function Requisitions() {
  const { can, me } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/procurement/requisitions'), []); const sup = useLoad(() => get('/procurement/suppliers'), []); const items = useItems(); const stores = useStores();
  const [m, setM] = useState<any>(null); const farms = me?.farms || [];
  return <><div className="bar">{can('procurement.write') && <button className="btn primary" onClick={() => setM({ k: 'new' })}><Icon name="plus" size={18} />New requisition</button>}</div>
    <Load r={r}>{rows => rows.length ? rows.map((x: any) => <div className="panel" key={x.id}><div className="detail-h"><span className="fi"><Icon name="ledger" /></span><div><h3>{x.req_no} · {x.reason}</h3>
      <small className="muted">{x.farm_name} · raised {x.req_date} by {x.requested_by_name}{x.needed_by ? ` · needed by ${x.needed_by}` : ''}{x.decided_by_name ? ` · ${label(x.status)} by ${x.decided_by_name}` : ''}{x.decision_note ? ` — ${x.decision_note}` : ''}</small></div><St v={x.status} /></div>
      <Table name="req-lines" search={false} rows={x.lines} cols={[{ key: 'item_name', label: 'Item' }, { key: 'qty', label: 'Qty', right: true, render: (l: any) => `${num(l.qty)} ${l.unit}` }, { key: 'est_unit_cost', label: 'Est. price', right: true, render: (l: any) => money(l.est_unit_cost) }]} />
      {x.quotations.length > 0 && <><h4 className="mt">Quotations</h4><Table name="quotes" search={false} rows={x.quotations} cols={[{ key: 'supplier_name', label: 'Supplier' }, { key: 'quote_ref', label: 'Ref' }, { key: 'total', label: 'Total', right: true, render: (qq: any) => money(qq.total) },
        { key: 'delivery_days', label: 'Delivery (days)', right: true }, { key: 'valid_until', label: 'Valid until' }, { key: 'selected', label: '', render: (qq: any) => qq.selected ? <Badge v="Chosen" kind="ok" /> : (can('procurement.write') && ['SUBMITTED', 'APPROVED'].includes(x.status) ? <button className="btn sm" onClick={async () => { await post(`/procurement/quotations/${qq.id}/select`, {}); r.reload(); }}>Choose</button> : null) }]} /></>}
      <div className="row mt">{x.status === 'SUBMITTED' && can('procurement.approve') && <><button className="btn sm primary" onClick={() => setM({ k: 'decide', x, approve: true })}>Approve</button><button className="btn sm danger" onClick={() => setM({ k: 'decide', x, approve: false })}>Reject</button></>}
        {['SUBMITTED', 'APPROVED'].includes(x.status) && can('procurement.write') && <button className="btn sm" onClick={() => setM({ k: 'quote', x })}>Add quotation</button>}
        {x.status === 'APPROVED' && can('procurement.write') && <button className="btn sm primary" onClick={() => setM({ k: 'po', x })}><Icon name="truck" size={16} />Raise purchase order</button>}</div></div>)
      : <div className="panel empty"><span className="fi"><Icon name="ledger" /></span><div><b>No requisitions yet</b><p className="muted">A requisition asks for items to be bought. Once approved, add supplier quotations, pick the best, and turn it into a purchase order.</p></div></div>}</Load>
    {m?.k === 'new' && <LinesModal title="New requisition" submitLabel="Submit for approval" onClose={() => setM(null)} initial={{ req_date: today(), farm_id: farms.length === 1 ? farms[0].id : '' }}
      header={[{ name: 'farm_id', label: 'Farm', type: 'select', required: true, options: farms.map(f => ({ value: f.id, label: f.name })) }, { name: 'req_date', label: 'Date', type: 'date', required: true }, { name: 'needed_by', label: 'Needed by', type: 'date' }, { name: 'reason', label: 'What is it for?', required: true, full: true }]}
      lineFields={[{ name: 'item_id', label: 'Item', type: 'select', required: true, options: items.map((i: any) => ({ value: i.id, label: `${i.name} (${i.unit})` })), width: '55%' }, { name: 'qty', label: 'Qty', type: 'number', required: true }, { name: 'est_unit_cost', label: 'Est. price', type: 'number' }]}
      footer={(_, ls) => <b>Estimated total {money(lineTotal(ls, 'qty', 'est_unit_cost'))}</b>}
      onSubmit={async (v, ls) => { const o = await post('/procurement/requisitions', { ...v, lines: ls.map(l => ({ ...l, est_unit_cost: l.est_unit_cost ?? 0 })) }); toast(`Requisition ${o.req_no} submitted`); r.reload(); }} />}
    {m?.k === 'decide' && <FormModal title={`${m.approve ? 'Approve' : 'Reject'} ${m.x.req_no}`} submitLabel={m.approve ? 'Approve' : 'Reject'} onClose={() => setM(null)} fields={[{ name: 'note', label: m.approve ? 'Note (optional)' : 'Reason', required: !m.approve, full: true }]}
      onSubmit={async v => { await post(`/procurement/requisitions/${m.x.id}/decide`, { approve: m.approve, note: v.note }); toast(m.approve ? 'Approved' : 'Rejected'); r.reload(); }} />}
    {m?.k === 'quote' && <FormModal title={`Quotation for ${m.x.req_no}`} onClose={() => setM(null)} initial={{ quote_date: today() }} fields={[{ name: 'supplier_id', label: 'Supplier', type: 'select', required: true, options: (sup.data || []).filter((x: any) => x.active).map((x: any) => ({ value: x.id, label: x.name })) },
      { name: 'quote_ref', label: 'Their reference' }, { name: 'quote_date', label: 'Date', type: 'date', required: true }, { name: 'total', label: 'Total quoted (GH₵)', type: 'number', required: true }, { name: 'delivery_days', label: 'Delivery (days)', type: 'number', nullable: true },
      { name: 'valid_until', label: 'Valid until', type: 'date' }, { name: 'notes', label: 'Notes', type: 'textarea' }]}
      onSubmit={async v => { await post(`/procurement/requisitions/${m.x.id}/quotations`, v); toast('Quotation added'); r.reload(); }} />}
    {m?.k === 'po' && <NewPO onClose={() => setM(null)} onDone={r.reload} stores={stores} items={items} suppliers={sup.data || []} fromReq={m.x} />}
  </>;
}
function NewPO({ onClose, onDone, stores, items, suppliers, fromReq }: { onClose: () => void; onDone: () => void; stores: any[]; items: any[]; suppliers: any[]; fromReq?: any }) {
  const toast = useToast(); const chosen = fromReq?.quotations?.find((q: any) => q.selected);
  return <LinesModal title={fromReq ? `Purchase order from ${fromReq.req_no}` : 'New purchase order'} submitLabel="Create order" onClose={onClose}
    initial={{ order_date: today(), supplier_id: chosen?.supplier_id ?? '', warehouse_id: fromReq ? (stores.find(s => s.farm_id === fromReq.farm_id)?.id ?? '') : '' }}
    initialLines={fromReq?.lines?.map((l: any) => ({ item_id: l.item_id, qty: l.qty, unit_cost: l.est_unit_cost || '' }))}
    header={[{ name: 'supplier_id', label: 'Supplier', type: 'select', required: true, options: suppliers.filter(x => x.active).map(x => ({ value: x.id, label: x.name })) },
      { name: 'warehouse_id', label: 'Deliver to store', type: 'select', required: true, options: stores.filter(s => !fromReq || s.farm_id === fromReq.farm_id).map(s => ({ value: s.id, label: `${s.farm_name} — ${s.name}` })) },
      { name: 'order_date', label: 'Order date', type: 'date', required: true }, { name: 'expected_date', label: 'Expected delivery', type: 'date' }, { name: 'notes', label: 'Notes', full: true }]}
    lineFields={[{ name: 'item_id', label: 'Item', type: 'select', required: true, options: items.map((i: any) => ({ value: i.id, label: `${i.name} (${i.unit})` })), width: '55%' }, { name: 'qty', label: 'Qty', type: 'number', required: true }, { name: 'unit_cost', label: 'Unit price', type: 'number', required: true }]}
    footer={(_, ls) => <b>Order total {money(lineTotal(ls))}</b>}
    onSubmit={async (v, ls) => { const o = await post('/procurement/orders', { ...v, requisition_id: fromReq?.id ?? null, quotation_id: chosen?.id ?? null, lines: ls });
      toast(o.status === 'PENDING_APPROVAL' ? `${o.po_no} created — waiting for approval (above the limit)` : `${o.po_no} created and approved`); onDone(); }} />;
}
export function PurchaseOrders() {
  const { can } = useAuth(); const toast = useToast(); const [st, setSt] = useState('OPEN'); const r = useLoad(() => get('/procurement/orders' + qs({ status: st === 'ALL' ? undefined : st })), [st]);
  const sup = useLoad(() => get('/procurement/suppliers'), []); const items = useItems(); const stores = useStores(); const [m, setM] = useState<any>(null);
  return <><div className="bar"><Tabs tabs={[['OPEN', 'To receive'], ['ALL', 'All orders']]} cur={st} set={setSt} /><span style={{ flex: 1 }} />
    {can('procurement.write') && <button className="btn primary" onClick={() => setM({ k: 'new' })}><Icon name="plus" size={18} />New purchase order</button>}</div>
    <Load r={r}>{rows => <Table name="purchase-orders" rows={rows} cols={[{ key: 'po_no', label: 'Order' }, { key: 'order_date', label: 'Date' }, { key: 'supplier_name', label: 'Supplier' }, { key: 'warehouse_name', label: 'Deliver to' },
      { key: 'items', label: 'Items', render: (x: any) => x.lines.map((l: any) => `${l.item_name} ${num(l.qty_received)}/${num(l.qty)}`).join('; '), csv: (x: any) => x.lines.map((l: any) => l.item_name).join('; ') },
      { key: 'total', label: 'Total', right: true, render: (x: any) => money(x.total) }, { key: 'status', label: 'Status', render: (x: any) => <St v={x.status} /> },
      { key: 'a', label: '', render: (x: any) => <span className="row">
        {x.status === 'PENDING_APPROVAL' && can('procurement.approve') && <><button className="btn sm primary" onClick={() => setM({ k: 'decide', x, approve: true })}>Approve</button><button className="btn sm" onClick={() => setM({ k: 'decide', x, approve: false })}>Reject</button></>}
        {['APPROVED', 'PARTLY_RECEIVED'].includes(x.status) && can('procurement.receive') && <button className="btn sm primary" onClick={() => setM({ k: 'recv', x })}>Receive goods</button>}
        {['PENDING_APPROVAL', 'APPROVED', 'PARTLY_RECEIVED'].includes(x.status) && can('procurement.write') && <button className="btn sm" onClick={() => setM({ k: 'cancel', x })}>{x.status === 'PARTLY_RECEIVED' ? 'Close short' : 'Cancel'}</button>}</span> }]} />}</Load>
    {m?.k === 'new' && <NewPO onClose={() => setM(null)} onDone={r.reload} stores={stores} items={items} suppliers={sup.data || []} />}
    {m?.k === 'decide' && <FormModal title={`${m.approve ? 'Approve' : 'Reject'} ${m.x.po_no} (${money(m.x.total)})`} submitLabel={m.approve ? 'Approve' : 'Reject'} onClose={() => setM(null)} fields={[{ name: 'note', label: m.approve ? 'Note (optional)' : 'Reason', required: !m.approve, full: true }]}
      onSubmit={async v => { await post(`/procurement/orders/${m.x.id}/decide`, { approve: m.approve, note: v.note }); toast(m.approve ? 'Order approved' : 'Order rejected'); r.reload(); }} />}
    {m?.k === 'cancel' && <FormModal title={`${m.x.status === 'PARTLY_RECEIVED' ? 'Close' : 'Cancel'} ${m.x.po_no}`} submitLabel="Confirm" onClose={() => setM(null)} fields={[{ name: 'reason', label: 'Reason', required: true, full: true }]}
      onSubmit={async v => { await post(`/procurement/orders/${m.x.id}/cancel`, v); toast('Done'); r.reload(); }} />}
    {m?.k === 'recv' && <LinesModal title={`Receive goods — ${m.x.po_no} from ${m.x.supplier_name}`} submitLabel="Receive into store" onClose={() => setM(null)} initial={{ receipt_date: today() }}
      initialLines={m.x.lines.filter((l: any) => l.qty - l.qty_received > 0.0005).map((l: any) => ({ po_line_id: l.id, qty: Math.round((l.qty - l.qty_received) * 1000) / 1000 }))}
      header={[{ name: 'receipt_date', label: 'Date received', type: 'date', required: true }, { name: 'delivery_note', label: 'Delivery note / waybill no.' }, { name: 'notes', label: 'Notes', full: true }]}
      lineFields={[{ name: 'po_line_id', label: 'Item', type: 'select', required: true, options: m.x.lines.map((l: any) => ({ value: l.id, label: `${l.item_name} — ${num(l.qty - l.qty_received)} ${l.unit} outstanding` })), width: '50%' },
        { name: 'qty', label: 'Qty received', type: 'number', required: true }, { name: 'batch_no', label: 'Batch no.' }, { name: 'expiry_date', label: 'Expiry', type: 'date' }]}
      onSubmit={async (v, ls) => { const o = await post(`/procurement/orders/${m.x.id}/receive`, { ...v, lines: ls }); toast(`${o.grn_no}: ${money(o.value)} received into stock`); r.reload(); }} />}
  </>;
}
export function Bills() {
  const { can } = useAuth(); const toast = useToast(); const [tab, setTab] = useState('bills'); const [m, setM] = useState<any>(null);
  const bills = useLoad(() => get('/procurement/bills'), []); const pays = useLoad(() => get('/procurement/payments'), []); const ageing = useLoad(() => get('/procurement/ageing'), []); const grn = useLoad(() => get('/procurement/receipts'), []);
  const sup = useLoad(() => get('/procurement/suppliers'), []); const toBill = useLoad(() => get('/procurement/orders?status=TO_BILL'), []); const { me } = useAuth();
  const reload = () => { bills.reload(); pays.reload(); ageing.reload(); toBill.reload(); };
  return <><div className="bar"><Tabs tabs={[['bills', 'Supplier bills'], ['pays', 'Payments made'], ['grn', 'Goods received'], ['age', 'What we owe (ageing)']]} cur={tab} set={setTab} /><span style={{ flex: 1 }} />
    {can('procurement.pay') && <button className="btn primary" onClick={() => setM({ k: 'bill' })}><Icon name="plus" size={18} />Record supplier bill</button>}</div>
    {tab === 'bills' && <Load r={bills}>{rows => <Table name="supplier-bills" rows={rows} cols={[{ key: 'bill_no', label: 'Bill' }, { key: 'supplier_invoice_no', label: 'Their invoice' }, { key: 'supplier_name', label: 'Supplier' }, { key: 'invoice_date', label: 'Date' }, { key: 'due_date', label: 'Due' },
      { key: 'po_no', label: 'Order' }, { key: 'total', label: 'Total', right: true, render: (x: any) => money(x.total) }, { key: 'balance', label: 'Balance', right: true, render: (x: any) => money(x.balance) }, { key: 'status', label: 'Status', render: (x: any) => <St v={x.status} /> },
      ...(can('procurement.pay') ? [{ key: 'p', label: '', render: (x: any) => x.balance > 0 ? <button className="btn sm primary" onClick={() => setM({ k: 'pay', x })}>Pay</button> : null }] : [])]} />}</Load>}
    {tab === 'pays' && <Load r={pays}>{rows => <Table name="supplier-payments" rows={rows} cols={[{ key: 'pay_no', label: 'Payment' }, { key: 'pay_date', label: 'Date' }, { key: 'supplier_name', label: 'Supplier' }, { key: 'method', label: 'Method', render: (x: any) => label(x.method) },
      { key: 'reference', label: 'Reference' }, { key: 'bills', label: 'For bills' }, { key: 'amount', label: 'Amount', right: true, render: (x: any) => money(x.amount) }]} />}</Load>}
    {tab === 'grn' && <Load r={grn}>{rows => <Table name="goods-received" rows={rows} cols={[{ key: 'grn_no', label: 'Receipt' }, { key: 'receipt_date', label: 'Date' }, { key: 'po_no', label: 'Order' }, { key: 'supplier_name', label: 'Supplier' }, { key: 'warehouse_name', label: 'Store' },
      { key: 'delivery_note', label: 'Delivery note' }, { key: 'received_by_name', label: 'Received by' }, { key: 'value', label: 'Value', right: true, render: (x: any) => money(x.value) }]} />}</Load>}
    {tab === 'age' && <Ageing r={ageing} who="Supplier" />}
    {m?.k === 'bill' && <BillModal onClose={() => setM(null)} onDone={reload} suppliers={sup.data || []} orders={toBill.data || []} farms={me?.farms || []} />}
    {m?.k === 'pay' && <FormModal title={`Pay ${m.x.supplier_name} — bill ${m.x.supplier_invoice_no}`} submitLabel="Record payment" onClose={() => setM(null)} initial={{ pay_date: today(), amount: m.x.balance, method: 'BANK' }}
      fields={[{ name: 'amount', label: `Amount (balance ${money(m.x.balance)})`, type: 'number', required: true }, { name: 'pay_date', label: 'Date paid', type: 'date', required: true }, { name: 'method', label: 'Paid by', type: 'select', required: true, options: methodOpts },
        { name: 'reference', label: 'Reference (transfer, MoMo or cheque no.)' }, { name: 'notes', label: 'Notes', type: 'textarea' }]}
      onSubmit={async v => { const o = await post('/procurement/payments', { supplier_id: m.x.supplier_id, pay_date: v.pay_date, method: v.method, account_code: METHOD_ACCOUNTS[v.method], reference: v.reference, notes: v.notes, allocations: [{ invoice_id: m.x.id, amount: v.amount }] });
        toast(`${o.pay_no}: ${money(o.amount)} paid`); reload(); }} />}
  </>;
}
function BillModal({ onClose, onDone, suppliers, orders, farms }: { onClose: () => void; onDone: () => void; suppliers: any[]; orders: any[]; farms: any[] }) {
  const toast = useToast(); const [sid, setSid] = useState(''); const [po, setPo] = useState('');
  const order = orders.find(o => String(o.id) === po); const mine = orders.filter(o => String(o.supplier_id) === sid);
  const accts = [['5000', 'Production expenses'], ['5300', 'Salaries and wages'], ['5400', 'Fuel'], ['5500', 'Maintenance and repairs'], ['5700', 'Packaging'], ['1400', 'Machinery and equipment (asset)']];
  if (!sid) return <FormModal title="Record supplier bill" submitLabel="Next" onClose={onClose} fields={[{ name: 'supplier_id', label: 'Supplier', type: 'select', required: true, options: suppliers.map(x => ({ value: x.id, label: x.name })) },
    { name: 'po_id', label: 'For purchase order (goods received, not yet billed)', type: 'select', options: orders.map(o => ({ value: o.id, label: `${o.po_no} · ${o.supplier_name}` })), hint: 'Leave blank for services or bills without an order' }]}
    onSubmit={async v => { setSid(String(v.supplier_id)); setPo(v.po_id ? String(v.po_id) : ''); throw Object.assign(new Error(''), { keepOpen: true }); }} />;
  return <LinesModal title={`Bill from ${suppliers.find(x => String(x.id) === sid)?.name}${order ? ' for ' + order.po_no : ''}`} submitLabel="Record bill" onClose={onClose} initial={{ invoice_date: today(), farm_id: farms.length === 1 ? farms[0].id : '' }}
    initialLines={order ? order.lines.filter((l: any) => l.qty_received - l.qty_invoiced > 0.0005).map((l: any) => { const q = Math.round((l.qty_received - l.qty_invoiced) * 1000) / 1000; return { po_line_id: l.id, description: '', qty: q, amount: Math.round(q * l.unit_cost * 100) / 100 }; }) : undefined}
    header={[{ name: 'supplier_invoice_no', label: 'Their invoice number', required: true }, { name: 'invoice_date', label: 'Invoice date', type: 'date', required: true }, { name: 'due_date', label: 'Due date', type: 'date', hint: 'Blank = from the supplier\'s terms' },
      ...(order ? [] : [{ name: 'farm_id', label: 'Farm', type: 'select', required: true, options: farms.map(f => ({ value: f.id, label: f.name })) } as Field]), { name: 'notes', label: 'Notes', full: true }]}
    lineFields={[...(order ? [{ name: 'po_line_id', label: 'Order line', type: 'select', options: order.lines.map((l: any) => ({ value: l.id, label: `${l.item_name} (${num(l.qty_received - l.qty_invoiced)} unbilled)` })), width: '30%' } as Field] : []),
      { name: 'description', label: order ? 'Or description (other charges)' : 'Description', width: '28%' }, { name: 'qty', label: 'Qty', type: 'number', required: true }, { name: 'amount', label: 'Line amount (GH₵)', type: 'number', required: true },
      { name: 'expense_account_code', label: 'Expense account (other charges)', type: 'select', options: accts.map(([c, n]) => ({ value: c, label: `${c} ${n}` })) }]}
    footer={(_, ls) => <b>Bill total {money(ls.reduce((a, l) => a + (Number(l.amount) || 0), 0))}</b>}
    onSubmit={async (v, ls) => { const o = await post('/procurement/bills', { ...v, supplier_id: Number(sid), po_id: order ? order.id : null, lines: ls });
      toast(`${o.bill_no} recorded${o.price_variance ? ` — price difference ${money(o.price_variance)} charged to production costs` : ''}`); onDone(); }} />;
}
function Ageing({ r, who }: { r: any; who: string }) {
  return <Load r={r}>{(rows: any[]) => <Table name="ageing" rows={rows} cols={[{ key: 'name', label: who }, ...(who === 'Customer' ? [{ key: 'phone', label: 'Phone' }] : []), { key: 'current', label: 'Not yet due', right: true, render: (x: any) => money(x.current) },
    { key: 'd1_30', label: '1–30 days', right: true, render: (x: any) => money(x.d1_30) }, { key: 'd31_60', label: '31–60', right: true, render: (x: any) => money(x.d31_60) }, { key: 'd61_90', label: '61–90', right: true, render: (x: any) => money(x.d61_90) },
    { key: 'd90_plus', label: 'Over 90', right: true, render: (x: any) => <span className={x.d90_plus > 0 ? 'err-text' : ''}>{money(x.d90_plus)}</span> }, { key: 'total', label: 'Total', right: true, render: (x: any) => <b>{money(x.total)}</b> }]} empty="Nothing outstanding." />}</Load>;
}

// ============================ SALES ============================
export function Customers() {
  const { can } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/sales/customers'), []); const [m, setM] = useState<any>(null); const [stmt, setStmt] = useState<number | null>(null);
  const fields: Field[] = [{ name: 'name', label: 'Customer name', required: true }, { name: 'code', label: 'Code (blank = automatic)' }, { name: 'contact_person', label: 'Contact person' }, { name: 'phone', label: 'Phone' },
    { name: 'momo_number', label: 'Mobile money number' }, { name: 'email', label: 'Email' }, { name: 'tin', label: 'TIN' }, { name: 'credit_limit', label: 'Credit limit (GH₵, 0 = no limit)', type: 'number' },
    { name: 'payment_terms_days', label: 'Pays within (days, 0 = on delivery)', type: 'number' }, { name: 'address', label: 'Address', full: true }, { name: 'active', label: 'Active', type: 'checkbox' }, { name: 'notes', label: 'Notes', type: 'textarea' }];
  return <><div className="bar">{can('sales.write') && <button className="btn primary" onClick={() => setM({})}><Icon name="plus" size={18} />New customer</button>}</div>
    <Load r={r}>{rows => <Table name="customers" rows={rows} cols={[{ key: 'code', label: 'Code' }, { key: 'name', label: 'Customer', render: (x: any) => <button className="link" onClick={() => setStmt(x.id)}>{x.name}</button>, csv: (x: any) => x.name },
      { key: 'phone', label: 'Phone' }, { key: 'momo_number', label: 'MoMo' }, { key: 'credit_limit', label: 'Credit limit', right: true, render: (x: any) => (x.credit_limit ? money(x.credit_limit) : '—') },
      { key: 'balance', label: 'Owes us', right: true, render: (x: any) => money(x.balance) }, { key: 'last_sale', label: 'Last sale' }, { key: 'active', label: 'Status', render: (x: any) => <Badge v={x.active ? 'Active' : 'Inactive'} kind={x.active ? 'ok' : 'bad'} /> },
      ...(can('sales.write') ? [{ key: 'e', label: '', render: (x: any) => <button className="btn sm" onClick={() => setM(x)}>Edit</button> }] : [])]} />}</Load>
    {m && <FormModal title={m.id ? `Edit ${m.name}` : 'New customer'} fields={fields} initial={m.id ? { ...m, active: !!m.active } : { active: true, credit_limit: 0, payment_terms_days: 0 }} onClose={() => setM(null)}
      onSubmit={async v => { const b = { ...v, credit_limit: v.credit_limit ?? 0, payment_terms_days: v.payment_terms_days ?? 0 }; if (m.id) await put('/sales/customers/' + m.id, b); else await post('/sales/customers', b); toast('Customer saved'); r.reload(); }} />}
    {stmt && <Statement id={stmt} onClose={() => setStmt(null)} />}</>;
}
function Statement({ id, onClose }: { id: number; onClose: () => void }) {
  const r = useLoad(() => get(`/sales/customers/${id}/statement`), [id]);
  return <Modal title="Customer statement" onClose={onClose}><Load r={r}>{s => <>
    <div className="detail-h"><span className="fi"><Icon name="user" /></span><div><h3>{s.customer.name}</h3><small className="muted">{s.customer.phone || ''}{s.customer.momo_number ? ` · MoMo ${s.customer.momo_number}` : ''}</small></div><b>Balance {money(s.balance)}</b></div>
    <div className="mt"><Table name={'statement-' + s.customer.code} rows={s.lines} search={false} cols={[{ key: 'd', label: 'Date' }, { key: 'ref', label: 'Details' }, { key: 'debit', label: 'Charged', right: true, render: (x: any) => (x.debit ? money(x.debit) : '') },
      { key: 'credit', label: 'Paid / credited', right: true, render: (x: any) => (x.credit ? money(x.credit) : '') }, { key: 'balance', label: 'Balance', right: true, render: (x: any) => money(x.balance) }]} /></div></>}</Load></Modal>;
}
export function SalesOrders() {
  const { can } = useAuth(); const toast = useToast(); const [st, setSt] = useState('CONFIRMED'); const r = useLoad(() => get('/sales/orders' + qs({ status: st === 'ALL' ? undefined : st })), [st]);
  const cust = useLoad(() => get('/sales/customers'), []); const stores = useStores(); const [m, setM] = useState<any>(null);
  return <><div className="bar"><Tabs tabs={[['CONFIRMED', 'To dispatch'], ['DISPATCHED', 'Dispatched'], ['ALL', 'All']]} cur={st} set={setSt} /><span style={{ flex: 1 }} />
    {can('sales.write') && <button className="btn primary" onClick={() => setM({ k: 'new' })}><Icon name="plus" size={18} />New sales order</button>}</div>
    <Load r={r}>{rows => <Table name="sales-orders" rows={rows} cols={[{ key: 'so_no', label: 'Order' }, { key: 'order_date', label: 'Date' }, { key: 'customer_name', label: 'Customer' }, { key: 'warehouse_name', label: 'From store' },
      { key: 'items', label: 'Items', render: (x: any) => x.lines.map((l: any) => `${num(l.qty)} ${l.unit} ${l.item_name}`).join('; '), csv: (x: any) => x.lines.map((l: any) => l.item_name).join('; ') },
      { key: 'total', label: 'Total', right: true, render: (x: any) => money(x.total) }, { key: 'status', label: 'Status', render: (x: any) => <St v={x.status} /> }, { key: 'inv_no', label: 'Invoice' },
      ...(can('sales.write') ? [{ key: 'a', label: '', render: (x: any) => x.status === 'CONFIRMED' ? <span className="row">{can('inventory.issue') && <button className="btn sm primary" onClick={() => setM({ k: 'dispatch', x })}>Dispatch and invoice</button>}<button className="btn sm" onClick={() => setM({ k: 'cancel', x })}>Cancel</button></span> : null }] : [])]} />}</Load>
    {m?.k === 'new' && <NewOrder onClose={() => setM(null)} onDone={r.reload} customers={(cust.data || []).filter((c: any) => c.active)} stores={stores} />}
    {m?.k === 'dispatch' && <FormModal title={`Dispatch ${m.x.so_no} to ${m.x.customer_name} (${money(m.x.total)})`} submitLabel="Dispatch and invoice" onClose={() => setM(null)} initial={{ dispatch_date: today() }} fields={[{ name: 'dispatch_date', label: 'Dispatch date', type: 'date', required: true }]}
      onSubmit={async v => { const o = await post(`/sales/orders/${m.x.id}/dispatch`, v); toast(`Dispatched — invoice ${o.inv_no} for ${money(o.total)}`); r.reload(); }} />}
    {m?.k === 'cancel' && <FormModal title={`Cancel ${m.x.so_no}`} submitLabel="Cancel order" onClose={() => setM(null)} fields={[{ name: 'reason', label: 'Reason', required: true, full: true }]} onSubmit={async v => { await post(`/sales/orders/${m.x.id}/cancel`, v); toast('Order cancelled'); r.reload(); }} />}
  </>;
}
function NewOrder({ onClose, onDone, customers, stores }: { onClose: () => void; onDone: () => void; customers: any[]; stores: any[] }) {
  const toast = useToast(); const [wh, setWh] = useState(''); const av = useLoad(() => (wh ? get('/sales/available?warehouse_id=' + wh) : Promise.resolve([])), [wh]);
  if (!wh) return <FormModal title="New sales order" submitLabel="Next" onClose={onClose} fields={[{ name: 'warehouse_id', label: 'Sell from store', type: 'select', required: true, options: stores.map(s => ({ value: s.id, label: `${s.farm_name} — ${s.name}` })) }]}
    onSubmit={async v => { setWh(String(v.warehouse_id)); throw Object.assign(new Error(''), { keepOpen: true }); }} />;
  if (!av.data) return <Modal title="New sales order" onClose={onClose}><p className="muted">Loading stock…</p></Modal>;
  const items = av.data as any[];
  return <LinesModal title="New sales order" submitLabel="Confirm order" onClose={onClose} initial={{ order_date: today() }}
    header={[{ name: 'customer_id', label: 'Customer', type: 'select', required: true, options: customers.map(c => ({ value: c.id, label: `${c.name}${c.balance > 0 ? ` (owes ${money(c.balance)})` : ''}` })) },
      { name: 'order_date', label: 'Order date', type: 'date', required: true }, { name: 'delivery_date', label: 'Delivery date', type: 'date' }, { name: 'notes', label: 'Notes', full: true }]}
    lineFields={[{ name: 'item_id', label: 'Item', type: 'select', required: true, options: items.map(i => ({ value: i.item_id, label: `${i.name} — ${num(i.available)} ${i.unit} available${i.unit_price != null ? ` @ ${money(i.unit_price)}` : ''}` })), width: '55%' },
      { name: 'qty', label: 'Qty', type: 'number', required: true }, { name: 'unit_price', label: 'Unit price (blank = price list)', type: 'number' }]}
    footer={(_, ls) => <b>Order total {money(ls.reduce((a, l) => a + (Number(l.qty) || 0) * (l.unit_price !== '' ? Number(l.unit_price) : (items.find(i => String(i.item_id) === String(l.item_id))?.unit_price ?? 0)), 0))}</b>}
    onSubmit={async (v, ls) => { const o = await post('/sales/orders', { ...v, warehouse_id: Number(wh), lines: ls.map(l => ({ ...l, unit_price: l.unit_price ?? items.find(i => i.item_id === l.item_id)?.unit_price ?? (() => { throw new Error('Enter a price for items not on the price list.'); })() })) }); toast(`${o.so_no} confirmed — stock reserved`); onDone(); }} />;
}
export function Invoices() {
  const { can, me } = useAuth(); const toast = useToast(); const [tab, setTab] = useState('inv'); const [m, setM] = useState<any>(null);
  const inv = useLoad(() => get('/sales/invoices'), []); const rc = useLoad(() => get('/sales/receipts'), []); const ag = useLoad(() => get('/sales/ageing'), []); const cust = useLoad(() => get('/sales/customers'), []); const pr = useLoad(() => get('/sales/prices'), []);
  const reload = () => { inv.reload(); rc.reload(); ag.reload(); cust.reload(); }; const farms = me?.farms || [];
  const incomeOpts = [['4000', 'Crop sales'], ['4100', 'Poultry sales'], ['4200', 'Livestock sales'], ['4300', 'Other income']].map(([c, n]) => ({ value: c, label: `${c} ${n}` }));
  return <>
    <Load r={inv}>{rows => { const open = rows.filter((x: any) => x.balance > 0); return <div className="cards">
      <Card icon="cedi" l="Customers owe" v={money(open.reduce((a: number, x: any) => a + x.balance, 0))} n={`${open.length} unpaid invoices`} kind="warn" />
      <Card icon="alert" l="Overdue" v={money(rows.filter((x: any) => x.status === 'OVERDUE').reduce((a: number, x: any) => a + x.balance, 0))} n={`${rows.filter((x: any) => x.status === 'OVERDUE').length} invoices`} kind={rows.some((x: any) => x.status === 'OVERDUE') ? 'bad' : 'good'} />
      <Card icon="chart" l="Sales this month" v={money(rows.filter((x: any) => x.invoice_date >= today().slice(0, 7) + '-01').reduce((a: number, x: any) => a + x.total, 0))} kind="good" /></div>; }}</Load>
    <div className="bar"><Tabs tabs={[['inv', 'Invoices'], ['rc', 'Payments received'], ['age', 'Who owes us (ageing)'], ['price', 'Price list']]} cur={tab} set={setTab} /><span style={{ flex: 1 }} />
      {can('sales.write') && <button className="btn primary" onClick={() => setM({ k: 'new' })}><Icon name="plus" size={18} />Quick sale / invoice</button>}</div>
    {tab === 'inv' && <Load r={inv}>{rows => <Table name="invoices" rows={rows} cols={[{ key: 'inv_no', label: 'Invoice', render: (x: any) => <button className="link" onClick={() => setM({ k: 'view', id: x.id })}>{x.inv_no}</button>, csv: (x: any) => x.inv_no },
      { key: 'invoice_date', label: 'Date' }, { key: 'customer_name', label: 'Customer' }, { key: 'due_date', label: 'Due' }, { key: 'total', label: 'Total', right: true, render: (x: any) => money(x.total) },
      { key: 'balance', label: 'Balance', right: true, render: (x: any) => money(x.balance) }, { key: 'status', label: 'Status', render: (x: any) => <St v={x.status} /> },
      { key: 'a', label: '', render: (x: any) => x.balance > 0 && can('sales.receive') ? <button className="btn sm primary" onClick={() => setM({ k: 'pay', x })}>Receive payment</button> : null }]} />}</Load>}
    {tab === 'rc' && <Load r={rc}>{rows => <Table name="receipts" rows={rows} cols={[{ key: 'rcpt_no', label: 'Receipt' }, { key: 'receipt_date', label: 'Date' }, { key: 'customer_name', label: 'Customer' }, { key: 'method', label: 'Method', render: (x: any) => label(x.method) },
      { key: 'reference', label: 'Reference' }, { key: 'invoices', label: 'For invoices' }, { key: 'amount', label: 'Amount', right: true, render: (x: any) => money(x.amount) }]} />}</Load>}
    {tab === 'age' && <Ageing r={ag} who="Customer" />}
    {tab === 'price' && <Load r={pr}>{rows => <Table name="price-list" rows={rows} cols={[{ key: 'sku', label: 'SKU' }, { key: 'name', label: 'Item' }, { key: 'unit', label: 'Unit' }, { key: 'on_hand', label: 'In stock', right: true, render: (x: any) => num(x.on_hand) },
      { key: 'unit_price', label: 'Selling price', right: true, render: (x: any) => (x.unit_price == null ? <span className="muted">not set</span> : money(x.unit_price)) }, { key: 'updated_at', label: 'Updated' },
      ...(can('sales.write') ? [{ key: 'e', label: '', render: (x: any) => <button className="btn sm" onClick={() => setM({ k: 'price', x })}>Set price</button> }] : [])]} />}</Load>}
    {m?.k === 'view' && <InvoiceView id={m.id} onClose={() => { setM(null); reload(); }} />}
    {m?.k === 'pay' && <ReceiveModal x={m.x} onClose={() => setM(null)} onDone={reload} />}
    {m?.k === 'price' && <FormModal title={`Selling price — ${m.x.name}`} onClose={() => setM(null)} initial={{ unit_price: m.x.unit_price ?? '' }} fields={[{ name: 'unit_price', label: `Price per ${m.x.unit} (GH₵)`, type: 'number', required: true }]}
      onSubmit={async v => { await put(`/sales/prices/${m.x.item_id}`, v); toast('Price saved'); pr.reload(); }} />}
    {m?.k === 'new' && <LinesModal title="Quick sale or invoice (no stock movement)" submitLabel="Create invoice" onClose={() => setM(null)} initial={{ invoice_date: today(), farm_id: farms.length === 1 ? farms[0].id : '', method: 'CASH' }}
      header={[{ name: 'customer_id', label: 'Customer', type: 'select', required: true, options: (cust.data || []).filter((c: any) => c.active).map((c: any) => ({ value: c.id, label: c.name })) },
        { name: 'farm_id', label: 'Farm', type: 'select', required: true, options: farms.map(f => ({ value: f.id, label: f.name })) }, { name: 'invoice_date', label: 'Date', type: 'date', required: true },
        ...(can('sales.receive') ? [{ name: 'paid', label: 'Paid now (cash sale)', type: 'checkbox' } as Field, { name: 'method', label: 'Paid by', type: 'select', options: methodOpts } as Field, { name: 'reference', label: 'Payment reference' } as Field] : []),
        { name: 'notes', label: 'Notes', full: true }]}
      lineFields={[{ name: 'description', label: 'Description', required: true, width: '40%' }, { name: 'qty', label: 'Qty', type: 'number', required: true }, { name: 'unit_price', label: 'Unit price', type: 'number', required: true },
        { name: 'income_account_code', label: 'Income type', type: 'select', required: true, options: incomeOpts }]}
      footer={(_, ls) => <b>Total {money(lineTotal(ls, 'qty', 'unit_price'))}</b>}
      onSubmit={async (v, ls) => { const o = await post('/sales/invoices', { customer_id: v.customer_id, farm_id: v.farm_id, invoice_date: v.invoice_date, notes: v.notes, lines: ls,
        paid_now: v.paid ? { method: v.method || 'CASH', account_code: METHOD_ACCOUNTS[v.method || 'CASH'], reference: v.reference } : null }); toast(`Invoice ${o.inv_no} created${o.receipt ? ' and paid' : ''}`); reload(); }} />}
    <p className="muted">To sell stock (eggs, grain, produce), use Sales orders: stock is reserved on the order and taken out when you dispatch. Use a quick sale for animals sold, services or anything not held in stock.</p>
  </>;
}
function ReceiveModal({ x, onClose, onDone }: { x: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  return <FormModal title={`Payment from ${x.customer_name} — ${x.inv_no}`} submitLabel="Record payment" onClose={onClose} initial={{ receipt_date: today(), amount: x.balance, method: 'MOBILE_MONEY' }}
    fields={[{ name: 'amount', label: `Amount (balance ${money(x.balance)})`, type: 'number', required: true }, { name: 'receipt_date', label: 'Date', type: 'date', required: true }, { name: 'method', label: 'Paid by', type: 'select', required: true, options: methodOpts },
      { name: 'reference', label: 'Reference (MoMo transaction ID, slip no.)' }, { name: 'notes', label: 'Notes', type: 'textarea' }]}
    onSubmit={async v => { const o = await post('/sales/receipts', { customer_id: x.customer_id, receipt_date: v.receipt_date, method: v.method, account_code: METHOD_ACCOUNTS[v.method], reference: v.reference, notes: v.notes, allocations: [{ invoice_id: x.id, amount: v.amount }] });
      toast(`${o.rcpt_no}: ${money(o.amount)} received`); onDone(); }} />;
}
function InvoiceView({ id, onClose }: { id: number; onClose: () => void }) {
  const { can } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/sales/invoices/' + id), [id]); const [m, setM] = useState('');
  return <Modal title="Invoice" onClose={onClose}><Load r={r}>{i => <>
    <div className="invoice">
      <div className="inv-h"><div><b>{i.company?.name}</b><small>{[i.company?.address, i.company?.phone, i.company?.email].filter(Boolean).join(' · ')}{i.company?.tin ? ` · TIN ${i.company.tin}` : ''}</small></div>
        <div className="right"><h3>INVOICE {i.inv_no}</h3><small>Date {i.invoice_date} · Due {i.due_date}</small></div></div>
      <p><b>Bill to:</b> {i.customer_name}{i.customer_phone ? ` · ${i.customer_phone}` : ''}{i.so_no ? ` · Order ${i.so_no}` : ''}</p>
      <Table name={i.inv_no} rows={i.lines} search={false} cols={[{ key: 'description', label: 'Description' }, { key: 'qty', label: 'Qty', right: true, render: (l: any) => num(l.qty) }, { key: 'unit_price', label: 'Unit price', right: true, render: (l: any) => money(l.unit_price) },
        { key: 'amount', label: 'Amount', right: true, render: (l: any) => money(l.amount) }]} />
      <Sum rows={[['Total', money(i.total)], ['Paid', money(i.paid)], ...(i.credited ? [['Credited', money(i.credited)] as [string, string]] : []), ['Balance due', money(i.balance)], ['Status', <St key="s" v={i.status} />]]} />
      {i.receipts.length > 0 && <p className="muted mt">Payments: {i.receipts.map((x: any) => `${x.receipt_date} ${label(x.method)} ${money(x.amount)}${x.reference ? ' (' + x.reference + ')' : ''}`).join('; ')}</p>}
      {i.credit_notes.length > 0 && <p className="muted">Credit notes: {i.credit_notes.map((x: any) => `${x.cn_no} ${money(x.amount)} — ${x.reason}`).join('; ')}</p>}
      {can('sales.read') && i.cost_of_sales > 0 && <p className="muted noprint">Cost of stock sold {money(i.cost_of_sales)} · gross margin {money(i.gross_margin)}</p>}
    </div>
    <div className="row mt noprint">{i.balance > 0 && can('sales.receive') && <button className="btn primary sm" onClick={() => setM('pay')}>Receive payment</button>}
      {i.balance > 0 && can('sales.credit') && <button className="btn sm" onClick={() => setM('cn')}>Credit note</button>}<button className="btn sm" onClick={() => window.print()}>Print</button></div>
    {m === 'pay' && <ReceiveModal x={i} onClose={() => setM('')} onDone={r.reload} />}
    {m === 'cn' && <FormModal title={`Credit note on ${i.inv_no}`} submitLabel="Issue credit note" onClose={() => setM('')} initial={{ cn_date: today() }} fields={[{ name: 'amount', label: `Amount (max ${money(i.balance)})`, type: 'number', required: true }, { name: 'cn_date', label: 'Date', type: 'date', required: true }, { name: 'reason', label: 'Reason', required: true, full: true }]}
      onSubmit={async v => { const o = await post(`/sales/invoices/${id}/credit`, v); toast(`Credit note ${o.cn_no} issued`); r.reload(); }} />}
  </>}</Load></Modal>;
}
