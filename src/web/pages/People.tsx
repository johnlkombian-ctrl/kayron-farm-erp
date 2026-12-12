import { useMemo, useState } from 'react';
import { get, money, num, post, put, today } from '../api';
import { useAuth } from '../auth';
import { Icon } from '../icons';
import { Badge, Card, errMsg, Field, FormModal, Load, Modal, Table, Tabs, useLoad, useToast } from '../ui';

/* People (R10): employees, attendance, leave. Payroll: runs, payslips, settings, statutory payments. */
const label = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');
const kindOf = (st: string) => (['ACTIVE', 'APPROVED', 'PAID', 'PRESENT'].includes(st) ? 'ok' : ['REJECTED', 'CANCELLED', 'LEFT', 'ABSENT'].includes(st) ? 'bad' : 'warn');
const St = ({ v }: { v: string }) => <Badge v={v} kind={kindOf(v)} />;
const lastMonth = () => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 7); };
const useFarmPick = () => { const { me, farmId } = useAuth(); const farms = me?.farms || []; const [f, setF] = useState<number>(farmId || farms[0]?.id || 0); return { farms, f, setF }; };
const FarmSelect = ({ farms, f, setF }: { farms: { id: number; name: string }[]; f: number; setF: (n: number) => void }) =>
  farms.length > 1 ? <select value={f} onChange={e => setF(Number(e.target.value))} aria-label="Farm">{farms.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select> : null;

export function Employees() {
  const { can, me } = useAuth(); const toast = useToast(); const [st, setSt] = useState('ACTIVE'); const r = useLoad(() => get('/hr/employees?status=' + st), [st]);
  const cc = useLoad(() => (can('accounting.read') ? get('/accounting/cost-centres') : Promise.resolve([])), []); const [m, setM] = useState<any>(null);
  const farms = me?.farms || [];
  const fields: Field[] = [{ name: 'name', label: 'Full name', required: true }, { name: 'farm_id', label: 'Farm', type: 'select', required: true, options: farms.map(f => ({ value: f.id, label: f.name })) },
    { name: 'job_title', label: 'Job title' }, { name: 'department', label: 'Department' }, { name: 'phone', label: 'Phone' }, { name: 'momo_number', label: 'Mobile money number' },
    { name: 'employment_type', label: 'Employment', type: 'select', required: true, options: [{ value: 'PERMANENT', label: 'Permanent' }, { value: 'CONTRACT', label: 'Contract' }, { value: 'CASUAL', label: 'Casual' }] },
    { name: 'pay_basis', label: 'Paid', type: 'select', required: true, options: [{ value: 'MONTHLY', label: 'Monthly salary' }, { value: 'DAILY', label: 'Daily rate' }] },
    { name: 'base_rate', label: 'Salary / daily rate (GH₵)', type: 'number', required: true }, { name: 'pay_method', label: 'Pay by', type: 'select', required: true, options: [{ value: 'MOBILE_MONEY', label: 'Mobile money' }, { value: 'BANK', label: 'Bank' }, { value: 'CASH', label: 'Cash' }] },
    { name: 'start_date', label: 'Start date', type: 'date', required: true }, { name: 'leave_days_per_year', label: 'Annual leave days', type: 'number' },
    { name: 'ssnit_member', label: 'Contributes to SSNIT', type: 'checkbox' }, { name: 'paye_applies', label: 'PAYE applies', type: 'checkbox' },
    { name: 'ssnit_no', label: 'SSNIT number' }, { name: 'tin', label: 'TIN / Ghana Card' },
    ...((cc.data || []).length ? [{ name: 'cost_centre_id', label: 'Cost centre (where wages are charged)', type: 'select', options: (cc.data || []).map((c: any) => ({ value: c.id, label: `${c.code} ${c.name}` })) } as Field] : []),
    { name: 'bank_details', label: 'Bank details', full: true }, { name: 'emergency_contact', label: 'Emergency contact', full: true }, { name: 'notes', label: 'Notes', type: 'textarea' }];
  return <><div className="bar"><Tabs tabs={[['ACTIVE', 'Current staff'], ['LEFT', 'Former staff'], ['ALL', 'All']]} cur={st} set={setSt} /><span style={{ flex: 1 }} />
    {can('hr.write') && <button className="btn primary" onClick={() => setM({ k: 'edit', x: {} })}><Icon name="plus" size={18} />Add employee</button>}</div>
    <Load r={r}>{rows => <Table name="employees" rows={rows} cols={[{ key: 'emp_no', label: 'No.' }, { key: 'name', label: 'Name' }, { key: 'job_title', label: 'Job' }, { key: 'farm_name', label: 'Farm' },
      { key: 'employment_type', label: 'Type', render: (x: any) => label(x.employment_type) }, { key: 'phone', label: 'Phone' },
      ...(rows.some((x: any) => x.base_rate != null) ? [{ key: 'base_rate', label: 'Pay', right: true, render: (x: any) => x.base_rate == null ? '' : `${money(x.base_rate)}${x.pay_basis === 'DAILY' ? '/day' : '/month'}` }] : []),
      { key: 'leave_left', label: 'Leave left', right: true, render: (x: any) => `${num(x.leave_left)} d` }, { key: 'status', label: 'Status', render: (x: any) => <St v={x.status} /> },
      { key: 'a', label: '', render: (x: any) => <span className="row">{can('hr.write') && x.status === 'ACTIVE' && <button className="btn sm" onClick={() => setM({ k: 'edit', x })}>Edit</button>}
        {can('payroll.read') && <button className="btn sm" onClick={() => setM({ k: 'items', x })}>Pay items</button>}
        {can('hr.write') && x.status === 'ACTIVE' && <button className="btn sm" onClick={() => setM({ k: 'exit', x })}>Leaves</button>}</span> }]} />}</Load>
    {m?.k === 'edit' && <FormModal title={m.x.id ? `Edit ${m.x.name}` : 'Add employee'} fields={fields} onClose={() => setM(null)}
      initial={m.x.id ? m.x : { farm_id: farms.length === 1 ? farms[0].id : '', employment_type: 'PERMANENT', pay_basis: 'MONTHLY', pay_method: 'MOBILE_MONEY', ssnit_member: true, paye_applies: true, leave_days_per_year: 15, start_date: today() }}
      onSubmit={async v => { const b = { ...v, leave_days_per_year: v.leave_days_per_year ?? 15, base_rate: v.base_rate ?? 0 }; if (m.x.id) await put('/hr/employees/' + m.x.id, b); else await post('/hr/employees', b); toast('Employee saved'); r.reload(); }} />}
    {m?.k === 'exit' && <FormModal title={`${m.x.name} is leaving`} submitLabel="Record leaving" onClose={() => setM(null)} initial={{ end_date: today() }} fields={[{ name: 'end_date', label: 'Last working day', type: 'date', required: true }, { name: 'reason', label: 'Reason', required: true, full: true }]}
      onSubmit={async v => { await post(`/hr/employees/${m.x.id}/leave-company`, v); toast('Recorded'); r.reload(); }} />}
    {m?.k === 'items' && <PayItems e={m.x} onClose={() => setM(null)} />}
  </>;
}
function PayItems({ e, onClose }: { e: any; onClose: () => void }) {
  const { can } = useAuth(); const toast = useToast(); const r = useLoad(() => get(`/hr/employees/${e.id}/pay-items`), [e.id]); const [add, setAdd] = useState(false);
  return <Modal title={`Regular allowances and deductions — ${e.name}`} onClose={onClose}>
    <Load r={r}>{rows => <Table name="pay-items" search={false} rows={rows.filter((x: any) => x.active)} empty="No regular allowances or deductions." cols={[{ key: 'kind', label: 'Type', render: (x: any) => label(x.kind) }, { key: 'name', label: 'Name' },
      { key: 'amount', label: 'Monthly amount', right: true, render: (x: any) => money(x.amount) }, { key: 'taxable', label: 'Taxed', render: (x: any) => (x.kind === 'ALLOWANCE' ? (x.taxable ? 'Yes' : 'No') : '') },
      ...(can('payroll.prepare') ? [{ key: 'r', label: '', render: (x: any) => <button className="btn sm" onClick={async () => { await post(`/hr/pay-items/${x.id}/deactivate`, {}); r.reload(); }}>Stop</button> }] : [])]} />}</Load>
    {can('payroll.prepare') && <div className="row mt"><button className="btn sm primary" onClick={() => setAdd(true)}><Icon name="plus" size={16} />Add</button></div>}
    {add && <FormModal title="Add allowance or deduction" onClose={() => setAdd(false)} initial={{ kind: 'ALLOWANCE', taxable: true }} fields={[{ name: 'kind', label: 'Type', type: 'select', required: true, options: [{ value: 'ALLOWANCE', label: 'Allowance (added to pay)' }, { value: 'DEDUCTION', label: 'Deduction (e.g. advance, loan, welfare)' }] },
      { name: 'name', label: 'Name', required: true }, { name: 'amount', label: 'Monthly amount (GH₵)', type: 'number', required: true }, { name: 'taxable', label: 'Allowance is taxable', type: 'checkbox' }]}
      onSubmit={async v => { await post(`/hr/employees/${e.id}/pay-items`, v); toast('Added'); r.reload(); }} />}
  </Modal>;
}

const ATT = ['PRESENT', 'HALF_DAY', 'ABSENT', 'LEAVE', 'SICK', 'OFF'];
export function Attendance() {
  const { can } = useAuth(); const toast = useToast(); const fp = useFarmPick(); const [d, setD] = useState(today()); const [tab, setTab] = useState('day'); const [p, setP] = useState(today().slice(0, 7));
  const r = useLoad(() => (fp.f ? get(`/hr/attendance?farm_id=${fp.f}&date=${d}`) : Promise.resolve(null)), [fp.f, d]);
  const sm = useLoad(() => (fp.f && tab === 'month' ? get(`/hr/attendance/summary?farm_id=${fp.f}&period=${p}`) : Promise.resolve([])), [fp.f, p, tab]);
  const [edit, setEdit] = useState<Record<number, any>>({}); const [busy, setBusy] = useState(false);
  const rows = (r.data?.rows || []) as any[]; const val = (x: any) => edit[x.employee_id] ?? { status: x.status || '', overtime_hours: x.overtime_hours || 0, note: x.note || '' };
  const set = (x: any, k: string, v: any) => setEdit(e => ({ ...e, [x.employee_id]: { ...val(x), [k]: v } }));
  const save = async () => { setBusy(true); try { const entries = rows.map(x => ({ employee_id: x.employee_id, ...val(x) })).filter(x => x.status).map(x => ({ ...x, overtime_hours: Number(x.overtime_hours) || 0, note: x.note || null }));
    if (!entries.length) throw new Error('Mark at least one person.'); await post('/hr/attendance', { farm_id: fp.f, work_date: d, entries }); toast(`Attendance saved for ${entries.length} people`); setEdit({}); r.reload(); } catch (e) { toast(errMsg(e), 'err'); } finally { setBusy(false); } };
  return <><div className="bar"><Tabs tabs={[['day', 'Daily register'], ['month', 'Month summary']]} cur={tab} set={setTab} /><span style={{ flex: 1 }} /><FarmSelect {...fp} />
    {tab === 'day' ? <input type="date" value={d} max={today()} onChange={e => { setD(e.target.value); setEdit({}); }} aria-label="Date" /> : <input type="month" value={p} onChange={e => setP(e.target.value)} aria-label="Month" />}</div>
    {tab === 'day' && <Load r={r}>{data => !data ? null : <>
      {data.locked && <div className="note">Payroll for this month is approved, so this register is locked.</div>}
      {rows.length ? <div className="tw"><table className="lines att"><thead><tr><th>Employee</th><th>Status</th><th style={{ width: 120 }}>Overtime (h)</th><th>Note</th></tr></thead><tbody>
        {rows.map(x => <tr key={x.employee_id}><td><b>{x.name}</b><small className="muted"> {x.emp_no} · {x.job_title || ''}</small></td>
          <td><div className="seg">{ATT.map(s => <button type="button" key={s} disabled={data.locked || !can('hr.write')} className={val(x).status === s ? 'on ' + kindOf(s) : ''} onClick={() => set(x, 'status', s)}>{label(s)}</button>)}</div></td>
          <td><input type="number" min="0" step="0.5" value={val(x).overtime_hours} disabled={data.locked || !can('hr.write')} onChange={e => set(x, 'overtime_hours', e.target.value)} /></td>
          <td><input value={val(x).note} disabled={data.locked || !can('hr.write')} onChange={e => set(x, 'note', e.target.value)} /></td></tr>)}</tbody></table></div>
        : <div className="panel empty"><span className="fi"><Icon name="people" /></span><div><b>No staff on this farm yet</b><p className="muted">Add employees first.</p></div></div>}
      {rows.length > 0 && can('hr.write') && !data.locked && <div className="row mt"><button className="btn primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save register'}</button>
        <button className="btn" onClick={() => setEdit(Object.fromEntries(rows.map(x => [x.employee_id, { ...val(x), status: val(x).status || 'PRESENT' }])))}>Mark everyone else present</button></div>}</>}</Load>}
    {tab === 'month' && <Load r={sm}>{rows2 => <Table name={'attendance-' + p} rows={rows2} cols={[{ key: 'emp_no', label: 'No.' }, { key: 'name', label: 'Employee' }, { key: 'present', label: 'Present', right: true }, { key: 'half', label: 'Half days', right: true },
      { key: 'absent', label: 'Absent', right: true, render: (x: any) => <span className={x.absent ? 'err-text' : ''}>{x.absent}</span> }, { key: 'leave', label: 'Leave / sick', right: true }, { key: 'overtime', label: 'Overtime (h)', right: true, render: (x: any) => num(x.overtime) }]} />}</Load>}
  </>;
}

export function Leave() {
  const { can, me } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/hr/leave'), []); const emps = useLoad(() => get('/hr/employees'), []); const [m, setM] = useState<any>(null);
  return <><div className="bar"><span style={{ flex: 1 }} />{can('hr.write') && <button className="btn primary" onClick={() => setM({ k: 'new' })}><Icon name="plus" size={18} />Request leave</button>}</div>
    <Load r={r}>{rows => <Table name="leave" rows={rows} cols={[{ key: 'employee_name', label: 'Employee' }, { key: 'leave_type', label: 'Type', render: (x: any) => label(x.leave_type) }, { key: 'from_date', label: 'From' }, { key: 'to_date', label: 'To' },
      { key: 'days', label: 'Days', right: true }, { key: 'reason', label: 'Reason' }, { key: 'status', label: 'Status', render: (x: any) => <St v={x.status} /> }, { key: 'decided_by_name', label: 'Decided by' },
      { key: 'a', label: '', render: (x: any) => x.status === 'PENDING' && can('hr.approve') && x.requested_by !== me?.user.id ? <span className="row"><button className="btn sm primary" onClick={() => setM({ k: 'decide', x, approve: true })}>Approve</button><button className="btn sm" onClick={() => setM({ k: 'decide', x, approve: false })}>Reject</button></span> : null }]} />}</Load>
    {m?.k === 'new' && <FormModal title="Request leave" onClose={() => setM(null)} initial={{ leave_type: 'ANNUAL', from_date: today(), to_date: today() }} fields={[
      { name: 'employee_id', label: 'Employee', type: 'select', required: true, options: (emps.data || []).map((e: any) => ({ value: e.id, label: `${e.name} (${num(e.leave_left)} annual days left)` })) },
      { name: 'leave_type', label: 'Type', type: 'select', required: true, options: ['ANNUAL', 'SICK', 'MATERNITY', 'PATERNITY', 'COMPASSIONATE', 'UNPAID', 'OTHER'].map(v => ({ value: v, label: label(v) })) },
      { name: 'from_date', label: 'From', type: 'date', required: true }, { name: 'to_date', label: 'To', type: 'date', required: true }, { name: 'days', label: 'Working days (blank = count every day)', type: 'number', nullable: true }, { name: 'reason', label: 'Reason', full: true }]}
      onSubmit={async v => { const o = await post('/hr/leave', v); toast(`Leave requested (${o.days} days) — waiting for approval`); r.reload(); emps.reload(); }} />}
    {m?.k === 'decide' && <FormModal title={`${m.approve ? 'Approve' : 'Reject'} leave for ${m.x.employee_name}`} submitLabel={m.approve ? 'Approve' : 'Reject'} onClose={() => setM(null)} fields={[{ name: 'note', label: m.approve ? 'Note (optional)' : 'Reason', required: !m.approve, full: true }]}
      onSubmit={async v => { await post(`/hr/leave/${m.x.id}/decide`, { approve: m.approve, note: v.note }); toast(m.approve ? 'Leave approved and marked on the register' : 'Leave rejected'); r.reload(); }} />}
  </>;
}

export function PayrollRuns() {
  const { can, me } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/payroll/runs'), []); const set = useLoad(() => get('/payroll/settings'), []); const [m, setM] = useState<any>(null); const farms = me?.farms || [];
  return <>{set.data && !set.data.ready && <div className="note"><b>Payroll is not set up yet.</b> Enter the current PAYE bands and SSNIT rates from GRA and SSNIT under Payroll settings. They are not pre-filled, so they are never out of date without you knowing.</div>}
    <div className="bar"><span style={{ flex: 1 }} />{can('payroll.prepare') && <button className="btn primary" onClick={() => setM({ k: 'new' })}><Icon name="plus" size={18} />Prepare payroll</button>}</div>
    <Load r={r}>{rows => <Table name="payroll-runs" rows={rows} cols={[{ key: 'run_no', label: 'Run', render: (x: any) => <button className="link" onClick={() => setM({ k: 'view', id: x.id })}>{x.run_no}</button>, csv: (x: any) => x.run_no },
      { key: 'period', label: 'Month' }, { key: 'farm_name', label: 'Farm' }, { key: 'staff', label: 'Staff', right: true }, { key: 'gross', label: 'Gross', right: true, render: (x: any) => money(x.gross) },
      { key: 'paye', label: 'PAYE', right: true, render: (x: any) => money(x.paye) }, { key: 'ssnit_employee', label: 'SSNIT (staff)', right: true, render: (x: any) => money(x.ssnit_employee) }, { key: 'net', label: 'Net pay', right: true, render: (x: any) => <b>{money(x.net)}</b> },
      { key: 'status', label: 'Status', render: (x: any) => <St v={x.status} /> }, { key: 'v', label: '', render: (x: any) => <button className="btn sm" onClick={() => setM({ k: 'view', id: x.id })}>Open</button> }]} />}</Load>
    {m?.k === 'new' && <FormModal title="Prepare payroll" submitLabel="Calculate" onClose={() => setM(null)} initial={{ farm_id: farms.length === 1 ? farms[0].id : '', period: lastMonth(), pay_date: today() }}
      fields={[{ name: 'farm_id', label: 'Farm', type: 'select', required: true, options: farms.map(f => ({ value: f.id, label: f.name })) }, { name: 'period', label: 'Month (YYYY-MM)', required: true, hint: 'Pay is worked out from that month\'s attendance register' }, { name: 'pay_date', label: 'Pay date', type: 'date', required: true }]}
      onSubmit={async v => { const o = await post('/payroll/runs', v); toast(`${o.run_no}: ${o.staff} staff, net ${money(o.net)} — send to a manager to approve`); r.reload(); setTimeout(() => setM({ k: 'view', id: o.id }), 0); throw Object.assign(new Error(''), { keepOpen: true }); }} />}
    {m?.k === 'view' && <RunView id={m.id} onClose={() => { setM(null); r.reload(); }} />}
  </>;
}
function RunView({ id, onClose }: { id: number; onClose: () => void }) {
  const { can, me } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/payroll/runs/' + id), [id]); const [m, setM] = useState(''); const [slip, setSlip] = useState<any>(null);
  const act = async (path: string, body: any = {}, msg = 'Done') => { try { await post(`/payroll/runs/${id}/${path}`, body); toast(msg); r.reload(); } catch (e) { toast(errMsg(e), 'err'); } };
  return <Modal title="Payroll" onClose={onClose}><Load r={r}>{x => <>
    <div className="detail-h"><span className="fi"><Icon name="wallet" /></span><div><h3>{x.run_no} · {x.farm_name} · {x.period}</h3><small className="muted">Prepared by {x.created_by_name}{x.approved_by_name ? ` · approved by ${x.approved_by_name}` : ''} · pay date {x.pay_date}</small></div><St v={x.status} /></div>
    <div className="stats wide"><div className="stat"><small>Gross</small><b>{money(x.gross)}</b></div><div className="stat"><small>PAYE</small><b>{money(x.paye)}</b></div><div className="stat"><small>SSNIT staff + employer</small><b>{money(x.ssnit_employee + x.ssnit_employer)}</b></div>
      <div className="stat"><small>Other deductions</small><b>{money(x.other_deductions)}</b></div><div className="stat"><small>Net pay</small><b>{money(x.net)}</b></div></div>
    <div className="mt"><Table name={'payroll-' + x.run_no} rows={x.payslips} cols={[{ key: 'name', label: 'Employee' }, { key: 'days_worked', label: 'Days', right: true, render: (p: any) => num(p.days_worked) }, { key: 'basic', label: 'Basic', right: true, render: (p: any) => money(p.basic) },
      { key: 'overtime', label: 'Overtime', right: true, render: (p: any) => money(p.overtime) }, { key: 'allowances', label: 'Allowances', right: true, render: (p: any) => money(p.allowances) }, { key: 'gross', label: 'Gross', right: true, render: (p: any) => money(p.gross) },
      { key: 'ssnit_employee', label: 'SSNIT', right: true, render: (p: any) => money(p.ssnit_employee) }, { key: 'paye', label: 'PAYE', right: true, render: (p: any) => money(p.paye) }, { key: 'other_deductions', label: 'Other', right: true, render: (p: any) => money(p.other_deductions) },
      { key: 'net', label: 'Net', right: true, render: (p: any) => <b>{money(p.net)}</b> }, { key: 'pay_method', label: 'Pay by', render: (p: any) => `${label(p.pay_method)}${p.momo_number ? ' ' + p.momo_number : ''}` },
      { key: 's', label: '', render: (p: any) => <button className="btn sm" onClick={() => setSlip(p)}>Payslip</button> }]} /></div>
    <div className="row mt noprint">
      {x.status === 'DRAFT' && can('payroll.prepare') && <><button className="btn sm" onClick={() => act('recalculate', {}, 'Recalculated from the latest register')}>Recalculate</button><button className="btn sm danger" onClick={() => act('cancel', {}, 'Draft cancelled')}>Cancel draft</button></>}
      {x.status === 'DRAFT' && can('payroll.approve') && x.created_by !== me?.user.id && <button className="btn sm primary" onClick={() => act('approve', {}, 'Approved — wages posted to the accounts')}>Approve and post</button>}
      {x.status === 'DRAFT' && can('payroll.approve') && x.created_by === me?.user.id && <span className="muted">Someone else must approve a payroll you prepared.</span>}
      {x.status === 'APPROVED' && can('payroll.pay') && <button className="btn sm primary" onClick={() => setM('pay')}>Record staff paid</button>}
      <button className="btn sm" onClick={() => window.print()}>Print</button></div>
    {m === 'pay' && <FormModal title={`Pay net wages ${money(x.net)}`} submitLabel="Record payment" onClose={() => setM('')} initial={{ pay_date: x.pay_date, account_code: '1020' }}
      fields={[{ name: 'pay_date', label: 'Date paid', type: 'date', required: true }, { name: 'account_code', label: 'Paid from', type: 'select', required: true, options: [{ value: '1020', label: 'Mobile money wallet' }, { value: '1010', label: 'Bank' }, { value: '1000', label: 'Cash' }] },
        { name: 'reference', label: 'Reference (bulk payment ID, cheque no.)' }]} onSubmit={async v => { await post(`/payroll/runs/${id}/pay`, v); toast('Staff marked as paid'); r.reload(); }} />}
    {slip && <Modal title="Payslip" onClose={() => setSlip(null)}><div className="invoice">
      <div className="inv-h"><div><b>KAYRON FARMS</b><small>{x.farm_name}</small></div><div className="right"><h3>PAYSLIP {x.period}</h3><small>Pay date {x.pay_date}</small></div></div>
      <p><b>{slip.name}</b> · {slip.emp_no} · {slip.job_title || ''}{slip.ssnit_no ? ` · SSNIT ${slip.ssnit_no}` : ''}</p>
      <Table name={'payslip-' + slip.emp_no} search={false} rows={[
        { d: `Basic pay (${num(slip.days_worked)} days)`, e: slip.basic }, ...(slip.overtime ? [{ d: `Overtime (${num(slip.overtime_hours)} h)`, e: slip.overtime }] : []),
        ...slip.lines.filter((l: any) => l.kind === 'ALLOWANCE').map((l: any) => ({ d: l.name + (l.taxable ? '' : ' (not taxed)'), e: l.amount })),
        { d: 'SSNIT (employee)', ded: slip.ssnit_employee }, { d: 'PAYE income tax', ded: slip.paye }, ...slip.lines.filter((l: any) => l.kind === 'DEDUCTION').map((l: any) => ({ d: l.name, ded: l.amount }))]}
        cols={[{ key: 'd', label: 'Item' }, { key: 'e', label: 'Earnings', right: true, render: (l: any) => (l.e != null ? money(l.e) : '') }, { key: 'ded', label: 'Deductions', right: true, render: (l: any) => (l.ded != null ? money(l.ded) : '') }]} />
      <div className="stats wide"><div className="stat"><small>Gross</small><b>{money(slip.gross)}</b></div><div className="stat"><small>Taxable</small><b>{money(slip.taxable)}</b></div><div className="stat"><small>Net pay</small><b>{money(slip.net)}</b></div>
        <div className="stat"><small>Employer SSNIT</small><b>{money(slip.ssnit_employer)}</b></div></div></div>
      <div className="row mt noprint"><button className="btn sm" onClick={() => window.print()}>Print payslip</button></div></Modal>}
  </>}</Load></Modal>;
}

export function PayrollSettings() {
  const { can } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/payroll/settings'), []); const stat = useLoad(() => get('/payroll/statutory'), []);
  const [bands, setBands] = useState<{ band_width: string; rate: string }[] | null>(null); const [v, setV] = useState<any>(null); const [busy, setBusy] = useState(false); const [rm, setRm] = useState<any>(null);
  const cur = useMemo(() => r.data, [r.data]);
  if (cur && !v) { setV({ ssnit_employee_rate: cur.ssnit_employee_rate ?? '', ssnit_employer_rate: cur.ssnit_employer_rate ?? '', overtime_multiplier: cur.overtime_multiplier, standard_hours_per_day: cur.standard_hours_per_day, working_days_per_month: cur.working_days_per_month, source_note: cur.source_note || '' });
    setBands(cur.bands.length ? cur.bands.map((b: any) => ({ band_width: b.band_width == null ? '' : String(b.band_width), rate: String(b.rate) })) : [{ band_width: '', rate: '' }]); }
  const save = async (e: React.FormEvent) => { e.preventDefault(); setBusy(true);
    try { await put('/payroll/settings', { ...Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'source_note' ? x : Number(x)])), bands: bands!.map(b => ({ band_width: b.band_width === '' ? null : Number(b.band_width), rate: Number(b.rate) })) });
      toast('Payroll settings saved'); r.reload(); setV(null); } catch (er) { toast(errMsg(er), 'err'); } finally { setBusy(false); } };
  const ro = !can('payroll.settings');
  return <>
    <Load r={stat}>{s => <><div className="cards">{s.owing.map((o: any) => <Card key={o.farm_id} icon="ledger" l={`${o.farm_name} — owed to GRA / SSNIT`} v={money(o.paye + o.ssnit)} n={`PAYE ${money(o.paye)} · SSNIT ${money(o.ssnit)}${o.net_wages ? ` · wages unpaid ${money(o.net_wages)}` : ''}`} kind={o.paye + o.ssnit > 0 ? 'warn' : 'good'} />)}</div>
      {can('payroll.pay') && <div className="row"><button className="btn sm" onClick={() => setRm({})}>Record PAYE or SSNIT payment</button></div>}
      {s.remittances.length > 0 && <div className="mt"><Table name="remittances" rows={s.remittances} search={false} cols={[{ key: 'remit_no', label: 'No.' }, { key: 'remit_date', label: 'Date' }, { key: 'kind', label: 'For' }, { key: 'farm_name', label: 'Farm' }, { key: 'reference', label: 'Reference' }, { key: 'amount', label: 'Amount', right: true, render: (x: any) => money(x.amount) }]} /></div>}</>}</Load>
    {rm && <FormModal title="Pay PAYE or SSNIT" onClose={() => setRm(null)} initial={{ kind: 'PAYE', remit_date: today(), account_code: '1010' }} fields={[{ name: 'kind', label: 'Paying', type: 'select', required: true, options: [{ value: 'PAYE', label: 'PAYE to GRA' }, { value: 'SSNIT', label: 'SSNIT / pension' }, { value: 'OTHER', label: 'Other deductions (welfare, loans…)' }] },
      { name: 'farm_id', label: 'Farm', type: 'select', required: true, options: (stat.data?.owing || []).map((o: any) => ({ value: o.farm_id, label: o.farm_name })) }, { name: 'amount', label: 'Amount (GH₵)', type: 'number', required: true },
      { name: 'remit_date', label: 'Date', type: 'date', required: true }, { name: 'account_code', label: 'Paid from', type: 'select', required: true, options: [{ value: '1010', label: 'Bank' }, { value: '1020', label: 'Mobile money' }, { value: '1000', label: 'Cash' }] }, { name: 'reference', label: 'Receipt / reference' }]}
      onSubmit={async x => { const o = await post('/payroll/remit', x); toast(`${o.remit_no} recorded`); stat.reload(); }} />}
    {v && bands && <form className="panel mt" onSubmit={save}><h3><Icon name="sliders" size={18} />Statutory rates</h3>
      <p className="muted">Enter the rates in force now, from GRA (PAYE) and SSNIT. Nothing here is pre-filled. Each change is kept in the audit trail.</p>
      <div className="form">
        <label className="f">SSNIT — employee % of basic *<input type="number" step="any" required disabled={ro} value={v.ssnit_employee_rate} onChange={e => setV({ ...v, ssnit_employee_rate: e.target.value })} /></label>
        <label className="f">SSNIT / pension — employer % of basic *<input type="number" step="any" required disabled={ro} value={v.ssnit_employer_rate} onChange={e => setV({ ...v, ssnit_employer_rate: e.target.value })} /></label>
        <label className="f">Overtime pay multiplier<input type="number" step="any" disabled={ro} value={v.overtime_multiplier} onChange={e => setV({ ...v, overtime_multiplier: e.target.value })} /></label>
        <label className="f">Hours in a working day<input type="number" step="any" disabled={ro} value={v.standard_hours_per_day} onChange={e => setV({ ...v, standard_hours_per_day: e.target.value })} /></label>
        <label className="f">Working days in a month<input type="number" step="any" disabled={ro} value={v.working_days_per_month} onChange={e => setV({ ...v, working_days_per_month: e.target.value })} /><small>Used to deduct absent days from monthly salaries</small></label>
        <label className="f full">Where these rates come from *<input required disabled={ro} placeholder="e.g. GRA PAYE table effective 1 January 2026" value={v.source_note} onChange={e => setV({ ...v, source_note: e.target.value })} /></label></div>
      <h4 className="mt">Monthly PAYE bands</h4><p className="muted">List the bands in order. Leave the width of the last band blank to mean “everything above”.</p>
      <div className="tw"><table className="lines"><thead><tr><th>Band</th><th>Width of band (GH₵ per month)</th><th>Tax rate %</th><th /></tr></thead><tbody>
        {bands.map((b, i) => <tr key={i}><td>{i === 0 ? 'First' : i === bands.length - 1 && b.band_width === '' ? 'Above that' : 'Next'}</td>
          <td><input type="number" step="any" disabled={ro} value={b.band_width} placeholder={i === bands.length - 1 ? 'blank = and above' : ''} onChange={e => setBands(bands.map((x, j) => (j === i ? { ...x, band_width: e.target.value } : x)))} /></td>
          <td><input type="number" step="any" required disabled={ro} value={b.rate} onChange={e => setBands(bands.map((x, j) => (j === i ? { ...x, rate: e.target.value } : x)))} /></td>
          <td>{!ro && <button type="button" className="btn sm ghost" aria-label="Remove band" onClick={() => setBands(bands.length > 1 ? bands.filter((_, j) => j !== i) : bands)}><Icon name="close" size={16} /></button>}</td></tr>)}</tbody></table></div>
      {!ro && <div className="row mt"><button type="button" className="btn sm" onClick={() => setBands([...bands, { band_width: '', rate: '' }])}><Icon name="plus" size={16} />Add band</button><span style={{ flex: 1 }} />
        <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save rates'}</button></div>}
      {cur?.updated_at && <p className="muted mt">Last changed {cur.updated_at}.</p>}</form>}
  </>;
}
