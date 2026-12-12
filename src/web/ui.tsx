import { ReactNode, useEffect, useMemo, useState, createContext, useContext, useCallback } from 'react';
import { ApiError } from './api';
import { Icon } from './icons';

// ---------- toast ----------
const T = createContext<(m: string, kind?: 'ok' | 'err') => void>(() => undefined);
export const useToast = () => useContext(T);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [t, setT] = useState<{ m: string; kind: string } | null>(null);
  const show = useCallback((m: string, kind: 'ok' | 'err' = 'ok') => { setT({ m, kind }); setTimeout(() => setT(null), kind === 'err' ? 7000 : 3500); }, []);
  return <T.Provider value={show}>{children}{t && <div className={`toast glass ${t.kind}`} role="status" aria-live="polite">{t.m}</div>}</T.Provider>;
}
export const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : 'Something went wrong');

// ---------- modal ----------
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => { const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [onClose]);
  return <div className="modal" role="dialog" aria-modal="true" aria-label={title} onMouseDown={e => e.target === e.currentTarget && onClose()}>
    <div className="box glass"><div className="bar"><h2>{title}</h2><span className="sp" style={{ flex: 1 }} /><button className="btn sm ghost" onClick={onClose} aria-label="Close"><Icon name="close" size={18} /></button></div>{children}</div></div>;
}
// ---------- fields / forms ----------
export interface Field { name: string; label: string; type?: 'text' | 'number' | 'date' | 'select' | 'checkbox' | 'textarea' | 'password'; options?: { value: string | number; label: string }[]; required?: boolean; full?: boolean; step?: string; hint?: string; nullable?: boolean }
export function FormModal({ title, fields, initial = {}, onSubmit, onClose, submitLabel = 'Save', children }: { title: string; fields: Field[]; initial?: Record<string, any>; onSubmit: (v: Record<string, any>) => Promise<void>; onClose: () => void; submitLabel?: string; children?: ReactNode }) {
  const [v, setV] = useState<Record<string, any>>(() => Object.fromEntries(fields.map(f => [f.name, initial[f.name] ?? (f.type === 'checkbox' ? false : '')])));
  const [busy, setBusy] = useState(false); const toast = useToast();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true);
    try {
      const out: Record<string, any> = {};
      for (const f of fields) { const x = v[f.name]; out[f.name] = f.type === 'number' ? (x === '' ? (f.nullable ? null : undefined) : Number(x)) : f.type === 'select' && x !== '' && f.options?.every(o => typeof o.value === 'number') ? Number(x) : (x === '' && f.nullable !== false && f.type !== 'checkbox' ? (f.required ? '' : null) : x); }
      await onSubmit(out); onClose();
    } catch (er) { if (!(er as any)?.keepOpen) toast(errMsg(er), 'err'); } finally { setBusy(false); }
  };
  return <Modal title={title} onClose={onClose}><form onSubmit={submit}><div className="form">
    {fields.map(f => <label key={f.name} className={`f ${f.full || f.type === 'textarea' ? 'full' : ''} ${f.type === 'checkbox' ? 'ck' : ''}`}>
      {f.type === 'checkbox' ? <><input type="checkbox" checked={!!v[f.name]} onChange={e => setV({ ...v, [f.name]: e.target.checked })} />{f.label}</> : <>{f.label}{f.required ? ' *' : ''}
        {f.type === 'select' ? <select required={f.required} value={v[f.name]} onChange={e => setV({ ...v, [f.name]: e.target.value })}><option value="">{f.required ? 'Select…' : '—'}</option>{f.options?.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
          : f.type === 'textarea' ? <textarea rows={3} value={v[f.name]} onChange={e => setV({ ...v, [f.name]: e.target.value })} />
            : <input type={f.type || 'text'} step={f.type === 'number' ? (f.step || 'any') : undefined} required={f.required} value={v[f.name]} onChange={e => setV({ ...v, [f.name]: e.target.value })} autoComplete="off" />}
        {f.hint && <small>{f.hint}</small>}</>}
    </label>)}</div>{children}
    <div className="row mt"><button className="btn primary" disabled={busy}>{busy ? 'Saving…' : submitLabel}</button><button type="button" className="btn" onClick={onClose}>Cancel</button></div></form></Modal>;
}
// ---------- table ----------
export interface Col<T> { key: string; label: string; render?: (r: T) => ReactNode; right?: boolean; csv?: (r: T) => string | number }
export function Table<T extends Record<string, any>>({ cols, rows, empty = 'No records.', search = true, name = 'export' }: { cols: Col<T>[]; rows: T[]; empty?: string; search?: boolean; name?: string }) {
  const [q, setQ] = useState('');
  const shown = useMemo(() => { const s = q.trim().toLowerCase(); return s ? rows.filter(r => cols.some(c => String(c.csv ? c.csv(r) : r[c.key] ?? '').toLowerCase().includes(s))) : rows; }, [q, rows, cols]);
  return <div>
    <div className="bar noprint">{search && <input style={{ maxWidth: 300 }} placeholder="Search this list…" aria-label="Search table" value={q} onChange={e => setQ(e.target.value)} />}<span className="muted">{shown.length} record{shown.length === 1 ? '' : 's'}</span><span style={{ flex: 1 }} />
      <button className="btn sm" onClick={() => exportCsv(name, cols, shown)}>Export CSV</button><button className="btn sm" onClick={() => window.print()}>Print</button></div>
    <div className="tw"><table className="stack"><thead><tr>{cols.map(c => <th key={c.key} className={c.right ? 'r' : ''}>{c.label}</th>)}</tr></thead>
      <tbody>{shown.length ? shown.map((r, i) => <tr key={r.id ?? i}>{cols.map(c => <td key={c.key} data-l={c.label} className={c.right ? 'r' : ''}>{c.render ? c.render(r) : String(r[c.key] ?? '—')}</td>)}</tr>) : <tr><td colSpan={cols.length} className="muted">{empty}</td></tr>}</tbody></table></div></div>;
}
export function exportCsv<T extends Record<string, any>>(name: string, cols: Col<T>[], rows: T[]) {
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const body = [cols.map(c => esc(c.label)).join(','), ...rows.map(r => cols.map(c => esc(c.csv ? c.csv(r) : r[c.key])).join(','))].join('\r\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + body], { type: 'text/csv;charset=utf-8' })); a.download = `${name}-${new Date().toISOString().slice(0, 10)}.csv`; a.click(); URL.revokeObjectURL(a.href);
}
export const Badge = ({ v, kind }: { v: string; kind?: string }) => <span className={`badge ${kind || v}`}>{v.replace(/_/g, ' ')}</span>;
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]): { data: T | null; error: string; loading: boolean; reload: () => void } {
  const [data, setData] = useState<T | null>(null); const [error, setError] = useState(''); const [loading, setL] = useState(true); const [n, setN] = useState(0);
  useEffect(() => { let on = true; setL(true); fn().then(d => { if (on) { setData(d); setError(''); } }).catch(e => on && setError(errMsg(e))).finally(() => on && setL(false)); return () => { on = false; }; /* eslint-disable-next-line */ }, [...deps, n]);
  return { data, error, loading, reload: () => setN(x => x + 1) };
}
export function Load<T>({ r, children }: { r: ReturnType<typeof useLoad<T>>; children: (d: T) => ReactNode }) {
  if (r.error) return <div className="note err-text" role="alert">{r.error}</div>;
  if (!r.data) return <p className="muted">Loading…</p>;
  return <>{children(r.data)}</>;
}
export const Card = ({ l, v, n, kind, icon }: { l: string; v: ReactNode; n?: string; kind?: string; icon?: string }) => <div className={`card ${kind || ''}`}><div className="kpi">{icon && <span className="ki"><Icon name={icon} /></span>}<div><div className="l">{l}</div><div className="v">{v}</div>{n && <div className="n">{n}</div>}</div></div></div>;
export const Tabs = ({ tabs, cur, set }: { tabs: [string, string][]; cur: string; set: (k: string) => void }) => <div className="tabs" role="tablist">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={cur === k} className={cur === k ? 'on' : ''} onClick={() => set(k)}>{l}</button>)}</div>;
