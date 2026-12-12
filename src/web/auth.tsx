import { createContext, useCallback, useContext, useEffect, useMemo, useState, ReactNode } from 'react';
import { ApiError, get, onUnauthenticated, post } from './api';

export interface Me { user: { id: number; name: string; username: string; role: string; all_farms: boolean; must_change_password: boolean; mfa_enabled: boolean }; permissions: string[]; farms: { id: number; code: string; name: string }[] }
interface Ctx { me: Me | null; loading: boolean; can: (...p: string[]) => boolean; refresh: () => Promise<void>; logout: () => Promise<void>; farmId: number | null; setFarmId: (id: number | null) => void; mode: string; version: string }
const C = createContext<Ctx>(null as any);
export const useAuth = () => useContext(C);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null); const [loading, setLoading] = useState(true);
  const [farmId, setFarmId] = useState<number | null>(null); const [info, setInfo] = useState({ mode: 'demo', version: '3.0.0' });
  const refresh = useCallback(async () => {
    try { const m = await get<Me>('/auth/me'); setMe(m); try { localStorage.setItem('kf-me', JSON.stringify(m)); } catch { /* storage blocked */ } }
    catch (e) {
      if (e instanceof ApiError) { if (e.status === 401) { try { localStorage.removeItem('kf-me'); } catch { /* ignore */ } } setMe(prev => (e.status === 401 ? null : prev)); }
      else { // No connection: keep working with the last signed-in profile so the field app opens without signal. The server still checks everything on sync.
        try { const saved = localStorage.getItem('kf-me'); if (saved) setMe(prev => prev ?? JSON.parse(saved)); } catch { /* ignore */ } }
    }
    setLoading(false);
  }, []);
  useEffect(() => { get('/system/info').then(setInfo).catch(() => undefined); refresh(); const off = onUnauthenticated(() => setMe(null)); return () => { off(); }; }, [refresh]);
  const value = useMemo<Ctx>(() => ({
    me, loading, refresh, farmId, setFarmId, mode: info.mode, version: info.version,
    can: (...p: string[]) => !!me && p.some(x => me.permissions.includes(x)),
    logout: async () => { try { await post('/auth/logout'); } catch { /* ignore */ } try { localStorage.removeItem('kf-me'); localStorage.removeItem('kf-field-cache'); } catch { /* ignore */ } setMe(null); },
  }), [me, loading, refresh, farmId, info]);
  return <C.Provider value={value}>{children}</C.Provider>;
}
