import { useMemo, useState } from 'react';
import { get, money, post, put, qs } from '../api';
import { useAuth } from '../auth';
import { Badge, Field, FormModal, Load, Modal, Table, Tabs, errMsg, useLoad, useToast } from '../ui';

export function Users() {
  const toast = useToast(); const r = useLoad(() => get('/users'), []); const roles = useLoad(() => get('/roles'), []); const farms = useLoad(() => get('/farms'), []);
  const [m, setM] = useState<any>(null); const [secret, setSecret] = useState<string | null>(null);
  const roleOpts = (roles.data || []).map((x: any) => ({ value: x.id, label: x.name })); const fOpts = (farms.data || []);
  const fields: Field[] = [{ name: 'name', label: 'Full name', required: true }, ...(m?.id ? [] : [{ name: 'username', label: 'Username', required: true } as Field, { name: 'password', label: 'Initial password (blank = generate)', type: 'password' } as Field]),
    { name: 'role_id', label: 'Role', type: 'select', required: true, options: roleOpts }, { name: 'all_farms', label: 'Access to all farms', type: 'checkbox' }, { name: 'farm_ids_s', label: 'Farm IDs when not all farms (comma separated)', full: true, hint: (fOpts as any[]).map(f => `${f.id}=${f.name}`).join(', ') },
    ...(m?.id ? [{ name: 'active', label: 'Active', type: 'checkbox' } as Field] : [])];
  const act = async (u: any, a: string) => { try { const o = await post(`/users/${u.id}/${a}`, {}); if (o.temporary_password) setSecret(`${u.username}: ${o.temporary_password}`); else toast('Done'); r.reload(); } catch (x) { toast(errMsg(x), 'err'); } };
  return <><div className="bar"><button className="btn primary" onClick={() => setM({})}>+ New user</button></div>
    <Load r={r}>{rows => <Table name="users" rows={rows} cols={[{ key: 'name', label: 'Name' }, { key: 'username', label: 'Username' }, { key: 'role', label: 'Role' }, { key: 'all_farms', label: 'Farms', render: (u: any) => u.all_farms ? 'All' : (u.farm_ids.join(', ') || 'None'), csv: (u: any) => u.all_farms ? 'All' : u.farm_ids.join(' ') },
      { key: 'mfa_enabled', label: 'MFA', render: (u: any) => u.mfa_enabled ? 'On' : 'Off' }, { key: 'last_login_at', label: 'Last login', render: (u: any) => u.last_login_at ? String(u.last_login_at).slice(0, 16).replace('T', ' ') : '—' },
      { key: 'active', label: 'Status', render: (u: any) => u.locked_until && u.locked_until > new Date().toISOString() ? <Badge v="LOCKED" kind="bad" /> : <Badge v={u.active ? 'Active' : 'Inactive'} kind={u.active ? 'ok' : 'bad'} /> },
      { key: 'a', label: '', render: (u: any) => <div className="row"><button className="btn sm" onClick={() => setM(u)}>Edit</button><button className="btn sm" onClick={() => act(u, 'reset-password')}>Reset password</button><button className="btn sm" onClick={() => act(u, 'unlock')}>Unlock</button></div> }]} />}</Load>
    {m && <FormModal title={m.id ? `Edit ${m.name}` : 'New user'} fields={fields} initial={m.id ? { ...m, all_farms: !!m.all_farms, active: !!m.active, farm_ids_s: m.farm_ids.join(',') } : { all_farms: false }} onClose={() => setM(null)}
      onSubmit={async v => { const ids = String(v.farm_ids_s || '').split(',').map(s => s.trim()).filter(Boolean).map(Number); const b: any = { name: v.name, role_id: Number(v.role_id), all_farms: !!v.all_farms, farm_ids: ids };
        if (m.id) { b.active = !!v.active; await put('/users/' + m.id, b); toast('User updated'); } else { b.username = v.username; if (v.password) b.password = v.password; const o = await post('/users', b); if (o.temporary_password) setSecret(`${v.username}: ${o.temporary_password}`); else toast('User created'); } r.reload(); }} />}
    {secret && <Modal title="Temporary password" onClose={() => setSecret(null)}><p>Copy this now — it is shown only once. The user must change it at first sign-in.</p><p><code style={{ fontSize: 18 }}>{secret}</code></p><button className="btn primary" onClick={() => setSecret(null)}>I have copied it</button></Modal>}</>;
}

export function Roles() {
  const { can } = useAuth(); const toast = useToast(); const r = useLoad(() => get('/roles'), []); const perms = useLoad(() => get('/permissions'), []); const [m, setM] = useState<any>(null); const [sel, setSel] = useState<Set<string>>(new Set()); const [nw, setNw] = useState(false);
  const edit = can('roles.manage');
  const open = (x: any) => { setM(x); setSel(new Set(x.permissions)); };
  const save = async () => { try { await put('/roles/' + m.id, { description: m.description || undefined, permissions: [...sel] }); toast('Role saved'); setM(null); r.reload(); } catch (x) { toast(errMsg(x), 'err'); } };
  return <><div className="bar">{edit && <button className="btn primary" onClick={() => setNw(true)}>+ New role</button>}</div>
    <Load r={r}>{rows => <Table name="roles" rows={rows} cols={[{ key: 'name', label: 'Role' }, { key: 'description', label: 'Description' }, { key: 'users', label: 'Users', right: true }, { key: 'permissions', label: 'Permissions', right: true, render: (x: any) => x.permissions.length, csv: (x: any) => x.permissions.join(' ') }, { key: 'a', label: '', render: (x: any) => <button className="btn sm" onClick={() => open(x)}>{edit ? 'Edit' : 'View'}</button> }]} />}</Load>
    {m && <Modal title={m.name} onClose={() => setM(null)}><div className="form">{Object.entries(perms.data || {}).map(([k, d]) => <label key={k} className="f ck"><input type="checkbox" disabled={!edit} checked={sel.has(k)} onChange={e => { const n = new Set(sel); e.target.checked ? n.add(k) : n.delete(k); setSel(n); }} /><span><b>{k}</b><br /><small>{String(d)}</small></span></label>)}</div>
      {edit && <div className="row mt"><button className="btn primary" onClick={save}>Save permissions</button></div>}</Modal>}
    {nw && <FormModal title="New role" fields={[{ name: 'name', label: 'Name', required: true }, { name: 'description', label: 'Description', full: true }]} onClose={() => setNw(false)} onSubmit={async v => { await post('/roles', { name: v.name, description: v.description || undefined, permissions: ['farms.read'] }); toast('Role created — now set its permissions'); r.reload(); }} />}</>;
}

export function Audit() {
  const [tab, setTab] = useState('audit'); const [ent, setEnt] = useState(''); const a = useLoad(() => get('/audit' + qs({ entity: ent, limit: 500 })), [ent]); const l = useLoad(() => get('/audit/logins'), []);
  const short = (s: string | null) => (s ? (s.length > 90 ? s.slice(0, 90) + '…' : s) : '');
  return <><Tabs tabs={[['audit', 'Change history'], ['logins', 'Sign-in attempts']]} cur={tab} set={setTab} />
    {tab === 'audit' ? <><div className="bar"><input style={{ maxWidth: 240 }} placeholder="Filter by entity, e.g. journals" value={ent} onChange={e => setEnt(e.target.value)} /></div>
      <Load r={a}>{rows => <Table name="audit" rows={rows} cols={[{ key: 'created_at', label: 'When', render: (x: any) => String(x.created_at).slice(0, 19).replace('T', ' ') }, { key: 'username', label: 'User' }, { key: 'action', label: 'Action' }, { key: 'entity', label: 'Entity' }, { key: 'entity_id', label: 'ID' }, { key: 'ip', label: 'IP' }, { key: 'after_json', label: 'Detail', render: (x: any) => <small className="muted">{short(x.after_json)}</small>, csv: (x: any) => x.after_json }]} />}</Load></>
      : <Load r={l}>{rows => <Table name="logins" rows={rows} cols={[{ key: 'created_at', label: 'When', render: (x: any) => String(x.created_at).slice(0, 19).replace('T', ' ') }, { key: 'username', label: 'Username' }, { key: 'success', label: 'Result', render: (x: any) => <Badge v={x.success ? 'OK' : 'FAILED'} kind={x.success ? 'ok' : 'bad'} />, csv: (x: any) => x.success ? 'OK' : 'FAILED' }, { key: 'reason', label: 'Reason' }, { key: 'ip', label: 'IP' }]} />}</Load>}</>;
}

export function Backups() {
  const toast = useToast(); const r = useLoad(() => get('/backups'), []); const [busy, setBusy] = useState(false);
  const make = async () => { setBusy(true); try { await post('/backups'); toast('Backup created and verified'); r.reload(); } catch (x) { toast(errMsg(x), 'err'); } finally { setBusy(false); } };
  const verify = async (f: string) => { try { const o = await post('/backups/verify', { file: f }); toast(o.ok ? 'Backup verified: checksum matches' : `Backup FAILED verification: ${o.reason}`, o.ok ? 'ok' : 'err'); } catch (x) { toast(errMsg(x), 'err'); } };
  return <><div className="note"><b>Restore is deliberately not available in the browser.</b> Stop the system, then run RESTORE.bat (or <code>npm run restore</code>). It verifies the file, takes a safety copy of the current database and then restores. Backups are stored on this computer; copy them to external or cloud storage yourself — no off-site upload is configured.</div>
    <div className="bar"><button className="btn primary" disabled={busy} onClick={make}>{busy ? 'Backing up…' : 'Create backup now'}</button></div>
    <Load r={r}>{rows => <Table name="backups" rows={rows} cols={[{ key: 'created_at', label: 'Created', render: (x: any) => String(x.created_at).slice(0, 19).replace('T', ' ') }, { key: 'file', label: 'File' }, { key: 'bytes', label: 'Size (KB)', right: true, render: (x: any) => (x.bytes / 1024).toFixed(0) }, { key: 'sha256', label: 'SHA-256', render: (x: any) => <small>{x.sha256.slice(0, 16)}…</small>, csv: (x: any) => x.sha256 }, { key: 'a', label: '', render: (x: any) => <button className="btn sm" onClick={() => verify(x.file)}>Verify</button> }]} />}</Load></>;
}

export function Integrations() {
  const toast = useToast(); const r = useLoad(() => get('/integrations'), []); const [m, setM] = useState<any>(null);
  return <><div className="note">No external integration is connected out of the box. “Configured” and “Tested” are records an administrator sets by hand; they do not make a connection. Tested requires a note saying how and when it was tested.</div>
    <Load r={r}>{rows => <Table name="integrations" rows={rows} cols={[{ key: 'label', label: 'Integration' }, { key: 'status', label: 'Status', render: (x: any) => <Badge v={x.status} kind={x.status === 'TESTED' ? 'ok' : x.status === 'CONFIGURED' ? 'warn' : 'bad'} /> }, { key: 'notes', label: 'Notes' }, { key: 'updated_at', label: 'Updated', render: (x: any) => x.updated_at ? String(x.updated_at).slice(0, 10) : '—' }, { key: 'a', label: '', render: (x: any) => <button className="btn sm" onClick={() => setM(x)}>Update</button> }]} />}</Load>
    {m && <FormModal title={m.label} fields={[{ name: 'status', label: 'Status', type: 'select', required: true, options: ['UNCONFIGURED', 'CONFIGURED', 'TESTED'].map(x => ({ value: x, label: x })) }, { name: 'notes', label: 'Notes (how it was tested)', type: 'textarea' }]} initial={m} onClose={() => setM(null)} onSubmit={async v => { await put('/integrations/' + m.key, { status: v.status, notes: v.notes || null }); toast('Saved'); r.reload(); }} />}</>;
}

export function Company() {
  const toast = useToast(); const r = useLoad(() => get('/settings/company'), []);
  return <Load r={r}>{c => <FormInline c={c} toast={toast} />}</Load>;
}
function FormInline({ c, toast }: { c: any; toast: (m: string, k?: 'ok' | 'err') => void }) {
  const [v, setV] = useState<any>({ ...c }); const set = (k: string, x: any) => setV({ ...v, [k]: x });
  const submit = async (e: React.FormEvent) => { e.preventDefault(); try { await put('/settings/company', { name: v.name, tin: v.tin || null, address: v.address || null, phone: v.phone || null, email: v.email || null, adjustment_approval_threshold: Number(v.adjustment_approval_threshold), valuation_method: v.valuation_method }); toast('Settings saved'); } catch (x) { toast(errMsg(x), 'err'); } };
  return <form className="panel glass" onSubmit={submit}><h3>Company and inventory policy</h3><div className="form">
    <label className="f">Company name<input required value={v.name || ''} onChange={e => set('name', e.target.value)} /></label><label className="f">TIN<input value={v.tin || ''} onChange={e => set('tin', e.target.value)} /></label>
    <label className="f">Phone<input value={v.phone || ''} onChange={e => set('phone', e.target.value)} /></label><label className="f">Email<input value={v.email || ''} onChange={e => set('email', e.target.value)} /></label><label className="f full">Address<input value={v.address || ''} onChange={e => set('address', e.target.value)} /></label>
    <label className="f">Adjustment approval threshold (GH₵)<input type="number" step="0.01" min="0" value={v.adjustment_approval_threshold} onChange={e => set('adjustment_approval_threshold', e.target.value)} /><small>Adjustments above {money(Number(v.adjustment_approval_threshold) || 0)} need a second person's approval.</small></label>
    <label className="f">Valuation method<select value={v.valuation_method} onChange={e => set('valuation_method', e.target.value)}><option>FIFO</option><option>WAC</option></select><small>Cannot be changed once any stock movement exists.</small></label></div>
    <div className="row mt"><button className="btn primary">Save</button></div></form>;
}

export function Account() {
  const { me, refresh } = useAuth(); const toast = useToast(); const [pw, setPw] = useState<any>({}); const [mfa, setMfa] = useState<any>(null); const [code, setCode] = useState(''); const [off, setOff] = useState('');
  const perms = useMemo(() => me?.permissions.slice().sort() || [], [me]);
  const run = async (fn: () => Promise<any>, ok: string) => { try { await fn(); toast(ok); await refresh(); } catch (x) { toast(errMsg(x), 'err'); } };
  return <div className="grid2"><div className="panel glass"><h3>{me?.user.name}</h3><p className="muted">{me?.user.username} · {me?.user.role}<br />Farm access: {me?.user.all_farms ? 'all farms' : me?.farms.map(f => f.name).join(', ') || 'none'}</p><details><summary>My permissions ({perms.length})</summary><p><small>{perms.join(', ')}</small></p></details></div>
    <form className="panel glass" onSubmit={e => { e.preventDefault(); if (pw.n1 !== pw.n2) return toast('The new passwords do not match.', 'err'); run(() => post('/auth/change-password', { current_password: pw.c, new_password: pw.n1 }), 'Password changed'); setPw({}); }}><h3>Change password</h3><div className="form" style={{ gridTemplateColumns: '1fr' }}>
      <label className="f">Current password<input type="password" required value={pw.c || ''} onChange={e => setPw({ ...pw, c: e.target.value })} autoComplete="current-password" /></label><label className="f">New password<input type="password" required value={pw.n1 || ''} onChange={e => setPw({ ...pw, n1: e.target.value })} autoComplete="new-password" /></label><label className="f">Repeat<input type="password" required value={pw.n2 || ''} onChange={e => setPw({ ...pw, n2: e.target.value })} autoComplete="new-password" /></label></div><div className="row mt"><button className="btn primary">Change password</button></div></form>
    <div className="panel glass"><h3>Two-factor authentication (authenticator app)</h3>
      {me?.user.mfa_enabled ? <><p>Status: <Badge v="ENABLED" kind="ok" /></p><label className="f">Password to disable<input type="password" value={off} onChange={e => setOff(e.target.value)} /></label><div className="row mt"><button className="btn danger" onClick={() => run(() => post('/auth/mfa/disable', { password: off }), 'MFA disabled')}>Disable MFA</button></div></>
        : mfa ? <><p>Add this key to an authenticator app (Microsoft Authenticator, Google Authenticator, etc.), then enter the 6-digit code.</p><p><code style={{ wordBreak: 'break-all' }}>{mfa.secret}</code></p><p><small className="muted">{mfa.otpauth}</small></p>
          <label className="f">6-digit code<input inputMode="numeric" value={code} onChange={e => setCode(e.target.value)} /></label><div className="row mt"><button className="btn primary" onClick={() => run(async () => { await post('/auth/mfa/enable', { code }); setMfa(null); }, 'MFA enabled')}>Enable</button></div></>
          : <><p>Status: <Badge v="OFF" kind="warn" /> Recommended for all finance, administrator and executive accounts.</p><button className="btn" onClick={async () => { try { setMfa(await post('/auth/mfa/setup')); } catch (x) { toast(errMsg(x), 'err'); } }}>Set up MFA</button></>}</div></div>;
}
