import { useState } from 'react';
import { ApiError, post } from '../api';
import { useAuth } from '../auth';
import { Icon, Logo } from '../icons';

/** Branded left panel: rolling planted fields at sunrise (original artwork). */
export function AuthShell({ children }: { children: React.ReactNode }) {
  return <div className="auth"><div className="auth-art">
    <div className="brand"><Logo size={40} /><div><b>KAYRON FARMS</b><small>Farm enterprise resource planning</small></div></div>
    <div className="auth-copy"><h2>Every field, flock and cedi in one place.</h2><p>Plan the season, keep stock moving and see the money, across all your farms.</p>
      <ul><li><Icon name="box" />Stock that follows every bag and batch</li><li><Icon name="cedi" />Accounts that post themselves</li><li><Icon name="shield" />Roles, approvals and a full audit trail</li></ul></div>
    <svg className="fields" viewBox="0 0 800 360" preserveAspectRatio="none" aria-hidden="true">
      <circle cx="600" cy="120" r="70" fill="#e2a227" opacity=".9" />
      <path d="M0 170 C 200 120 420 120 800 175 L800 360 L0 360Z" fill="#245c3d" />
      <path d="M0 230 C 260 175 520 185 800 230 L800 360 L0 360Z" fill="#2d7049" />
      <path d="M0 290 C 280 240 540 250 800 290 L800 360 L0 360Z" fill="#3f9a5e" />
      <g stroke="#8fd0a3" strokeWidth="2" opacity=".35" fill="none">{[0, 1, 2, 3, 4, 5].map(i => <path key={i} d={`M${-40 + i * 40} 360 C ${200 + i * 30} ${300 - i * 6} ${480 + i * 20} ${300 - i * 6} ${840} ${330 - i * 10}`} />)}</g>
    </svg></div>
    <div className="auth-form">{children}</div></div>;
}

export function Login() {
  const { refresh, mode } = useAuth();
  const [u, setU] = useState(''); const [p, setP] = useState(''); const [otp, setOtp] = useState(''); const [needOtp, setNeedOtp] = useState(false);
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr('');
    try { await post('/auth/login', { username: u, password: p, otp: needOtp ? otp : undefined }); await refresh(); }
    catch (x) { if (x instanceof ApiError && x.code === 'MFA_REQUIRED') { setNeedOtp(true); setErr(x.message); } else setErr(x instanceof Error ? x.message : 'Sign-in failed'); }
    finally { setBusy(false); }
  };
  return <AuthShell><form className="glass" onSubmit={submit}>
    <h1>Welcome back</h1><p className="muted">Sign in with the account your administrator gave you.</p>
    {mode === 'demo' && <div className="note">Demo mode: this instance holds sample data and must not be used for real records.</div>}
    <div className="form" style={{ gridTemplateColumns: '1fr' }}>
      <label className="f">Username<input autoFocus autoComplete="username" value={u} onChange={e => setU(e.target.value)} required /></label>
      <label className="f">Password<input type="password" autoComplete="current-password" value={p} onChange={e => setP(e.target.value)} required /></label>
      {needOtp && <label className="f">Authenticator code<input inputMode="numeric" autoComplete="one-time-code" maxLength={8} value={otp} onChange={e => setOtp(e.target.value)} required /></label>}
    </div>
    {err && <p className="err-text" role="alert">{err}</p>}
    <button className="btn primary mt" disabled={busy} style={{ width: '100%', padding: '11px' }}>{busy ? 'Signing in…' : 'Sign in'}</button>
  </form></AuthShell>;
}
export function ForcePassword() {
  const { refresh, logout } = useAuth(); const [cur, setCur] = useState(''); const [n1, setN1] = useState(''); const [n2, setN2] = useState(''); const [err, setErr] = useState('');
  const submit = async (e: React.FormEvent) => { e.preventDefault(); setErr(''); if (n1 !== n2) return setErr('The new passwords do not match.');
    try { await post('/auth/change-password', { current_password: cur, new_password: n1 }); await refresh(); } catch (x) { setErr(x instanceof Error ? x.message : 'Failed'); } };
  return <AuthShell><form className="glass" onSubmit={submit}><h1>Change your password</h1><p className="muted">You must set a new password before continuing. Use at least 10 characters with upper and lower case letters, a number and a symbol.</p>
    <div className="form" style={{ gridTemplateColumns: '1fr' }}>
      <label className="f">Current password<input type="password" value={cur} onChange={e => setCur(e.target.value)} required autoComplete="current-password" /></label>
      <label className="f">New password<input type="password" value={n1} onChange={e => setN1(e.target.value)} required autoComplete="new-password" /></label>
      <label className="f">Repeat new password<input type="password" value={n2} onChange={e => setN2(e.target.value)} required autoComplete="new-password" /></label></div>
    {err && <p className="err-text" role="alert">{err}</p>}<div className="row mt"><button className="btn primary">Change password</button><button type="button" className="btn" onClick={logout}>Sign out</button></div></form></AuthShell>;
}
