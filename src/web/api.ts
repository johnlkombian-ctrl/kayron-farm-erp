export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string, public body?: any) { super(message); }
}
type Listener = () => void;
const unauthListeners = new Set<Listener>();
export const onUnauthenticated = (fn: Listener) => { unauthListeners.add(fn); return () => unauthListeners.delete(fn); };

export async function api<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch('/api' + url, {
    method, credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Kayron-CSRF': '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data: any = null; try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) {
    if (res.status === 401 && data?.code === 'UNAUTHENTICATED') unauthListeners.forEach(f => f());
    throw new ApiError(res.status, data?.error || `Request failed (${res.status})`, data?.code, data);
  }
  return data as T;
}
export const get = <T = any>(u: string) => api<T>('GET', u);
export const post = <T = any>(u: string, b: unknown = {}) => api<T>('POST', u, b);
export const put = <T = any>(u: string, b: unknown) => api<T>('PUT', u, b);
export const del = <T = any>(u: string) => api<T>('DELETE', u);
export const qs = (o: Record<string, unknown>) => {
  const p = Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  return p.length ? '?' + p.join('&') : '';
};
export const money = (n: number | null | undefined) => 'GH₵ ' + Number(n || 0).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const num = (n: number | null | undefined, d = 3) => Number(n || 0).toLocaleString('en-GH', { maximumFractionDigits: d });
export const today = () => new Date().toISOString().slice(0, 10);
