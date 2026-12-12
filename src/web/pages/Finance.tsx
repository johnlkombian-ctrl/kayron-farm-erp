import { useState } from 'react';
import { get, money, post, put, today } from '../api';
import { useAuth } from '../auth';
import { Icon } from '../icons';
import { Badge, errMsg, FormModal, Load, Modal, Table, useLoad, useToast } from '../ui';

/* Budgets (budget vs actual) and bank / mobile money reconciliation. */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function Budgets() {
  const { can, me } = useAuth(); const toast = useToast(); const [year, setYear] = useState(Number(today().slice(0, 4))); const [farm, setFarm] = useState<string>(me?.user.all_farms ? '' : String(me?.farms[0]?.id ?? ''));
  const r = useLoad(() => get(`/accounting/budgets?year=${year}${farm ? '&farm_id=' + farm : ''}`), [year, farm]); const accts = useLoad(() => get('/accounting/accounts'), []);
  const [edit, setEdit] = useState<Record<string, string[]> | null>(null); const [add, setAdd] = useState(false); const [busy, setBusy] = useState(false);
  const start = () => setEdit(Object.fromEntries((r.data?.rows || []).filter((x: any) => x.budget_year > 0).map((x: any) => [x.code, x.budget.map((v: number) => (v ? String(v) : ''))])));
  const save = async () => { setBusy(true); try { await put('/accounting/budgets', { year, farm_id: farm ? Number(farm) : null, lines: Object.entries(edit!).map(([code, ms]) => ({ account_code: code, months: ms.map(v => Number(v) || 0) })) }); toast('Budget saved'); setEdit(null); r.reload(); }
    catch (e) { toast(errMsg(e), 'err'); } finally { setBusy(false); } };
  const name = (code: string) => (accts.data || []).find((a: any) => a.code === code)?.name || code;
  return <><div className="bar"><select value={year} onChange={e => setYear(Number(e.target.value))} aria-label="Year">{[year - 1, year, year + 1].map(y => <option key={y}>{y}</option>)}</select>
    <select value={farm} onChange={e => setFarm(e.target.value)} aria-label="Farm">{me?.user.all_farms && <option value="">Whole company</option>}{(me?.farms || []).map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select>
    <span style={{ flex: 1 }} />{can('accounting.budget') && !edit && <button className="btn primary" onClick={start}><Icon name="sliders" size={18} />Set budget</button>}</div>
    {edit ? <div className="panel"><h3>Budget {year} — monthly amounts (GH₵)</h3><div className="tw"><table className="lines budget"><thead><tr><th>Account</th>{MONTHS.map(m => <th key={m}>{m}</th>)}<th>Year</th><th /></tr></thead><tbody>
      {Object.entries(edit).map(([code, ms]) => <tr key={code}><td><b>{code}</b> {name(code)}<br /><button type="button" className="btn sm ghost" onClick={() => setEdit({ ...edit, [code]: ms.map(() => ms[0]) })}>Same every month</button></td>
        {ms.map((v, i) => <td key={i}><input type="number" min="0" step="any" value={v} onChange={e => setEdit({ ...edit, [code]: ms.map((x, j) => (j === i ? e.target.value : x)) })} /></td>)}
        <td className="right">{money(ms.reduce((s, x) => s + (Number(x) || 0), 0))}</td><td><button type="button" className="btn sm ghost" aria-label="Remove" onClick={() => setEdit({ ...edit, [code]: ms.map(() => '') })}><Icon name="close" size={16} /></button></td></tr>)}</tbody></table></div>
      <div className="row mt"><button type="button" className="btn sm" onClick={() => setAdd(true)}><Icon name="plus" size={16} />Add account</button><span style={{ flex: 1 }} /><button className="btn primary" disabled={busy} onClick={save}>Save budget</button><button className="btn" onClick={() => setEdit(null)}>Cancel</button></div></div>
      : <Load r={r}>{d => <Table name={`budget-${year}`} rows={d.rows} empty="No budget or activity for this year yet." cols={[{ key: 'code', label: 'Account', render: (x: any) => `${x.code} ${x.name}`, csv: (x: any) => `${x.code} ${x.name}` },
        { key: 'budget_year', label: 'Budget (year)', right: true, render: (x: any) => money(x.budget_year) }, { key: 'budget_to_date', label: `Budget to ${MONTHS[Math.max(0, d.months_to_date - 1)]}`, right: true, render: (x: any) => money(x.budget_to_date) },
        { key: 'actual_to_date', label: 'Actual to date', right: true, render: (x: any) => money(x.actual_to_date) },
        { key: 'variance_to_date', label: 'Better / (worse)', right: true, render: (x: any) => x.budget_year ? <b className={x.variance_to_date < 0 ? 'err-text' : ''}>{x.variance_to_date < 0 ? `(${money(-x.variance_to_date)})` : money(x.variance_to_date)}</b> : <span className="muted">no budget</span> },
        { key: 'pct', label: 'Used', right: true, render: (x: any) => (x.budget_year ? `${Math.round((x.actual_to_date / x.budget_year) * 100)}%` : '') }]} />}</Load>}
    {add && edit && <FormModal title="Add account to budget" onClose={() => setAdd(false)} fields={[{ name: 'code', label: 'Account', type: 'select', required: true, options: (accts.data || []).filter((a: any) => ['INCOME', 'EXPENSE'].includes(a.type) && !edit[a.code]).map((a: any) => ({ value: a.code, label: `${a.code} ${a.name}` })) },
      { name: 'monthly', label: 'Amount each month (GH₵)', type: 'number' }]} onSubmit={async v => { setEdit({ ...edit, [v.code]: Array(12).fill(v.monthly ? String(v.monthly) : '') }); }} />}
  </>;
}
export function Reconcile() {
  const { can } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/accounting/reconciliations'), []); const [m, setM] = useState(false); const [open, setOpen] = useState<number | null>(null);
  return <><div className="bar"><span style={{ flex: 1 }} />{can('accounting.reconcile') && <button className="btn primary" onClick={() => setM(true)}><Icon name="plus" size={18} />New reconciliation</button>}</div>
    <p className="muted">Tick off each item in the books that also appears on the bank or mobile money statement. When the ticked items match the statement balance, the account is reconciled.</p>
    <Load r={r}>{d => <Table name="reconciliations" rows={d.statements} empty="No reconciliations yet." cols={[{ key: 'statement_date', label: 'Statement date' }, { key: 'account_name', label: 'Account', render: (x: any) => `${x.account_code} ${x.account_name}` },
      { key: 'reference', label: 'Statement ref.' }, { key: 'closing_balance', label: 'Statement balance', right: true, render: (x: any) => money(x.closing_balance) }, { key: 'status', label: 'Status', render: (x: any) => <Badge v={x.status} kind={x.status === 'RECONCILED' ? 'ok' : 'warn'} /> },
      { key: 'reconciled_by_name', label: 'Reconciled by' }, { key: 'o', label: '', render: (x: any) => <button className="btn sm" onClick={() => setOpen(x.id)}>{x.status === 'OPEN' ? 'Continue' : 'View'}</button> }]} />}</Load>
    {m && <FormModal title="New reconciliation" onClose={() => setM(false)} initial={{ statement_date: today() }} fields={[{ name: 'account_code', label: 'Account', type: 'select', required: true, options: (r.data?.accounts || []).map((a: any) => ({ value: a.code, label: `${a.code} ${a.name}` })) },
      { name: 'statement_date', label: 'Statement end date', type: 'date', required: true }, { name: 'closing_balance', label: 'Closing balance on the statement (GH₵)', type: 'number', required: true }, { name: 'reference', label: 'Statement reference' }]}
      onSubmit={async v => { const o = await post('/accounting/reconciliations', v); toast('Started'); r.reload(); setTimeout(() => setOpen(o.id), 0); }} />}
    {open && <RecView id={open} onClose={() => { setOpen(null); r.reload(); }} />}
  </>;
}
function RecView({ id, onClose }: { id: number; onClose: () => void }) {
  const { can } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/accounting/reconciliations/' + id), [id]); const [d, setD] = useState<any>(null); const cur = d || r.data;
  const tick = async (ids: number[], cleared: boolean) => { try { setD(await post(`/accounting/reconciliations/${id}/tick`, { line_ids: ids, cleared })); } catch (e) { toast(errMsg(e), 'err'); } };
  const act = async (p: string, msg: string) => { try { await post(`/accounting/reconciliations/${id}/${p}`, {}); toast(msg); onClose(); } catch (e) { toast(errMsg(e), 'err'); } };
  return <Modal title="Reconciliation" onClose={onClose}><Load r={r}>{() => { const x = cur; const editable = x.status === 'OPEN' && can('accounting.reconcile'); return <>
    <div className="stats wide"><div className="stat"><small>Statement balance</small><b>{money(x.closing_balance)}</b></div><div className="stat"><small>Ticked (cleared)</small><b>{money(x.cleared)}</b></div>
      <div className="stat"><small>Difference</small><b className={Math.abs(x.difference) > 0.001 ? 'err-text' : ''}>{money(x.difference)}</b></div><div className="stat"><small>Balance in the books</small><b>{money(x.book_balance)}</b></div></div>
    <p className="muted">{x.account_code} {x.account_name} · statement to {x.statement_date}. Items not on the statement yet (e.g. cheques not cleared) stay unticked and carry forward.</p>
    {editable && <div className="row"><button className="btn sm" onClick={() => tick(x.lines.filter((l: any) => !l.ticked).map((l: any) => l.id), true)}>Tick all</button><button className="btn sm" onClick={() => tick(x.lines.filter((l: any) => l.ticked).map((l: any) => l.id), false)}>Untick all</button></div>}
    <div className="mt"><Table name="rec-lines" rows={x.lines} cols={[{ key: 't', label: '', render: (l: any) => <input type="checkbox" checked={l.ticked} disabled={!editable} onChange={e => tick([l.id], e.target.checked)} aria-label="Cleared" /> },
      { key: 'journal_date', label: 'Date' }, { key: 'description', label: 'Details' }, { key: 'reference', label: 'Ref.' }, { key: 'in', label: 'In', right: true, render: (l: any) => (l.amount > 0 ? money(l.amount) : '') }, { key: 'out', label: 'Out', right: true, render: (l: any) => (l.amount < 0 ? money(-l.amount) : '') }]} /></div>
    {editable && <div className="row mt"><button className="btn primary" disabled={Math.abs(x.difference) > 0.001} onClick={() => act('finish', 'Reconciled')}>Finish reconciliation</button><button className="btn danger" onClick={() => act('delete', 'Deleted')}>Delete</button>
      {Math.abs(x.difference) > 0.001 && <span className="muted">Bank charges or interest not in the books yet? Post them with a payment or receipt voucher, then tick them here.</span>}</div>}
  </>; }}</Load></Modal>;
}
