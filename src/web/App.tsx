import { ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate, Link } from 'react-router-dom';
import { Icon, Logo } from './icons';
import { useAuth } from './auth';
import { NAV, PLANNED, SECTIONS } from './nav';
import { ForcePassword, Login } from './pages/Login';
import { Dashboard } from './pages/Dashboard';
import { Farms } from './pages/Farms';
import * as Inv from './pages/Inventory';
import * as Acc from './pages/Accounting';
import * as Adm from './pages/Admin';
import * as Prod from './pages/Production';
import * as Trade from './pages/Trade';
import * as People from './pages/People';
import * as Assets from './pages/Assets';
import * as Ins from './pages/Insights';
import * as Fin from './pages/Finance';

function Planned({ keyName }: { keyName: string }) {
  const p = PLANNED[keyName];
  if (!p) return <Navigate to="/dashboard" replace />;
  return <div className="panel planned"><span className="tag">Planned — {p.release}</span><h2>{p.title}</h2>
    <div className="note">This module is <b>not built yet</b>. There is no data, form or report behind this page. It is listed so the navigation shows the full roadmap.</div>
    <p>Planned scope:</p><ul>{p.scope.map(s => <li key={s}>{s}</li>)}</ul></div>;
}

const QUICK: { label: string; path: string; icon: string; perm: string[] }[] = [
  { label: 'Receive stock', path: '/inventory/receive', icon: 'inbox', perm: ['inventory.receive'] },
  { label: 'Issue stock', path: '/inventory/issue', icon: 'outbox', perm: ['inventory.issue'] },
  { label: 'Sales order', path: '/sales/orders', icon: 'cart', perm: ['sales.write'] },
  { label: 'Record customer payment', path: '/sales/invoices', icon: 'cedi', perm: ['sales.receive'] },
  { label: 'Purchase order', path: '/procurement/orders', icon: 'truck', perm: ['procurement.write'] },
  { label: 'Attendance register', path: '/hr/attendance', icon: 'people', perm: ['hr.write'] },
  { label: 'Report a machine fault', path: '/equipment/assets', icon: 'gear', perm: ['equipment.write'] },
  { label: 'Quality inspection', path: '/quality/inspections', icon: 'check', perm: ['quality.write'] },
  { label: 'Field capture (offline)', path: '/field', icon: 'phone', perm: ['poultry.write', 'crops.write'] },
  { label: 'Ask the AI assistant', path: '/assistant', icon: 'spark', perm: ['ai.use'] },
  { label: 'Payment or receipt voucher', path: '/accounting/vouchers', icon: 'ledger', perm: ['accounting.voucher'] },
  { label: 'Stocktake', path: '/inventory/stocktake', icon: 'check', perm: ['inventory.adjust'] },
  { label: 'Farms and locations', path: '/farms', icon: 'farm', perm: ['farms.write'] },
];

function useTheme(): [string, () => void] {
  const [t, setT] = useState<string>(() => { try { return localStorage.getItem('kf-theme') || 'light'; } catch { return 'light'; } });
  useEffect(() => { document.documentElement.dataset.theme = t; try { localStorage.setItem('kf-theme', t); } catch { /* storage unavailable */ } }, [t]);
  return [t, () => setT(x => (x === 'light' ? 'dark' : 'light'))];
}

/** Jump-to search over every page the user may open (Ctrl/Cmd+K). */
function Finder({ onClose }: { onClose: () => void }) {
  const { can } = useAuth(); const nav = useNavigate(); const [q, setQ] = useState(''); const [i, setI] = useState(0);
  const all = useMemo(() => NAV.flatMap(g => g.items.filter(x => !x.perm || can(...x.perm)).map(x => ({ ...x, group: g.label, icon: g.icon }))), [can]);
  const hits = useMemo(() => { const s = q.trim().toLowerCase(); return (s ? all.filter(x => (x.label + ' ' + x.group).toLowerCase().includes(s)) : all).slice(0, 9); }, [q, all]);
  const go = (path: string) => { nav(path); onClose(); };
  return <div className="modal finder-wrap" role="dialog" aria-modal="true" aria-label="Go to a page" onMouseDown={e => e.target === e.currentTarget && onClose()}>
    <div className="finder"><div className="finder-in"><Icon name="search" /><input autoFocus placeholder="Go to… (e.g. stock, journals, users)" value={q} aria-label="Search pages"
      onChange={e => { setQ(e.target.value); setI(0); }}
      onKeyDown={e => { if (e.key === 'Escape') onClose(); else if (e.key === 'ArrowDown') { e.preventDefault(); setI(x => Math.min(x + 1, hits.length - 1)); } else if (e.key === 'ArrowUp') { e.preventDefault(); setI(x => Math.max(x - 1, 0)); } else if (e.key === 'Enter' && hits[i]) go(hits[i].path); }} /><kbd>Esc</kbd></div>
      <ul role="listbox">{hits.map((h, n) => <li key={h.group + h.path + h.label} role="option" aria-selected={n === i} className={n === i ? 'on' : ''} onMouseEnter={() => setI(n)} onMouseDown={() => go(h.path)}>
        <span className="fi"><Icon name={h.icon} size={18} /></span><span><b>{h.label}</b><small>{h.group}</small></span>{h.planned && <span className="tag">{h.planned}</span>}</li>)}
        {!hits.length && <li className="muted">No page matches “{q}”.</li>}</ul></div></div>;
}

function Menu({ label, button, children }: { label: string; button: ReactNode; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false); const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!open) return; const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); }; const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', h); document.addEventListener('keydown', k); return () => { document.removeEventListener('mousedown', h); document.removeEventListener('keydown', k); }; }, [open]);
  return <div className="menu" ref={ref}><button className="btn ghost" aria-haspopup="menu" aria-expanded={open} aria-label={label} onClick={() => setOpen(o => !o)}>{button}</button>
    {open && <div className="menu-pop" role="menu">{children(() => setOpen(false))}</div>}</div>;
}

export function App() {
  const { me, loading, can, logout, farmId, setFarmId, mode, version } = useAuth();
  const loc = useLocation(); const [open, setOpen] = useState(false); const [grp, setGrp] = useState<string>(''); const [finder, setFinder] = useState(false); const [theme, toggleTheme] = useTheme();
  useEffect(() => { setOpen(false); const g = NAV.find(g => g.items.some(i => loc.pathname.startsWith(i.path))); if (g) setGrp(g.id); }, [loc.pathname]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setFinder(true); } }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, []);
  if (loading) return <div className="login"><p className="muted">Loading…</p></div>;
  if (!me) return <Login />;
  if (me.user.must_change_password) return <ForcePassword />;
  const cur = NAV.flatMap(g => g.items.map(i => ({ ...i, group: g.label }))).find(i => loc.pathname.startsWith(i.path));
  const title = cur?.label || 'KAYRON FARMS';
  const R = (el: JSX.Element, ...perm: string[]) => (perm.length === 0 || can(...perm) ? el : <div className="note">Your role does not include access to this page.</div>);
  const quick = QUICK.filter(q => can(...q.perm));
  const initials = me.user.name.split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase();
  const tabs = [{ to: can('reports.read') ? '/dashboard' : '/inventory/stock', label: 'Home', icon: 'home' }, { to: '/inventory/stock', label: 'Stock', icon: 'box', perm: ['inventory.read'] },
    { to: '/accounting/journals', label: 'Money', icon: 'cedi', perm: ['accounting.read'] }, { to: '/field', label: 'Field', icon: 'phone', perm: ['weather.write', 'poultry.write', 'crops.write', 'livestock.write'] }, { to: '/farms', label: 'Farms', icon: 'farm', perm: ['farms.read'] }].filter(t => !t.perm || can(...t.perm));
  return <>
    <a className="skip" href="#main">Skip to content</a>
    {open && <div className="scrim" onClick={() => setOpen(false)} />}
    {finder && <Finder onClose={() => setFinder(false)} />}
    <div className="shell">
      <nav className={`side ${open ? 'open' : ''}`} aria-label="Main navigation">
        <div className="brand"><Logo /><div><b>KAYRON FARMS</b><small>Farm ERP · v{version}</small></div>
          <button className="btn ghost side-close" onClick={() => setOpen(false)} aria-label="Close menu"><Icon name="close" /></button></div>
        <button className="side-search" onClick={() => setFinder(true)}><Icon name="search" size={16} /><span>Find a page</span><kbd>Ctrl K</kbd></button>
        {SECTIONS.map(sec => { const groups = NAV.filter(g => g.section === sec && g.items.some(i => !i.perm || can(...i.perm))); if (!groups.length) return null;
          return <div className="sec" key={sec}><div className="sec-h">{sec}</div>
            {groups.map(g => { const items = g.items.filter(i => !i.perm || can(...i.perm)); const live = items.some(i => !i.planned); const single = items.length === 1 && !items[0].planned;
              if (single) return <NavLink key={g.id} to={items[0].path} className={({ isActive }) => `ng-link ${isActive ? 'on' : ''}`}><Icon name={g.icon} />{g.label}</NavLink>;
              return <div key={g.id} className={`ng ${grp === g.id ? 'open' : ''} ${live ? '' : 'later'}`}>
                <button aria-expanded={grp === g.id} onClick={() => setGrp(grp === g.id ? '' : g.id)}><Icon name={g.icon} />{g.label}{!live && <span className="tag">soon</span>}<Icon name="chevron" size={16} className="ch" /></button>
                {grp === g.id && <ul>{items.map(i => <li key={g.id + i.path + i.label}><NavLink to={i.path} className={({ isActive }) => (isActive ? 'on' : '')}>{i.label}{i.planned && <span className="tag">{i.planned.replace('Release ', 'R')}</span>}</NavLink></li>)}</ul>}
              </div>; })}</div>; })}
        <div className="side-foot"><span className={`mode ${mode}`} title="Deployment mode">{mode}</span></div>
      </nav>
      <div className="main">
        <header className="top">
          <button className="btn ghost menu-btn" onClick={() => setOpen(true)} aria-label="Open menu"><Icon name="menu" /></button>
          <div className="ttl"><div className="crumb">{cur?.group || 'Kayron Farms'}</div><h1>{title}</h1></div><span className="sp" />
          <button className="top-search" onClick={() => setFinder(true)} aria-label="Find a page"><Icon name="search" size={18} /><span>Search pages</span><kbd>Ctrl K</kbd></button>
          {me.farms.length > 1 && <label className="farm-pick"><Icon name="map" size={16} /><select aria-label="Farm filter" value={farmId ?? ''} onChange={e => setFarmId(e.target.value ? Number(e.target.value) : null)}><option value="">All my farms</option>{me.farms.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>}
          {quick.length > 0 && <Menu label="Record something new" button={<><Icon name="plus" /><span className="hide-sm">New</span></>}>{close => quick.map(q => <Link key={q.path} role="menuitem" to={q.path} onClick={close}><Icon name={q.icon} size={18} />{q.label}</Link>)}</Menu>}
          <Menu label="Account menu" button={<span className="avatar">{initials}</span>}>{close => <>
            <div className="menu-head"><b>{me.user.name}</b><small>{me.user.role}</small></div>
            <Link role="menuitem" to="/settings/account" onClick={close}><Icon name="user" size={18} />My account and security</Link>
            <button role="menuitem" onClick={() => { toggleTheme(); close(); }}><Icon name={theme === 'light' ? 'moon' : 'sun'} size={18} />{theme === 'light' ? 'Dark mode' : 'Light mode'}</button>
            <button role="menuitem" onClick={() => { close(); logout(); }}><Icon name="logout" size={18} />Sign out</button></>}</Menu>
        </header>
        <main id="main" className="content">
          {mode === 'demo' && <div className="note">Demo mode — sample data only. Do not enter real records.</div>}
          <Routes>
            <Route path="/" element={<Navigate to={can('reports.read') ? '/dashboard' : '/inventory/stock'} replace />} />
            <Route path="/dashboard" element={R(<Dashboard />, 'reports.read')} />
            <Route path="/farms" element={R(<Farms />, 'farms.read')} />
            <Route path="/crops/cycles" element={R(<Prod.CropCycles />, 'crops.read')} />
            <Route path="/crops/fields" element={R(<Prod.FieldsAndCrops />, 'crops.read')} />
            <Route path="/poultry/flocks" element={R(<Prod.Flocks />, 'poultry.read')} />
            <Route path="/poultry/hatchery" element={R(<Prod.Hatchery />, 'poultry.read')} />
            <Route path="/livestock/animals" element={R(<Prod.Animals />, 'livestock.read')} />
            <Route path="/livestock/breeding" element={R(<Prod.Breeding />, 'livestock.read')} />
            <Route path="/vet/cases" element={R(<Prod.HealthCases />, 'vet.read')} />
            <Route path="/vet/vaccinations" element={R(<Prod.Vaccinations />, 'vet.read')} />
            <Route path="/procurement/requisitions" element={R(<Trade.Requisitions />, 'procurement.read')} />
            <Route path="/procurement/orders" element={R(<Trade.PurchaseOrders />, 'procurement.read', 'procurement.receive')} />
            <Route path="/procurement/bills" element={R(<Trade.Bills />, 'procurement.read', 'procurement.pay')} />
            <Route path="/procurement/suppliers" element={R(<Trade.Suppliers />, 'procurement.read', 'procurement.pay')} />
            <Route path="/sales/orders" element={R(<Trade.SalesOrders />, 'sales.read')} />
            <Route path="/sales/invoices" element={R(<Trade.Invoices />, 'sales.read', 'sales.receive')} />
            <Route path="/sales/customers" element={R(<Trade.Customers />, 'sales.read', 'sales.receive')} />
            <Route path="/hr/employees" element={R(<People.Employees />, 'hr.read', 'payroll.read')} />
            <Route path="/hr/attendance" element={R(<People.Attendance />, 'hr.read')} />
            <Route path="/hr/leave" element={R(<People.Leave />, 'hr.read')} />
            <Route path="/payroll/runs" element={R(<People.PayrollRuns />, 'payroll.read')} />
            <Route path="/payroll/settings" element={R(<People.PayrollSettings />, 'payroll.read', 'payroll.settings')} />
            <Route path="/equipment/assets" element={R(<Assets.Equipment />, 'equipment.read')} />
            <Route path="/equipment/maintenance" element={R(<Assets.Maintenance />, 'equipment.read')} />
            <Route path="/quality/inspections" element={R(<Assets.Inspections />, 'quality.read')} />
            <Route path="/quality/ncrs" element={R(<Assets.Ncrs />, 'quality.read')} />
            <Route path="/quality/checklists" element={R(<Assets.Checklists />, 'quality.read')} />
            <Route path="/accounting/budgets" element={R(<Fin.Budgets />, 'accounting.read')} />
            <Route path="/accounting/reconcile" element={R(<Fin.Reconcile />, 'accounting.reconcile')} />
            <Route path="/weather" element={R(<Ins.Weather />, 'weather.read')} />
            <Route path="/reports" element={R(<Ins.Reports />, 'reports.read', 'crops.read', 'poultry.read', 'sales.read', 'procurement.read', 'payroll.read', 'equipment.read')} />
            <Route path="/assistant" element={R(<Ins.Assistant />, 'ai.use')} />
            <Route path="/field" element={R(<Ins.FieldApp />, 'weather.write', 'poultry.write', 'crops.write', 'livestock.write')} />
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
      </div></div>
    <nav className="tabbar" aria-label="Quick navigation">{tabs.map(t => <NavLink key={t.label} to={t.to} className={({ isActive }) => (isActive ? 'on' : '')}><Icon name={t.icon} /><span>{t.label}</span></NavLink>)}
      <button onClick={() => setOpen(true)}><Icon name="menu" /><span>More</span></button></nav></>;
}
import { useParams } from 'react-router-dom';
function PlannedRoute() { const { key } = useParams(); return <Planned keyName={key || ''} />; }
