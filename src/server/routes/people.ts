import { Router, Request } from 'express';
import { z } from 'zod';
import { DB } from '../db';
import { audit, ctxOf } from '../audit';
import { bad, conflict, forbidden, notFound } from '../errors';
import { dateStr, id, parse, w } from '../http';
import { assertFarm, farmSql, requirePerm } from '../security';
import { fromMinor, nextSeq, round3, toMinor, today } from '../money';
import { postNew } from '../services/accounting';

/* People (Release 10): employees, attendance, leave. Payroll: pay items, statutory settings, runs, payslips, payment and remittance.
   Statutory rates are entered by the company — nothing is pre-filled, and a payroll run is refused until they are. */

const s = (max = 200) => z.string().trim().max(max).nullish().transform(v => (v ? v : null));
const period = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use the format YYYY-MM');
const has = (req: Request, p: string) => req.user!.permissions.has(p);
const monthEnd = (p: string) => new Date(Date.UTC(Number(p.slice(0, 4)), Number(p.slice(5, 7)), 0)).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const dayCount = (a: string, b: string) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5) + 1;

/** Progressive PAYE on a monthly taxable amount (minor units), using the bands the company entered. */
export function payeFor(taxable: number, bands: { band_width: number | null; rate: number }[]) {
  let left = Math.max(0, taxable), tax = 0;
  for (const b of bands) { if (left <= 0) break; const part = b.band_width == null ? left : Math.min(left, b.band_width); tax += part * b.rate / 100; left -= part; }
  return Math.round(tax);
}

export function peopleRoutes(db: DB) {
  const r = Router();
  const empOf = (req: Request, eid: number) => { const e = db.prepare('SELECT * FROM employees WHERE id=?').get(eid) as any; if (!e) throw notFound('Employee not found.'); assertFarm(req.user!, e.farm_id); return e; };
  const locked = (farmId: number, date: string) => db.prepare("SELECT run_no FROM payroll_runs WHERE farm_id=? AND period=? AND status IN ('APPROVED','PAID')").get(farmId, date.slice(0, 7)) as any;
  const showPay = (req: Request) => has(req, 'payroll.read') || has(req, 'hr.write');

  // ================= EMPLOYEES =================
  const empBody = z.object({ farm_id: z.number().int(), name: z.string().trim().min(2).max(120), phone: s(40), momo_number: s(40), email: s(120), job_title: s(80), department: s(80),
    employment_type: z.enum(['PERMANENT', 'CONTRACT', 'CASUAL']).default('PERMANENT'), pay_basis: z.enum(['MONTHLY', 'DAILY']).default('MONTHLY'), base_rate: z.number().min(0).default(0),
    ssnit_member: z.boolean().default(true), paye_applies: z.boolean().default(true), ssnit_no: s(40), tin: s(40), pay_method: z.enum(['CASH', 'BANK', 'MOBILE_MONEY']).default('MOBILE_MONEY'),
    bank_details: s(200), cost_centre_id: z.number().int().nullish(), start_date: dateStr, leave_days_per_year: z.number().min(0).max(60).default(15), emergency_contact: s(200), notes: s(500) });
  r.get('/hr/employees', requirePerm('hr.read', 'payroll.read'), w((req, res) => {
    const q = parse(z.object({ status: z.enum(['ACTIVE', 'LEFT', 'ALL']).default('ACTIVE') }), req.query); const yr = today().slice(0, 4);
    const rows = db.prepare(`SELECT e.*, f.name farm_name, cc.code cost_centre_code,
        (SELECT COALESCE(SUM(days),0) FROM leave_requests l WHERE l.employee_id=e.id AND l.status='APPROVED' AND l.leave_type='ANNUAL' AND substr(l.from_date,1,4)=?) annual_taken
      FROM employees e JOIN farms f ON f.id=e.farm_id LEFT JOIN cost_centres cc ON cc.id=e.cost_centre_id WHERE ${farmSql(req.user!, 'e.farm_id')} ${q.status === 'ALL' ? '' : `AND e.status='${q.status}'`} ORDER BY e.name`).all(yr) as any[];
    const sp = showPay(req);
    res.json(rows.map(e => ({ ...e, base_rate: sp ? fromMinor(e.base_rate) : null, ssnit_member: !!e.ssnit_member, paye_applies: !!e.paye_applies, leave_left: round3(e.leave_days_per_year - e.annual_taken),
      ...(sp ? {} : { bank_details: null, ssnit_no: null, tin: null }) })));
  }));
  r.post('/hr/employees', requirePerm('hr.write'), w((req, res) => {
    const b = parse(empBody, req.body); assertFarm(req.user!, b.farm_id);
    const eid = db.transaction(() => { const no = nextSeq(db, 'employee', 'EMP', 4);
      const x = Number(db.prepare(`INSERT INTO employees(emp_no,farm_id,name,phone,momo_number,email,job_title,department,employment_type,pay_basis,base_rate,ssnit_member,paye_applies,ssnit_no,tin,pay_method,bank_details,cost_centre_id,start_date,leave_days_per_year,emergency_contact,notes)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(no, b.farm_id, b.name, b.phone, b.momo_number, b.email, b.job_title, b.department, b.employment_type, b.pay_basis, toMinor(b.base_rate), +b.ssnit_member, +b.paye_applies,
        b.ssnit_no, b.tin, b.pay_method, b.bank_details, b.cost_centre_id ?? null, b.start_date, b.leave_days_per_year, b.emergency_contact, b.notes).lastInsertRowid);
      audit(db, ctxOf(req), 'CREATE', 'employees', x, { farmId: b.farm_id, after: { ...b, base_rate: undefined } }); return x; })();
    res.status(201).json({ id: eid });
  }));
  r.put('/hr/employees/:id', requirePerm('hr.write'), w((req, res) => {
    const before = empOf(req, id(req)); const b = parse(empBody, req.body); assertFarm(req.user!, b.farm_id);
    db.prepare(`UPDATE employees SET farm_id=?,name=?,phone=?,momo_number=?,email=?,job_title=?,department=?,employment_type=?,pay_basis=?,base_rate=?,ssnit_member=?,paye_applies=?,ssnit_no=?,tin=?,pay_method=?,bank_details=?,cost_centre_id=?,start_date=?,leave_days_per_year=?,emergency_contact=?,notes=? WHERE id=?`)
      .run(b.farm_id, b.name, b.phone, b.momo_number, b.email, b.job_title, b.department, b.employment_type, b.pay_basis, toMinor(b.base_rate), +b.ssnit_member, +b.paye_applies, b.ssnit_no, b.tin, b.pay_method, b.bank_details, b.cost_centre_id ?? null, b.start_date, b.leave_days_per_year, b.emergency_contact, b.notes, before.id);
    audit(db, ctxOf(req), 'UPDATE', 'employees', before.id, { farmId: b.farm_id, before: { ...before, base_rate: fromMinor(before.base_rate) }, after: b }); res.json({ ok: true });
  }));
  r.post('/hr/employees/:id/leave-company', requirePerm('hr.write'), w((req, res) => {
    const e = empOf(req, id(req)); const b = parse(z.object({ end_date: dateStr, reason: z.string().trim().min(3).max(300) }), req.body);
    if (e.status === 'LEFT') throw conflict('This employee has already left.'); if (b.end_date < e.start_date) throw bad('The leaving date is before the start date.');
    db.prepare("UPDATE employees SET status='LEFT', end_date=?, notes=TRIM(COALESCE(notes,'')||' Left: '||?) WHERE id=?").run(b.end_date, b.reason, e.id);
    audit(db, ctxOf(req), 'EXIT', 'employees', e.id, { farmId: e.farm_id, after: b }); res.json({ ok: true });
  }));
  r.get('/hr/employees/:id/pay-items', requirePerm('payroll.read', 'hr.write'), w((req, res) => {
    const e = empOf(req, id(req)); res.json((db.prepare('SELECT * FROM employee_pay_items WHERE employee_id=? ORDER BY kind, name').all(e.id) as any[]).map(x => ({ ...x, amount: fromMinor(x.amount), taxable: !!x.taxable, active: !!x.active })));
  }));
  r.post('/hr/employees/:id/pay-items', requirePerm('payroll.prepare'), w((req, res) => {
    const e = empOf(req, id(req)); const b = parse(z.object({ kind: z.enum(['ALLOWANCE', 'DEDUCTION']), name: z.string().trim().min(2).max(80), amount: z.number().min(0), taxable: z.boolean().default(true) }), req.body);
    const x = Number(db.prepare('INSERT INTO employee_pay_items(employee_id,kind,name,amount,taxable) VALUES(?,?,?,?,?)').run(e.id, b.kind, b.name, toMinor(b.amount), +b.taxable).lastInsertRowid);
    audit(db, ctxOf(req), 'CREATE', 'employee_pay_items', x, { farmId: e.farm_id, after: { employee: e.emp_no, ...b } }); res.status(201).json({ id: x });
  }));
  r.post('/hr/pay-items/:id/deactivate', requirePerm('payroll.prepare'), w((req, res) => {
    const it = db.prepare('SELECT * FROM employee_pay_items WHERE id=?').get(id(req)) as any; if (!it) throw notFound(); const e = empOf(req, it.employee_id);
    db.prepare('UPDATE employee_pay_items SET active=0 WHERE id=?').run(it.id); audit(db, ctxOf(req), 'DEACTIVATE', 'employee_pay_items', it.id, { farmId: e.farm_id }); res.json({ ok: true });
  }));

  // ================= ATTENDANCE =================
  r.get('/hr/attendance', requirePerm('hr.read'), w((req, res) => {
    const q = parse(z.object({ farm_id: z.coerce.number().int(), date: dateStr }), req.query); assertFarm(req.user!, q.farm_id);
    res.json({ locked: !!locked(q.farm_id, q.date), rows: db.prepare(`SELECT e.id employee_id, e.emp_no, e.name, e.job_title, e.pay_basis, a.status, a.hours, a.overtime_hours, a.note FROM employees e
      LEFT JOIN attendance a ON a.employee_id=e.id AND a.work_date=? WHERE e.farm_id=? AND e.start_date<=? AND (e.end_date IS NULL OR e.end_date>=?) ORDER BY e.name`).all(q.date, q.farm_id, q.date, q.date) });
  }));
  r.post('/hr/attendance', requirePerm('hr.write'), w((req, res) => {
    const b = parse(z.object({ farm_id: z.number().int(), work_date: dateStr, entries: z.array(z.object({ employee_id: z.number().int(), status: z.enum(['PRESENT', 'HALF_DAY', 'ABSENT', 'LEAVE', 'SICK', 'OFF']),
      hours: z.number().min(0).max(24).nullish(), overtime_hours: z.number().min(0).max(16).default(0), note: s(200) })).min(1) }), req.body);
    assertFarm(req.user!, b.farm_id); if (b.work_date > today()) throw bad('Attendance cannot be recorded for a future date.');
    const lk = locked(b.farm_id, b.work_date); if (lk) throw conflict(`Payroll ${lk.run_no} for this month is approved. Attendance for it can no longer change.`, 'PERIOD_LOCKED');
    db.transaction(() => { const up = db.prepare(`INSERT INTO attendance(employee_id,work_date,status,hours,overtime_hours,note,user_id) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(employee_id,work_date) DO UPDATE SET status=excluded.status, hours=excluded.hours, overtime_hours=excluded.overtime_hours, note=excluded.note, user_id=excluded.user_id`);
      for (const e of b.entries) { const emp = db.prepare('SELECT farm_id, start_date, end_date FROM employees WHERE id=?').get(e.employee_id) as any;
        if (!emp || emp.farm_id !== b.farm_id) throw bad('An employee in the list is not on this farm.');
        if (b.work_date < emp.start_date || (emp.end_date && b.work_date > emp.end_date)) throw bad('An employee in the list was not employed on that date.');
        up.run(e.employee_id, b.work_date, e.status, e.hours ?? null, e.overtime_hours, e.note, req.user!.id); }
      audit(db, ctxOf(req), 'ATTENDANCE', 'attendance', b.farm_id, { farmId: b.farm_id, after: { date: b.work_date, count: b.entries.length } }); })();
    res.json({ ok: true, saved: b.entries.length });
  }));
  r.get('/hr/attendance/summary', requirePerm('hr.read', 'payroll.read'), w((req, res) => {
    const q = parse(z.object({ farm_id: z.coerce.number().int(), period }), req.query); assertFarm(req.user!, q.farm_id);
    res.json(db.prepare(`SELECT e.id employee_id, e.emp_no, e.name, SUM(a.status='PRESENT') present, SUM(a.status='HALF_DAY') half, SUM(a.status='ABSENT') absent, SUM(a.status IN ('LEAVE','SICK')) leave, COALESCE(SUM(a.overtime_hours),0) overtime
      FROM employees e LEFT JOIN attendance a ON a.employee_id=e.id AND substr(a.work_date,1,7)=? WHERE e.farm_id=? GROUP BY e.id HAVING e.status='ACTIVE' OR COUNT(a.id)>0 ORDER BY e.name`).all(q.period, q.farm_id));
  }));

  // ================= LEAVE =================
  r.get('/hr/leave', requirePerm('hr.read'), w((req, res) => {
    res.json(db.prepare(`SELECT l.*, e.name employee_name, e.emp_no, f.name farm_name, u.name requested_by_name, d.name decided_by_name FROM leave_requests l JOIN employees e ON e.id=l.employee_id JOIN farms f ON f.id=e.farm_id
      LEFT JOIN users u ON u.id=l.requested_by LEFT JOIN users d ON d.id=l.decided_by WHERE ${farmSql(req.user!, 'e.farm_id')} ORDER BY l.status='PENDING' DESC, l.from_date DESC LIMIT 500`).all());
  }));
  r.post('/hr/leave', requirePerm('hr.write'), w((req, res) => {
    const b = parse(z.object({ employee_id: z.number().int(), leave_type: z.enum(['ANNUAL', 'SICK', 'MATERNITY', 'PATERNITY', 'COMPASSIONATE', 'UNPAID', 'OTHER']), from_date: dateStr, to_date: dateStr, days: z.number().positive().max(366).nullish(), reason: s(300) }), req.body);
    const e = empOf(req, b.employee_id); if (b.to_date < b.from_date) throw bad('The end date is before the start date.'); if (e.status !== 'ACTIVE') throw bad('This employee has left.');
    const days = b.days ?? dayCount(b.from_date, b.to_date);
    if (db.prepare("SELECT 1 FROM leave_requests WHERE employee_id=? AND status IN ('PENDING','APPROVED') AND from_date<=? AND to_date>=?").get(e.id, b.to_date, b.from_date)) throw conflict('This overlaps leave already requested or approved for this employee.');
    if (b.leave_type === 'ANNUAL') { const taken = (db.prepare("SELECT COALESCE(SUM(days),0) d FROM leave_requests WHERE employee_id=? AND leave_type='ANNUAL' AND status IN ('PENDING','APPROVED') AND substr(from_date,1,4)=?").get(e.id, b.from_date.slice(0, 4)) as any).d;
      if (taken + days > e.leave_days_per_year + 0.001) throw conflict(`Only ${round3(e.leave_days_per_year - taken)} days of annual leave left this year.`, 'LEAVE_BALANCE'); }
    const x = Number(db.prepare('INSERT INTO leave_requests(employee_id,leave_type,from_date,to_date,days,reason,requested_by) VALUES(?,?,?,?,?,?,?)').run(e.id, b.leave_type, b.from_date, b.to_date, days, b.reason, req.user!.id).lastInsertRowid);
    audit(db, ctxOf(req), 'CREATE', 'leave_requests', x, { farmId: e.farm_id, after: b }); res.status(201).json({ id: x, days });
  }));
  r.post('/hr/leave/:id/decide', requirePerm('hr.approve'), w((req, res) => {
    const l = db.prepare('SELECT * FROM leave_requests WHERE id=?').get(id(req)) as any; if (!l) throw notFound(); const e = empOf(req, l.employee_id);
    const b = parse(z.object({ approve: z.boolean(), note: s(300) }), req.body);
    if (l.status !== 'PENDING') throw conflict('This leave request has already been decided.'); if (l.requested_by === req.user!.id) throw forbidden('You cannot decide a leave request you entered.');
    if (!b.approve && !b.note) throw bad('Give a reason for rejecting.');
    db.transaction(() => {
      db.prepare('UPDATE leave_requests SET status=?, decided_by=?, decided_at=CURRENT_TIMESTAMP, decision_note=? WHERE id=?').run(b.approve ? 'APPROVED' : 'REJECTED', req.user!.id, b.note, l.id);
      if (b.approve) { const ins = db.prepare("INSERT OR IGNORE INTO attendance(employee_id,work_date,status,note,user_id) VALUES(?,?,?,?,?)");
        for (let d = l.from_date; d <= l.to_date; d = addDays(d, 1)) if (!locked(e.farm_id, d)) ins.run(e.id, d, l.leave_type === 'SICK' ? 'SICK' : l.leave_type === 'UNPAID' ? 'ABSENT' : 'LEAVE', `${l.leave_type.toLowerCase()} leave`, req.user!.id); }
      audit(db, ctxOf(req), b.approve ? 'APPROVE' : 'REJECT', 'leave_requests', l.id, { farmId: e.farm_id, after: b });
    })();
    res.json({ ok: true });
  }));

  // ================= PAYROLL SETTINGS =================
  const settingsOut = () => { const st = db.prepare('SELECT * FROM payroll_settings WHERE id=1').get() as any; const bands = db.prepare('SELECT * FROM paye_bands ORDER BY seq').all() as any[];
    return { ...st, bands: bands.map(b => ({ band_width: b.band_width == null ? null : fromMinor(b.band_width), rate: b.rate })), ready: st.ssnit_employee_rate != null && st.ssnit_employer_rate != null && bands.length > 0 }; };
  r.get('/payroll/settings', requirePerm('payroll.read', 'payroll.settings'), w((_req, res) => res.json(settingsOut())));
  r.put('/payroll/settings', requirePerm('payroll.settings'), w((req, res) => {
    const b = parse(z.object({ ssnit_employee_rate: z.number().min(0).max(50), ssnit_employer_rate: z.number().min(0).max(50), overtime_multiplier: z.number().min(1).max(5).default(1.5),
      standard_hours_per_day: z.number().min(1).max(24).default(8), working_days_per_month: z.number().min(1).max(31).default(26), source_note: z.string().trim().min(3).max(300),
      bands: z.array(z.object({ band_width: z.number().positive().nullish(), rate: z.number().min(0).max(100) })).min(1) }), req.body);
    b.bands.forEach((x, i) => { if (x.band_width == null && i !== b.bands.length - 1) throw bad('Only the last PAYE band can be open-ended ("and above").'); });
    const before = settingsOut();
    db.transaction(() => {
      db.prepare('UPDATE payroll_settings SET ssnit_employee_rate=?, ssnit_employer_rate=?, overtime_multiplier=?, standard_hours_per_day=?, working_days_per_month=?, source_note=?, updated_by=?, updated_at=CURRENT_TIMESTAMP WHERE id=1')
        .run(b.ssnit_employee_rate, b.ssnit_employer_rate, b.overtime_multiplier, b.standard_hours_per_day, b.working_days_per_month, b.source_note, req.user!.id);
      db.prepare('DELETE FROM paye_bands').run(); const ins = db.prepare('INSERT INTO paye_bands(seq,band_width,rate) VALUES(?,?,?)');
      b.bands.forEach((x, i) => ins.run(i + 1, x.band_width == null ? null : toMinor(x.band_width), x.rate));
      audit(db, ctxOf(req), 'UPDATE', 'payroll_settings', 1, { before, after: b });
    })();
    res.json(settingsOut());
  }));

  // ================= PAYROLL RUNS =================
  const runRow = (x: any) => ({ ...x, gross: fromMinor(x.gross), paye: fromMinor(x.paye), ssnit_employee: fromMinor(x.ssnit_employee), ssnit_employer: fromMinor(x.ssnit_employer), other_deductions: fromMinor(x.other_deductions), net: fromMinor(x.net) });
  const runSql = 'SELECT p.*, f.name farm_name, u.name created_by_name, a.name approved_by_name, (SELECT COUNT(*) FROM payslips s WHERE s.run_id=p.id) staff FROM payroll_runs p JOIN farms f ON f.id=p.farm_id JOIN users u ON u.id=p.created_by LEFT JOIN users a ON a.id=p.approved_by';
  const runOf = (req: Request) => { const x = db.prepare(`${runSql} WHERE p.id=?`).get(id(req)) as any; if (!x) throw notFound('Payroll run not found.'); assertFarm(req.user!, x.farm_id); return x; };
  /** Builds the payslips for a draft run from employees, attendance and pay items. */
  const calculate = (run: any) => {
    const st = settingsOut(); if (!st.ready) throw conflict('Enter the current PAYE bands and SSNIT rates in Payroll settings first. They are not pre-filled.', 'PAYROLL_NOT_CONFIGURED');
    const bands = db.prepare('SELECT band_width, rate FROM paye_bands ORDER BY seq').all() as any[];
    const start = run.period + '-01', end = monthEnd(run.period), calDays = dayCount(start, end);
    const emps = db.prepare("SELECT * FROM employees WHERE farm_id=? AND start_date<=? AND (end_date IS NULL OR end_date>=?) ORDER BY name").all(run.farm_id, end, start) as any[];
    if (!emps.length) throw bad('There are no employees on this farm for that month.');
    db.prepare('DELETE FROM payslips WHERE run_id=?').run(run.id);
    const ins = db.prepare(`INSERT INTO payslips(run_id,employee_id,days_worked,overtime_hours,basic,overtime,allowances,taxable_allowances,gross,ssnit_employee,taxable,paye,other_deductions,net,ssnit_employer,lines) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const tot = { gross: 0, paye: 0, ssnit_employee: 0, ssnit_employer: 0, other_deductions: 0, net: 0 };
    for (const e of emps) {
      const att = db.prepare(`SELECT COALESCE(SUM(status='PRESENT'),0) p, COALESCE(SUM(status='HALF_DAY'),0) h, COALESCE(SUM(status='ABSENT'),0) a, COALESCE(SUM(overtime_hours),0) ot FROM attendance WHERE employee_id=? AND work_date BETWEEN ? AND ?`).get(e.id, start, end) as any;
      let basic: number, days: number, hourly: number;
      if (e.pay_basis === 'DAILY') { days = att.p + att.h * 0.5; basic = Math.round(days * e.base_rate); hourly = e.base_rate / st.standard_hours_per_day; }
      else { const from = e.start_date > start ? e.start_date : start, to = e.end_date && e.end_date < end ? e.end_date : end; const share = dayCount(from, to) / calDays;
        const dayRate = e.base_rate / st.working_days_per_month; days = Math.max(0, round3(st.working_days_per_month * share - att.a - att.h * 0.5));
        basic = Math.max(0, Math.round(e.base_rate * share - (att.a + att.h * 0.5) * dayRate)); hourly = dayRate / st.standard_hours_per_day; }
      const overtime = Math.round(att.ot * hourly * st.overtime_multiplier);
      const items = db.prepare('SELECT * FROM employee_pay_items WHERE employee_id=? AND active=1').all(e.id) as any[];
      const allow = items.filter(i => i.kind === 'ALLOWANCE'), ded = items.filter(i => i.kind === 'DEDUCTION');
      const allowances = allow.reduce((a, i) => a + i.amount, 0), taxableAllow = allow.filter(i => i.taxable).reduce((a, i) => a + i.amount, 0);
      const gross = basic + overtime + allowances;
      const sse = e.ssnit_member ? Math.round(basic * st.ssnit_employee_rate / 100) : 0, ssr = e.ssnit_member ? Math.round(basic * st.ssnit_employer_rate / 100) : 0;
      const taxable = e.paye_applies ? Math.max(0, basic + overtime + taxableAllow - sse) : 0; const paye = e.paye_applies ? payeFor(taxable, bands) : 0;
      const other = ded.reduce((a, i) => a + i.amount, 0); const net = gross - sse - paye - other;
      if (net < 0) throw conflict(`${e.name}'s deductions (GH₵ ${fromMinor(sse + paye + other).toFixed(2)}) are more than their pay (GH₵ ${fromMinor(gross).toFixed(2)}). Reduce a deduction first.`, 'NEGATIVE_NET');
      const lines = [...allow.map(i => ({ kind: 'ALLOWANCE', name: i.name, amount: fromMinor(i.amount), taxable: !!i.taxable })), ...ded.map(i => ({ kind: 'DEDUCTION', name: i.name, amount: fromMinor(i.amount) }))];
      ins.run(run.id, e.id, days, att.ot, basic, overtime, allowances, taxableAllow, gross, sse, taxable, paye, other, net, ssr, JSON.stringify(lines));
      tot.gross += gross; tot.paye += paye; tot.ssnit_employee += sse; tot.ssnit_employer += ssr; tot.other_deductions += other; tot.net += net;
    }
    db.prepare('UPDATE payroll_runs SET gross=?, paye=?, ssnit_employee=?, ssnit_employer=?, other_deductions=?, net=? WHERE id=?').run(tot.gross, tot.paye, tot.ssnit_employee, tot.ssnit_employer, tot.other_deductions, tot.net, run.id);
  };
  r.get('/payroll/runs', requirePerm('payroll.read'), w((req, res) => res.json((db.prepare(`${runSql} WHERE ${farmSql(req.user!, 'p.farm_id')} ORDER BY p.period DESC, p.id DESC`).all() as any[]).map(runRow))));
  r.post('/payroll/runs', requirePerm('payroll.prepare'), w((req, res) => {
    const b = parse(z.object({ farm_id: z.number().int(), period, pay_date: dateStr }), req.body); assertFarm(req.user!, b.farm_id);
    if (b.period > today().slice(0, 7)) throw bad('Payroll cannot be prepared for a future month.');
    if (db.prepare("SELECT 1 FROM payroll_runs WHERE farm_id=? AND period=? AND status<>'CANCELLED'").get(b.farm_id, b.period)) throw conflict('There is already a payroll for this farm and month.', 'DUPLICATE_RUN');
    const out = db.transaction(() => { const no = nextSeq(db, 'payroll_run', 'PAY-RUN');
      const rid = Number(db.prepare('INSERT INTO payroll_runs(run_no,farm_id,period,pay_date,created_by) VALUES(?,?,?,?,?)').run(no, b.farm_id, b.period, b.pay_date, req.user!.id).lastInsertRowid);
      calculate(db.prepare('SELECT * FROM payroll_runs WHERE id=?').get(rid)); audit(db, ctxOf(req), 'CREATE', 'payroll_runs', rid, { farmId: b.farm_id, after: b });
      return runRow(db.prepare(`${runSql} WHERE p.id=?`).get(rid)); })();
    res.status(201).json(out);
  }));
  r.post('/payroll/runs/:id/recalculate', requirePerm('payroll.prepare'), w((req, res) => {
    const x = runOf(req); if (x.status !== 'DRAFT') throw conflict('Only a draft payroll can be recalculated.');
    db.transaction(() => { calculate(x); audit(db, ctxOf(req), 'RECALCULATE', 'payroll_runs', x.id, { farmId: x.farm_id }); })(); res.json(runRow(runOf(req)));
  }));
  r.get('/payroll/runs/:id', requirePerm('payroll.read'), w((req, res) => {
    const x = runOf(req);
    res.json({ ...runRow(x), payslips: (db.prepare('SELECT s.*, e.emp_no, e.name, e.job_title, e.pay_method, e.momo_number, e.ssnit_no, e.tin FROM payslips s JOIN employees e ON e.id=s.employee_id WHERE run_id=? ORDER BY e.name').all(x.id) as any[])
      .map(p => ({ ...p, lines: JSON.parse(p.lines), ...Object.fromEntries(['basic', 'overtime', 'allowances', 'taxable_allowances', 'gross', 'ssnit_employee', 'taxable', 'paye', 'other_deductions', 'net', 'ssnit_employer'].map(k => [k, fromMinor(p[k])])) })) });
  }));
  r.post('/payroll/runs/:id/approve', requirePerm('payroll.approve'), w((req, res) => {
    const x = runOf(req); if (x.status !== 'DRAFT') throw conflict('This payroll is not a draft.'); if (x.created_by === req.user!.id) throw forbidden('You cannot approve a payroll you prepared.');
    const out = db.transaction(() => {
      const byCc = db.prepare('SELECT e.cost_centre_id cc, SUM(s.gross) g, SUM(s.ssnit_employer) r FROM payslips s JOIN employees e ON e.id=s.employee_id WHERE s.run_id=? GROUP BY e.cost_centre_id').all(x.id) as any[];
      const f = x.farm_id; const lines: any[] = [];
      for (const c of byCc) { if (c.g > 0) lines.push({ account_code: '5300', debit: c.g, farm_id: f, cost_centre_id: c.cc ?? undefined }); if (c.r > 0) lines.push({ account_code: '5310', debit: c.r, farm_id: f, cost_centre_id: c.cc ?? undefined }); }
      if (x.paye) lines.push({ account_code: '2310', credit: x.paye, farm_id: f }); if (x.ssnit_employee + x.ssnit_employer) lines.push({ account_code: '2320', credit: x.ssnit_employee + x.ssnit_employer, farm_id: f });
      if (x.other_deductions) lines.push({ account_code: '2340', credit: x.other_deductions, farm_id: f }); if (x.net) lines.push({ account_code: '2330', credit: x.net, farm_id: f });
      if (!lines.length) throw bad('This payroll has nothing to post.');
      const jid = postNew(db, { date: monthEnd(x.period), description: `Payroll ${x.run_no} — ${x.farm_name}, ${x.period}`, source_type: 'PAYROLL', farm_id: f, reference: x.run_no, user_id: req.user!.id, lines });
      db.prepare("UPDATE payroll_runs SET status='APPROVED', approved_by=?, approved_at=CURRENT_TIMESTAMP, journal_id=? WHERE id=?").run(req.user!.id, jid, x.id);
      audit(db, ctxOf(req), 'APPROVE', 'payroll_runs', x.id, { farmId: f, after: { journal_id: jid } }); return { journal_id: jid };
    })();
    res.json(out);
  }));
  r.post('/payroll/runs/:id/cancel', requirePerm('payroll.prepare'), w((req, res) => {
    const x = runOf(req); if (x.status !== 'DRAFT') throw conflict('Only a draft payroll can be cancelled. Reverse an approved one through Journals.');
    db.prepare("UPDATE payroll_runs SET status='CANCELLED' WHERE id=?").run(x.id); audit(db, ctxOf(req), 'CANCEL', 'payroll_runs', x.id, { farmId: x.farm_id }); res.json({ ok: true });
  }));
  r.post('/payroll/runs/:id/pay', requirePerm('payroll.pay'), w((req, res) => {
    const x = runOf(req); if (x.status !== 'APPROVED') throw conflict(x.status === 'PAID' ? 'This payroll has already been paid.' : 'Approve the payroll before paying staff.');
    const b = parse(z.object({ pay_date: dateStr, account_code: z.enum(['1000', '1010', '1020']), reference: s(80) }), req.body);
    const out = db.transaction(() => {
      const jid = postNew(db, { date: b.pay_date, description: `Net wages paid — ${x.run_no}${b.reference ? ' (' + b.reference + ')' : ''}`, source_type: 'PAYROLL_PAYMENT', farm_id: x.farm_id, reference: x.run_no, user_id: req.user!.id,
        lines: [{ account_code: '2330', debit: x.net, farm_id: x.farm_id }, { account_code: b.account_code, credit: x.net, farm_id: x.farm_id }] });
      db.prepare("UPDATE payroll_runs SET status='PAID', pay_journal_id=?, pay_account_code=? WHERE id=?").run(jid, b.account_code, x.id);
      audit(db, ctxOf(req), 'PAY', 'payroll_runs', x.id, { farmId: x.farm_id, after: b }); return { journal_id: jid };
    })();
    res.json(out);
  }));
  const owing = (farmId: number, code: string) => -(db.prepare(`SELECT COALESCE(SUM(jl.debit)-SUM(jl.credit),0) b FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id JOIN journals j ON j.id=jl.journal_id WHERE a.code=? AND jl.farm_id=? AND j.status IN ('POSTED','REVERSED')`).get(code, farmId) as any).b as number;
  r.get('/payroll/statutory', requirePerm('payroll.read'), w((req, res) => {
    const farms = db.prepare(`SELECT id, name FROM farms WHERE ${farmSql(req.user!, 'id')} ORDER BY id`).all() as any[];
    res.json({ owing: farms.map(f => ({ farm_id: f.id, farm_name: f.name, paye: fromMinor(owing(f.id, '2310')), ssnit: fromMinor(owing(f.id, '2320')), other: fromMinor(owing(f.id, '2340')), net_wages: fromMinor(owing(f.id, '2330')) })),
      remittances: (db.prepare(`SELECT r.*, f.name farm_name FROM statutory_remittances r JOIN farms f ON f.id=r.farm_id WHERE ${farmSql(req.user!, 'r.farm_id')} ORDER BY r.id DESC LIMIT 200`).all() as any[]).map(x => ({ ...x, amount: fromMinor(x.amount) })) });
  }));
  r.post('/payroll/remit', requirePerm('payroll.pay'), w((req, res) => {
    const b = parse(z.object({ kind: z.enum(['PAYE', 'SSNIT', 'OTHER']), farm_id: z.number().int(), remit_date: dateStr, amount: z.number().positive(), account_code: z.enum(['1000', '1010', '1020']), reference: s(80) }), req.body);
    assertFarm(req.user!, b.farm_id); const code = b.kind === 'PAYE' ? '2310' : b.kind === 'SSNIT' ? '2320' : '2340'; const amt = toMinor(b.amount); const due = owing(b.farm_id, code);
    if (amt > due) throw conflict(`Only GH₵ ${fromMinor(due).toFixed(2)} of ${b.kind} is owed for this farm.`, 'OVERPAYMENT');
    const out = db.transaction(() => { const no = nextSeq(db, 'statutory_remittance', 'REM');
      const jid = postNew(db, { date: b.remit_date, description: `${b.kind} remitted${b.reference ? ' (' + b.reference + ')' : ''}`, source_type: 'PAYROLL_REMITTANCE', farm_id: b.farm_id, reference: no, user_id: req.user!.id,
        lines: [{ account_code: code, debit: amt, farm_id: b.farm_id }, { account_code: b.account_code, credit: amt, farm_id: b.farm_id }] });
      const x = Number(db.prepare('INSERT INTO statutory_remittances(remit_no,kind,farm_id,remit_date,amount,account_code,reference,journal_id,created_by) VALUES(?,?,?,?,?,?,?,?,?)').run(no, b.kind, b.farm_id, b.remit_date, amt, b.account_code, b.reference, jid, req.user!.id).lastInsertRowid);
      audit(db, ctxOf(req), 'CREATE', 'statutory_remittances', x, { farmId: b.farm_id, after: b }); return { id: x, remit_no: no }; })();
    res.status(201).json(out);
  }));
  return r;
}
