import { useState } from 'react';
import { ApiError, post } from '../api';
import { useAuth } from '../auth';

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
  return <div className="login"><form className="box glass" onSubmit={submit}>
    <div className="brand"><div className="logo">K</div><div><b>KAYRON FARMS</b><small>ENTERPRISE RESOURCE PLANNING</small></div></div>
    <h1>Sign in</h1><p className="muted">Use the account issued by your administrator.</p>
    {mode === 'demo' && <div className="note">Demo mode: this instance holds sample data and must not be used for real records.</div>}
    <div className="form" style={{ gridTemplateColumns: '1fr' }}>
      <label className="f">Username<input autoFocus autoComplete="username" value={u} onChange={e => setU(e.target.value)} required /></label>
      <label className="f">Password<input type="password" autoComplete="current-password" value={p} onChange={e => setP(e.target.value)} required /></label>
      {needOtp && <label className="f">Authenticator code<input inputMode="numeric" autoComplete="one-time-code" maxLength={8} value={otp} onChange={e => setOtp(e.target.value)} required /></label>}
    </div>
    {err && <p className="err-text" role="alert">{err}</p>}
    <button className="btn primary mt" disabled={busy} style={{ width: '100%', justifyContent: 'center' }}>{busy ? 'Signing in…' : 'Sign in'}</button>
  </form></div>;
}
export function ForcePassword() {
  const { refresh, logout } = useAuth(); const [cur, setCur] = useState(''); const [n1, setN1] = useState(''); const [n2, setN2] = useState(''); const [err, setErr] = useState('');
  const submit = async (e: React.FormEvent) => { e.preventDefault(); setErr(''); if (n1 !== n2) return setErr('The new passwords do not match.');
    try { await post('/auth/change-password', { current_password: cur, new_password: n1 }); await refresh(); } catch (x) { setErr(x instanceof Error ? x.message : 'Failed'); } };
  return <div className="login"><form className="box glass" onSubmit={submit}><h1>Change your password</h1><p className="muted">You must set a new password before continuing. Use at least 10 characters with upper and lower case letters, a number and a symbol.</p>
    <div className="form" style={{ gridTemplateColumns: '1fr' }}>
      <label className="f">Current password<input type="password" value={cur} onChange={e => setCur(e.target.value)} required autoComplete="current-password" /></label>
      <label className="f">New password<input type="password" value={n1} onChange={e => setN1(e.target.value)} required autoComplete="new-password" /></label>
      <label className="f">Repeat new password<input type="password" value={n2} onChange={e => setN2(e.target.value)} required autoComplete="new-password" /></label></div>
    {err && <p className="err-text" role="alert">{err}</p>}<div className="row mt"><button className="btn primary">Change password</button><button type="button" className="btn" onClick={logout}>Sign out</button></div></form></div>;
}
