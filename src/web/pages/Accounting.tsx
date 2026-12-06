import { useState } from 'react';
import { get, money, post, put, qs, today } from '../api';
import { useAuth } from '../auth';
import { Badge, Card, Field, FormModal, Load, Modal, Table, Tabs, errMsg, useLoad, useToast } from '../ui';

const TYPES = ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'];
export function Accounts() {
  const { can } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/accounting/accounts'), []); const [m, setM] = useState<any>(null);
  const edit = can('accounting.coa');
  return <><div className="bar">{edit && <button className="btn primary" onClick={() => setM({})}>+ New account</button>}</div>
    <Load r={r}>{rows => <Table name="chart-of-accounts" rows={rows} cols={[{ key: 'code', label: 'Code' }, { key: 'name', label: 'Account' }, { key: 'type', label: 'Type' }, { key: 'subtype', label: 'Subtype' }, { key: 'is_cash', label: 'Cash/bank', render: (x: any) => x.is_cash ? 'Yes' : '' },
      { key: 'active', label: 'Status', render: (x: any) => <Badge v={x.active ? 'Active' : 'Inactive'} kind={x.active ? 'ok' : 'bad'} /> }, ...(edit ? [{ key: 'e', label: '', render: (x: any) => <button className="btn sm" onClick={() => setM(x)}>Edit</button> }] : [])]} />}</Load>
    {m && (m.id ? <FormModal title={`Edit ${m.code}`} fields={[{ name: 'name', label: 'Name', required: true }, { name: 'active', label: 'Active', type: 'checkbox' }]} initial={{ name: m.name, active: !!m.active }} onClose={() => setM(null)} onSubmit={async v => { await put('/accounting/accounts/' + m.id, v); toast('Account updated'); r.reload(); }} />
      : <FormModal title="New account" fields={[{ name: 'code', label: 'Code (4–8 digits)', required: true }, { name: 'name', label: 'Name', required: true }, { name: 'type', label: 'Type', type: 'select', required: true, options: TYPES.map(t => ({ value: t, label: t })) }, { name: 'subtype', label: 'Subtype' }, { name: 'is_cash', label: 'Cash or bank account', type: 'checkbox' }]} onClose={() => setM(null)} onSubmit={async v => { await post('/accounting/accounts', v); toast('Account created'); r.reload(); }} />)}</>;
}

export function Journals() {
  const { can, me, farmId } = useAuth(); const toast = useToast(); const [status, setStatus] = useState(''); const r = useLoad(() => get('/accounting/journals' + qs({ status, limit: 300 })), [status]); const [view, setView] = useState<any>(null); const [nw, setNw] = useState(false);
  const open = async (id: number) => { try { setView(await get('/accounting/journals/' + id)); } catch (x) { toast(errMsg(x), 'err'); } };
  void me; void farmId;
  return <><div className="bar">{can('accounting.journal') && <button className="btn primary" onClick={() => setNw(true)}>+ New journal</button>}
    <select style={{ maxWidth: 180 }} aria-label="Status" value={status} onChange={e => setStatus(e.target.value)}><option value="">All statuses</option><option>DRAFT</option><option>POSTED</option><option>REVERSED</option></select></div>
    <Load r={r}>{rows => <Table name="journals" rows={rows} cols={[{ key: 'journal_no', label: 'No.' }, { key: 'journal_date', label: 'Date' }, { key: 'description', label: 'Description' }, { key: 'source_type', label: 'Source' }, { key: 'reference', label: 'Ref.' }, { key: 'total', label: 'Amount', right: true, render: (x: any) => money(x.total) }, { key: 'status', label: 'Status', render: (x: any) => <Badge v={x.status} /> }, { key: 'v', label: '', render: (x: any) => <button className="btn sm" onClick={() => open(x.id)}>Open</button> }]} />}</Load>
    {view && <JournalView j={view} onClose={() => setView(null)} onChange={() => { setView(null); r.reload(); }} />}
    {nw && <JournalForm onClose={() => setNw(false)} onDone={() => { setNw(false); r.reload(); }} />}</>;
}
function JournalView({ j, onClose, onChange }: { j: any; onClose: () => void; onChange: () => void }) {
  const { can } = useAuth(); const toast = useToast(); const [rev, setRev] = useState(false);
  const act = async (p: string) => { try { await post(`/accounting/journals/${j.id}/${p}`, {}); toast('Journal posted'); onChange(); } catch (x) { toast(errMsg(x), 'err'); } };
  const del = async () => { if (!confirm('Delete this draft journal?')) return; try { await api('DELETE', `/accounting/journals/${j.id}`); toast('Draft deleted'); onChange(); } catch (x) { toast(errMsg(x), 'err'); } };
  const lines = j.lines || [];
  return <Modal title={`${j.journal_no} — ${j.status}`} onClose={onClose}><p>{j.description}<br /><span className="muted">{j.journal_date}{j.reference ? ` · ${j.reference}` : ''}{j.reversed_by ? ` · reversed by journal #${j.reversed_by}` : ''}</span></p>
    <Table name={j.journal_no} search={false} rows={lines} cols={[{ key: 'code', label: 'Account', render: (l: any) => `${l.account_code || l.code} ${l.account_name || l.name || ''}`, csv: (l: any) => l.account_code || l.code }, { key: 'memo', label: 'Memo' }, { key: 'debit', label: 'Debit', right: true, render: (l: any) => l.debit ? money(l.debit) : '' }, { key: 'credit', label: 'Credit', right: true, render: (l: any) => l.credit ? money(l.credit) : '' }]} />
    <div className="row mt">{j.status === 'DRAFT' && can('accounting.post') && <button className="btn primary" onClick={() => act('post')}>Post journal</button>}{j.status === 'DRAFT' && <button className="btn danger" onClick={del}>Delete draft</button>}
      {j.status === 'POSTED' && can('accounting.post') && <button className="btn danger" onClick={() => setRev(true)}>Reverse…</button>}</div>
    {rev && <FormModal title="Reverse journal" fields={[{ name: 'reason', label: 'Reason (min 5 characters)', required: true, full: true }]} onClose={() => setRev(false)} submitLabel="Reverse journal" onSubmit={async v => { await post(`/accounting/journals/${j.id}/reverse`, { reason: v.reason }); toast('Journal reversed'); onChange(); }} />}</Modal>;
}
import { api } from '../api';
function JournalForm({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { me, can } = useAuth(); const toast = useToast(); const accts = useLoad(() => get('/accounting/accounts'), []); const cc = useLoad(() => get('/accounting/cost-centres'), []);
  const [h, setH] = useState<any>({ date: today(), description: '', reference: '', farm_id: me?.farms[0]?.id || '' }); const [lines, setLines] = useState<any[]>([{}, {}]);
  const dr = lines.reduce((s, l) => s + (+l.debit || 0), 0), cr = lines.reduce((s, l) => s + (+l.credit || 0), 0); const bal = Math.round(dr * 100) === Math.round(cr * 100) && dr > 0;
  const upd = (i: number, k: string, v: any) => setLines(lines.map((l, j) => j === i ? { ...l, [k]: v } : l));
  const save = async (post_: boolean) => { try { await post('/accounting/journals', { date: h.date, description: h.description, reference: h.reference || null, farm_id: h.farm_id ? +h.farm_id : null, post: post_,
      lines: lines.filter(l => l.account_id && (+l.debit || +l.credit)).map(l => ({ account_id: +l.account_id, debit: +l.debit || 0, credit: +l.credit || 0, cost_centre_id: l.cc ? +l.cc : null, memo: l.memo || null, farm_id: h.farm_id ? +h.farm_id : null })) }); toast(post_ ? 'Journal posted' : 'Draft saved'); onDone(); } catch (x) { toast(errMsg(x), 'err'); } };
  return <Modal title="New journal" onClose={onClose}><div className="form"><label className="f">Date *<input type="date" value={h.date} onChange={e => setH({ ...h, date: e.target.value })} /></label>
    <label className="f">Farm<select value={h.farm_id} onChange={e => setH({ ...h, farm_id: e.target.value })}>{me?.user.all_farms && <option value="">Company-wide</option>}{me?.farms.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
    <label className="f">Reference<input value={h.reference} onChange={e => setH({ ...h, reference: e.target.value })} /></label><label className="f full">Description *<input value={h.description} onChange={e => setH({ ...h, description: e.target.value })} /></label></div>
    <div className="tw mt"><table><thead><tr><th>Account</th><th>Cost centre</th><th>Memo</th><th className="r">Debit</th><th className="r">Credit</th></tr></thead><tbody>{lines.map((l, i) => <tr key={i}>
      <td><select aria-label="Account" value={l.account_id || ''} onChange={e => upd(i, 'account_id', e.target.value)}><option value="">Select…</option>{(accts.data || []).filter((a: any) => a.active).map((a: any) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select></td>
      <td><select aria-label="Cost centre" value={l.cc || ''} onChange={e => upd(i, 'cc', e.target.value)}><option value="">—</option>{(cc.data || []).map((c: any) => <option key={c.id} value={c.id}>{c.code}</option>)}</select></td>
      <td><input aria-label="Memo" value={l.memo || ''} onChange={e => upd(i, 'memo', e.target.value)} /></td>
      <td><input aria-label="Debit" type="number" step="0.01" min="0" value={l.debit || ''} onChange={e => upd(i, 'debit', e.target.value)} /></td><td><input aria-label="Credit" type="number" step="0.01" min="0" value={l.credit || ''} onChange={e => upd(i, 'credit', e.target.value)} /></td></tr>)}
      <tr><td colSpan={3} className="r"><b>Totals</b></td><td className="r"><b>{money(dr)}</b></td><td className="r"><b>{money(cr)}</b></td></tr></tbody></table></div>
    <p className={bal ? 'muted' : 'err-text'}>{bal ? 'Balanced.' : `Out of balance by ${money(Math.abs(dr - cr))}.`}</p>
    <div className="row"><button className="btn sm" onClick={() => setLines([...lines, {}])}>+ Add line</button><span style={{ flex: 1 }} /><button className="btn" onClick={() => save(false)} disabled={!h.description}>Save draft</button>{can('accounting.post') && <button className="btn primary" disabled={!bal || !h.description} onClick={() => save(true)}>Post</button>}</div></Modal>;
}

export function Vouchers() {
  const { me } = useAuth(); const toast = useToast(); const accts = useLoad(() => get('/accounting/accounts'), []); const cc = useLoad(() => get('/accounting/cost-centres'), []);
  const [v, setV] = useState<any>({ type: 'PAYMENT', date: today(), farm_id: me?.farms[0]?.id || '' }); const [out, setOut] = useState<any>(null);
  const set = (k: string, x: any) => setV({ ...v, [k]: x }); const A = accts.data || [];
  const submit = async (e: React.FormEvent) => { e.preventDefault(); try { setOut(await post('/accounting/vouchers', { type: v.type, date: v.date, cash_account_code: v.cash, other_account_code: v.other, amount: +v.amount, description: v.description, farm_id: +v.farm_id, cost_centre_id: v.cc ? +v.cc : null, reference: v.reference || null })); toast('Voucher posted'); setV({ ...v, amount: '', description: '', reference: '' }); } catch (x) { toast(errMsg(x), 'err'); } };
  return <form className="panel glass" onSubmit={submit}><h3>Cash / bank voucher</h3>
    <p className="muted">Records cash paid or received against another account. Mobile Money and bank feeds are not connected; enter the transaction manually.</p>
    <div className="form"><label className="f">Type<select value={v.type} onChange={e => set('type', e.target.value)}><option value="PAYMENT">Payment (money out)</option><option value="RECEIPT">Receipt (money in)</option></select></label>
      <label className="f">Date *<input type="date" required value={v.date} onChange={e => set('date', e.target.value)} /></label>
      <label className="f">Farm *<select required value={v.farm_id} onChange={e => set('farm_id', e.target.value)}><option value="">Select…</option>{me?.farms.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
      <label className="f">Cash / bank account *<select required value={v.cash || ''} onChange={e => set('cash', e.target.value)}><option value="">Select…</option>{A.filter((a: any) => a.is_cash && a.active).map((a: any) => <option key={a.id} value={a.code}>{a.code} {a.name}</option>)}</select></label>
      <label className="f">{v.type === 'PAYMENT' ? 'Expense / account paid *' : 'Income / account credited *'}<select required value={v.other || ''} onChange={e => set('other', e.target.value)}><option value="">Select…</option>{A.filter((a: any) => !a.is_cash && a.active).map((a: any) => <option key={a.id} value={a.code}>{a.code} {a.name}</option>)}</select></label>
      <label className="f">Amount (GH₵) *<input type="number" step="0.01" min="0.01" required value={v.amount || ''} onChange={e => set('amount', e.target.value)} /></label>
      <label className="f">Cost centre<select value={v.cc || ''} onChange={e => set('cc', e.target.value)}><option value="">—</option>{(cc.data || []).map((c: any) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}</select></label>
      <label className="f">Reference<input value={v.reference || ''} onChange={e => set('reference', e.target.value)} /></label><label className="f full">Description *<input required value={v.description || ''} onChange={e => set('description', e.target.value)} /></label></div>
    <div className="row mt"><button className="btn primary">Post voucher</button></div>{out && <div className="note mt">Posted as journal {out.journal_no || '#' + out.journal_id}.</div>}</form>;
}

export function CostCentres() {
  const { can, me } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/accounting/cost-centres'), []); const [m, setM] = useState(false);
  const fields: Field[] = [{ name: 'code', label: 'Code', required: true }, { name: 'name', label: 'Name', required: true }, { name: 'farm_id', label: 'Farm', type: 'select', options: (me?.farms || []).map(f => ({ value: f.id, label: f.name })) }, { name: 'enterprise_type', label: 'Enterprise', type: 'select', required: true, options: ['CROP', 'POULTRY', 'LIVESTOCK', 'ADMIN', 'SHARED'].map(x => ({ value: x, label: x })) }];
  return <><div className="bar">{can('accounting.coa') && <button className="btn primary" onClick={() => setM(true)}>+ New cost centre</button>}</div>
    <Load r={r}>{rows => <Table name="cost-centres" rows={rows} cols={[{ key: 'code', label: 'Code' }, { key: 'name', label: 'Name' }, { key: 'enterprise_type', label: 'Enterprise' }, { key: 'farm_id', label: 'Farm', render: (x: any) => me?.farms.find(f => f.id === x.farm_id)?.name || (x.farm_id ? '#' + x.farm_id : 'Company') }]} />}</Load>
    {m && <FormModal title="New cost centre" fields={fields} onClose={() => setM(false)} onSubmit={async v => { await post('/accounting/cost-centres', v); toast('Cost centre created'); r.reload(); }} />}</>;
}

export function Periods() {
  const { can } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/accounting/periods'), []); const [re, setRe] = useState<any>(null);
  const close = async (p: any) => { try { await post(`/accounting/periods/${p.id}/close`, {}); toast('Period closed'); r.reload(); } catch (x) { toast(errMsg(x), 'err'); } };
  return <><div className="note">Journals cannot be posted into a closed period. Reopening needs a reason and is audited.</div>
    <Load r={r}>{rows => <Table name="periods" rows={rows} cols={[{ key: 'name', label: 'Period' }, { key: 'start_date', label: 'From' }, { key: 'end_date', label: 'To' }, { key: 'status', label: 'Status', render: (x: any) => <Badge v={x.status} kind={x.status === 'OPEN' ? 'ok' : 'warn'} /> },
      ...(can('accounting.periods') ? [{ key: 'a', label: '', render: (x: any) => x.status === 'OPEN' ? <button className="btn sm" onClick={() => close(x)}>Close</button> : <button className="btn sm" onClick={() => setRe(x)}>Reopen</button> }] : [])]} />}</Load>
    {re && <FormModal title={`Reopen ${re.name}`} fields={[{ name: 'reason', label: 'Reason (min 5 characters)', required: true, full: true }]} onClose={() => setRe(null)} onSubmit={async v => { await post(`/accounting/periods/${re.id}/reopen`, v); toast('Period reopened'); r.reload(); }} />}</>;
}

export function Reports() {
  const { me, farmId } = useAuth(); const [tab, setTab] = useState('tb'); const y = today().slice(0, 4);
  const [asOf, setAsOf] = useState(today()); const [from, setFrom] = useState(`${y}-01-01`); const [to, setTo] = useState(today()); const [acct, setAcct] = useState('');
  const accts = useLoad(() => get('/accounting/accounts'), []);
  const tb = useLoad(() => (tab === 'tb' ? get('/accounting/reports/trial-balance' + qs({ as_of: asOf, farm_id: farmId })) : Promise.resolve(null)), [tab, asOf, farmId]);
  const is = useLoad(() => (tab === 'is' ? get('/accounting/reports/income-statement' + qs({ from, to, farm_id: farmId })) : Promise.resolve(null)), [tab, from, to, farmId]);
  const bs = useLoad(() => (tab === 'bs' ? get('/accounting/reports/balance-sheet' + qs({ as_of: asOf, farm_id: farmId })) : Promise.resolve(null)), [tab, asOf, farmId]);
  const gl = useLoad(() => (tab === 'gl' && acct ? get('/accounting/reports/general-ledger' + qs({ account_id: acct, from, to, farm_id: farmId })) : Promise.resolve(null)), [tab, acct, from, to, farmId]);
  void me;
  const Dates = ({ range }: { range?: boolean }) => <div className="bar noprint">{range ? <><label className="f">From<input type="date" value={from} onChange={e => setFrom(e.target.value)} /></label><label className="f">To<input type="date" value={to} onChange={e => setTo(e.target.value)} /></label></> : <label className="f">As of<input type="date" value={asOf} onChange={e => setAsOf(e.target.value)} /></label>}</div>;
  const sect = (title: string, rows: any[], total: number) => <div className="panel glass"><h3>{title}</h3><Table name={title} search={false} rows={rows} cols={[{ key: 'code', label: 'Code' }, { key: 'name', label: 'Account' }, { key: 'amount', label: 'Amount', right: true, render: (x: any) => money(x.amount ?? x.balance ?? x.net ?? (x.credit - x.debit)), csv: (x: any) => x.amount ?? x.balance ?? x.net ?? (x.credit - x.debit) }]} /><p className="right"><b>Total {money(total)}</b></p></div>;
  return <><Tabs tabs={[['tb', 'Trial balance'], ['is', 'Income statement'], ['bs', 'Balance sheet'], ['gl', 'General ledger']]} cur={tab} set={setTab} />
    {tab === 'tb' && <><Dates /><Load r={tb}>{d => <><Table name="trial-balance" rows={d.rows} cols={[{ key: 'code', label: 'Code' }, { key: 'name', label: 'Account' }, { key: 'type', label: 'Type' }, { key: 'debit', label: 'Debit', right: true, render: (x: any) => x.debit ? money(x.debit) : '' }, { key: 'credit', label: 'Credit', right: true, render: (x: any) => x.credit ? money(x.credit) : '' }]} />
      <div className="cards mt"><Card l="Total debit" v={money(d.total_debit)} /><Card l="Total credit" v={money(d.total_credit)} /><Card l="Balanced" v={d.total_debit === d.total_credit ? 'Yes' : 'NO'} kind={d.total_debit === d.total_credit ? 'good' : 'bad'} /></div></>}</Load></>}
    {tab === 'is' && <><Dates range /><Load r={is}>{d => <><div className="grid2">{sect('Income', d.income, d.total_income)}{sect('Expenses', d.expenses, d.total_expenses)}</div><div className="cards"><Card l="Net result" v={money(d.net_result)} kind={d.net_result >= 0 ? 'good' : 'bad'} /></div></>}</Load></>}
    {tab === 'bs' && <><Dates /><Load r={bs}>{d => <><div className="grid2">{sect('Assets', d.assets, d.total_assets)}<div>{sect('Liabilities', d.liabilities, d.total_liabilities)}{sect('Equity', d.equity, d.total_equity)}</div></div>
      <div className="cards"><Card l="Unclosed earnings" v={money(d.earnings_not_yet_closed)} /><Card l="Balanced" v={d.balanced ? 'Yes' : 'NO'} kind={d.balanced ? 'good' : 'bad'} /></div><div className="note">{d.note}</div></>}</Load></>}
    {tab === 'gl' && <><div className="bar noprint"><select style={{ maxWidth: 360 }} aria-label="Account" value={acct} onChange={e => setAcct(e.target.value)}><option value="">Select account…</option>{(accts.data || []).map((a: any) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select><label className="f">From<input type="date" value={from} onChange={e => setFrom(e.target.value)} /></label><label className="f">To<input type="date" value={to} onChange={e => setTo(e.target.value)} /></label></div>
      {acct ? <Load r={gl}>{d => <><p>Opening balance {money(d.opening_balance)} · Closing balance <b>{money(d.closing_balance)}</b></p><Table name="general-ledger" rows={d.lines} cols={[{ key: 'date', label: 'Date' }, { key: 'journal_no', label: 'Journal' }, { key: 'description', label: 'Description' }, { key: 'debit', label: 'Debit', right: true, render: (x: any) => x.debit ? money(x.debit) : '' }, { key: 'credit', label: 'Credit', right: true, render: (x: any) => x.credit ? money(x.credit) : '' }, { key: 'balance', label: 'Balance', right: true, render: (x: any) => money(x.balance) }]} /></>}</Load> : <p className="muted">Choose an account.</p>}</>}</>;
}
