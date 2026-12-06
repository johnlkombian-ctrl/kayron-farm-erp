import { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, Link } from 'react-router-dom';
import { useAuth } from './auth';
import { NAV, PLANNED } from './nav';
import { ForcePassword, Login } from './pages/Login';
import { Dashboard } from './pages/Dashboard';
import { Farms } from './pages/Farms';
import * as Inv from './pages/Inventory';
import * as Acc from './pages/Accounting';
import * as Adm from './pages/Admin';

function Planned({ keyName }: { keyName: string }) {
  const p = PLANNED[keyName];
  if (!p) return <Navigate to="/dashboard" replace />;
  return <div className="panel glass planned"><span className="tag">Planned — {p.release}</span><h2>{p.title}</h2>
    <div className="note">This module is <b>not built yet</b>. There is no data, form or report behind this page. It is listed so the navigation shows the full roadmap.</div>
    <p>Planned scope:</p><ul>{p.scope.map(s => <li key={s}>{s}</li>)}</ul></div>;
}

export function App() {
  const { me, loading, can, logout, farmId, setFarmId, mode, version } = useAuth();
  const loc = useLocation(); const [open, setOpen] = useState(false); const [grp, setGrp] = useState<string>('');
  useEffect(() => { setOpen(false); const g = NAV.find(g => g.items.some(i => loc.pathname.startsWith(i.path))); if (g) setGrp(g.id); }, [loc.pathname]);
  if (loading) return <div className="login"><p className="muted">Loading…</p></div>;
  if (!me) return <><div className="aurora" aria-hidden><i /><i /><i /></div><Login /></>;
  if (me.user.must_change_password) return <><div className="aurora" aria-hidden><i /><i /><i /></div><ForcePassword /></>;
  const title = NAV.flatMap(g => g.items).find(i => loc.pathname.startsWith(i.path))?.label || 'KAYRON FARMS';
  const R = (el: JSX.Element, ...perm: string[]) => (perm.length === 0 || can(...perm) ? el : <div className="note">Your role does not include access to this page.</div>);
  return <>
    <a className="skip" href="#main">Skip to content</a><div className="aurora" aria-hidden><i /><i /><i /></div>
    {open && <div className="scrim" onClick={() => setOpen(false)} />}
    <div className="shell">
      <nav className={`side ${open ? 'open' : ''}`} aria-label="Main navigation">
        <div className="brand"><div className="logo">K</div><div><b>KAYRON</b><small>FARMS ERP v{version}</small></div></div>
        {NAV.map(g => <div key={g.id} className={`ng ${grp === g.id ? 'open' : ''}`}>
          <button aria-expanded={grp === g.id} onClick={() => setGrp(grp === g.id ? '' : g.id)}><span className="ic" aria-hidden>{g.icon}</span>{g.label}<span className="ch" aria-hidden>›</span></button>
          {grp === g.id && <ul>{g.items.filter(i => !i.perm || can(...i.perm)).map(i => <li key={g.id + i.path + i.label}><NavLink to={i.path} className={({ isActive }) => (isActive ? 'on' : '')}>{i.label}{i.planned && <span className="tag">soon</span>}</NavLink></li>)}</ul>}
        </div>)}
      </nav>
      <div className="main">
        <header className="top"><button className="btn sm menu-btn" onClick={() => setOpen(true)} aria-label="Open menu">☰</button><div><div className="crumb">KAYRON FARMS</div><h1>{title}</h1></div><span className="sp" />
          {me.farms.length > 1 && <select aria-label="Farm filter" style={{ width: 'auto' }} value={farmId ?? ''} onChange={e => setFarmId(e.target.value ? Number(e.target.value) : null)}><option value="">All my farms</option>{me.farms.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select>}
          <span className={`mode ${mode}`} title="Deployment mode">{mode.toUpperCase()}</span>
          <Link to="/settings/account" className="muted user" style={{ textDecoration: 'none' }}>{me.user.name} · {me.user.role}</Link><button className="btn sm" onClick={logout}>Sign out</button></header>
        <main id="main" className="content">
          {mode === 'demo' && <div className="note">Demo mode — sample data only. Do not enter real records.</div>}
          <Routes>
            <Route path="/" element={<Navigate to={can('reports.read') ? '/dashboard' : '/inventory/stock'} replace />} />
            <Route path="/dashboard" element={R(<Dashboard />, 'reports.read')} />
            <Route path="/farms" element={R(<Farms />, 'farms.read')} />
            <Route path="/inventory/items" element={R(<Inv.Items />, 'inventory.read')} />
            <Route path="/inventory/stock" element={R(<Inv.Stock />, 'inventory.read')} />
            <Route path="/inventory/receive" element={R(<Inv.Receive />, 'inventory.receive')} />
            <Route path="/inventory/issue" element={R(<Inv.Issue />, 'inventory.issue')} />
            <Route path="/inventory/transfers" element={R(<Inv.Transfers />, 'inventory.read')} />
            <Route path="/inventory/adjustments" element={R(<Inv.Adjustments />, 'inventory.read')} />
            <Route path="/inventory/stocktake" element={R(<Inv.Stocktake />, 'inventory.adjust')} />
            <Route path="/inventory/ledger" element={R(<Inv.Ledger />, 'inventory.read')} />
            <Route path="/inventory/valuation" element={R(<Inv.Valuation />, 'inventory.read')} />
            <Route path="/inventory/batches" element={R(<Inv.Batches />, 'inventory.read')} />
            <Route path="/inventory/alerts" element={R(<Inv.Alerts />, 'inventory.read')} />
            <Route path="/accounting/accounts" element={R(<Acc.Accounts />, 'accounting.read')} />
            <Route path="/accounting/journals" element={R(<Acc.Journals />, 'accounting.read')} />
            <Route path="/accounting/vouchers" element={R(<Acc.Vouchers />, 'accounting.voucher')} />
            <Route path="/accounting/cost-centres" element={R(<Acc.CostCentres />, 'accounting.read')} />
            <Route path="/accounting/periods" element={R(<Acc.Periods />, 'accounting.read')} />
            <Route path="/accounting/reports" element={R(<Acc.Reports />, 'reports.read', 'accounting.read')} />
            <Route path="/admin/users" element={R(<Adm.Users />, 'users.manage')} />
            <Route path="/admin/roles" element={R(<Adm.Roles />, 'roles.manage', 'users.manage')} />
            <Route path="/admin/audit" element={R(<Adm.Audit />, 'audit.read')} />
            <Route path="/admin/backups" element={R(<Adm.Backups />, 'backup.manage')} />
            <Route path="/admin/integrations" element={R(<Adm.Integrations />, 'settings.manage')} />
            <Route path="/settings/company" element={R(<Adm.Company />, 'settings.manage')} />
            <Route path="/settings/account" element={<Adm.Account />} />
            <Route path="/planned/:key" element={<PlannedRoute />} />
            <Route path="*" element={<div className="note">Page not found. <Link to="/">Go to start</Link></div>} />
          </Routes>
        </main>
      </div></div></>;
}
import { useParams } from 'react-router-dom';
function PlannedRoute() { const { key } = useParams(); return <Planned keyName={key || ''} />; }
