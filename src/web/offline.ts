/* Offline outbox for the field app. Captures are kept on the phone and sent when there is signal.
   Each capture carries an Idempotency-Key, so a resend after a dropped connection never creates a duplicate. */
import { ApiError } from './api';

export interface OutItem { id: string; method: 'POST' | 'PUT'; path: string; body: unknown; label: string; created_at: string; tries: number; error?: string; failed?: boolean }
const KEY = 'kf-outbox', CACHE = 'kf-field-cache';
const listeners = new Set<() => void>();
const read = (): OutItem[] => { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; } };
const write = (x: OutItem[]) => { try { localStorage.setItem(KEY, JSON.stringify(x)); } catch { /* storage full or blocked */ } listeners.forEach(f => f()); };
export const outbox = () => read();
export const onOutbox = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
const uid = () => (crypto as any).randomUUID ? (crypto as any).randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

async function send(it: OutItem) {
  const res = await fetch('/api' + it.path, { method: it.method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Kayron-CSRF': '1', 'Idempotency-Key': it.id }, body: JSON.stringify(it.body) });
  let data: any = null; try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw new ApiError(res.status, data?.error || `Request failed (${res.status})`, data?.code, data);
  return data;
}
/** Try now; if there is no connection, keep it for later. Returns 'sent' or 'queued'. Validation errors are thrown so the form can show them. */
export async function capture(method: 'POST' | 'PUT', path: string, body: unknown, label: string): Promise<'sent' | 'queued'> {
  const it: OutItem = { id: uid(), method, path, body, label, created_at: new Date().toISOString(), tries: 0 };
  if (navigator.onLine) { try { await send(it); return 'sent'; } catch (e) { if (e instanceof ApiError && e.status !== 401 && e.status < 500) throw e; } }
  write([...read(), it]); return 'queued';
}
let flushing = false;
/** Sends everything waiting. Items the server refuses (e.g. a duplicate) are kept, marked failed, for the user to look at. */
export async function flush(): Promise<{ sent: number; failed: number; left: number }> {
  if (flushing || !navigator.onLine) return { sent: 0, failed: 0, left: read().length }; flushing = true; let sent = 0, failed = 0;
  try {
    for (const it of read().filter(x => !x.failed)) {
      try { await send(it); write(read().filter(x => x.id !== it.id)); sent++; }
      catch (e) {
        const cur = read(); const x = cur.find(y => y.id === it.id); if (!x) continue; x.tries++;
        if (e instanceof ApiError && e.status === 401) { x.error = 'Sign in again to send this.'; write(cur); break; }
        if (e instanceof ApiError && e.status < 500) { x.failed = true; x.error = e.message; failed++; } else { x.error = e instanceof Error ? e.message : 'No connection'; }
        write(cur); if (!(e instanceof ApiError)) break;
      }
    }
  } finally { flushing = false; }
  return { sent, failed, left: read().length };
}
export const discard = (id: string) => write(read().filter(x => x.id !== id));
export const retry = (id: string) => { const cur = read(); const x = cur.find(y => y.id === id); if (x) { x.failed = false; x.error = undefined; } write(cur); return flush(); };

/** Lists the field app needs (flocks, cycles…) saved on the phone, so forms work without signal. */
export const cacheGet = <T = any>(k: string): T | null => { try { return (JSON.parse(localStorage.getItem(CACHE) || '{}') as any)[k] ?? null; } catch { return null; } };
export const cacheSet = (k: string, v: unknown) => { try { const c = JSON.parse(localStorage.getItem(CACHE) || '{}'); c[k] = v; c._at = new Date().toISOString(); localStorage.setItem(CACHE, JSON.stringify(c)); } catch { /* ignore */ } };
export const cacheAge = () => { try { return (JSON.parse(localStorage.getItem(CACHE) || '{}') as any)._at ?? null; } catch { return null; } };

if (typeof window !== 'undefined') { window.addEventListener('online', () => { void flush(); }); setInterval(() => { if (read().some(x => !x.failed)) void flush(); }, 60000); }
