-- Migration 006: people and payroll (Release 10), equipment (Release 11), quality (Release 12).
-- Payroll: a run is prepared from employees, attendance and pay items, approved by someone else, which posts
--   Dr 5300 wages + Dr 5310 employer SSNIT / Cr 2310 PAYE, Cr 2320 SSNIT, Cr 2340 other deductions, Cr 2330 net wages payable.
--   Paying staff clears 2330; remitting to GRA / SSNIT clears 2310 / 2320.
-- Statutory rates are NOT pre-filled: the company enters the current PAYE bands and SSNIT rates, and a run is refused until it does.
-- Equipment: asset register, preventive maintenance plans, work orders (parts from stock, outside costs),
--   fuel from the diesel store, and straight-line depreciation (Dr 5600, Cr 1490) once per month.
-- Quality: checklists, inspections, non-conformance reports (NCRs) with corrective action, verified closure.

INSERT OR IGNORE INTO accounts(code,name,type,subtype,is_system) VALUES('2310','PAYE Payable','LIABILITY','PAYROLL',1);
INSERT OR IGNORE INTO accounts(code,name,type,subtype,is_system) VALUES('2320','SSNIT and Pension Payable','LIABILITY','PAYROLL',1);
INSERT OR IGNORE INTO accounts(code,name,type,subtype,is_system) VALUES('2330','Net Wages Payable','LIABILITY','PAYROLL',1);
INSERT OR IGNORE INTO accounts(code,name,type,subtype,is_system) VALUES('2340','Other Payroll Deductions Payable','LIABILITY','PAYROLL',1);
INSERT OR IGNORE INTO accounts(code,name,type,is_system) VALUES('5310','Employer SSNIT and Pension','EXPENSE',1);

-- ---------- people ----------
CREATE TABLE employees(
  id INTEGER PRIMARY KEY,
  emp_no TEXT NOT NULL UNIQUE,
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  name TEXT NOT NULL,
  phone TEXT, momo_number TEXT, email TEXT,
  job_title TEXT, department TEXT,
  employment_type TEXT NOT NULL DEFAULT 'PERMANENT' CHECK(employment_type IN ('PERMANENT','CONTRACT','CASUAL')),
  pay_basis TEXT NOT NULL DEFAULT 'MONTHLY' CHECK(pay_basis IN ('MONTHLY','DAILY')),
  base_rate INTEGER NOT NULL DEFAULT 0 CHECK(base_rate >= 0),
  ssnit_member INTEGER NOT NULL DEFAULT 1,
  paye_applies INTEGER NOT NULL DEFAULT 1,
  ssnit_no TEXT, tin TEXT,
  pay_method TEXT NOT NULL DEFAULT 'MOBILE_MONEY' CHECK(pay_method IN ('CASH','BANK','MOBILE_MONEY')),
  bank_details TEXT,
  cost_centre_id INTEGER REFERENCES cost_centres(id),
  start_date TEXT NOT NULL, end_date TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','LEFT')),
  leave_days_per_year REAL NOT NULL DEFAULT 15,
  emergency_contact TEXT, notes TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE attendance(
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  work_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('PRESENT','HALF_DAY','ABSENT','LEAVE','SICK','OFF')),
  hours REAL, overtime_hours REAL NOT NULL DEFAULT 0,
  note TEXT, user_id INTEGER REFERENCES users(id),
  UNIQUE(employee_id, work_date)
);
CREATE TABLE leave_requests(
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  leave_type TEXT NOT NULL CHECK(leave_type IN ('ANNUAL','SICK','MATERNITY','PATERNITY','COMPASSIONATE','UNPAID','OTHER')),
  from_date TEXT NOT NULL, to_date TEXT NOT NULL, days REAL NOT NULL CHECK(days > 0),
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','APPROVED','REJECTED','CANCELLED')),
  requested_by INTEGER REFERENCES users(id), decided_by INTEGER REFERENCES users(id), decided_at TEXT, decision_note TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE employee_pay_items(
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  kind TEXT NOT NULL CHECK(kind IN ('ALLOWANCE','DEDUCTION')),
  name TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount >= 0),
  taxable INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1
);

-- ---------- payroll ----------
CREATE TABLE payroll_settings(
  id INTEGER PRIMARY KEY CHECK(id = 1),
  ssnit_employee_rate REAL,          -- percent of basic, e.g. entered by the company
  ssnit_employer_rate REAL,          -- percent of basic
  overtime_multiplier REAL NOT NULL DEFAULT 1.5,
  standard_hours_per_day REAL NOT NULL DEFAULT 8,
  working_days_per_month REAL NOT NULL DEFAULT 26,
  source_note TEXT,                  -- where the rates came from (e.g. GRA notice and date)
  updated_by INTEGER REFERENCES users(id), updated_at TEXT
);
INSERT OR IGNORE INTO payroll_settings(id) VALUES(1);
CREATE TABLE paye_bands(
  id INTEGER PRIMARY KEY,
  seq INTEGER NOT NULL,
  band_width INTEGER,                -- monthly width of this band in pesewas; NULL = everything above
  rate REAL NOT NULL CHECK(rate >= 0 AND rate <= 100)
);
CREATE TABLE payroll_runs(
  id INTEGER PRIMARY KEY,
  run_no TEXT NOT NULL UNIQUE,
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  period TEXT NOT NULL,              -- YYYY-MM
  pay_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','APPROVED','PAID','CANCELLED')),
  gross INTEGER NOT NULL DEFAULT 0, paye INTEGER NOT NULL DEFAULT 0, ssnit_employee INTEGER NOT NULL DEFAULT 0, ssnit_employer INTEGER NOT NULL DEFAULT 0,
  other_deductions INTEGER NOT NULL DEFAULT 0, net INTEGER NOT NULL DEFAULT 0,
  journal_id INTEGER REFERENCES journals(id), pay_journal_id INTEGER REFERENCES journals(id), pay_account_code TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id), approved_by INTEGER REFERENCES users(id), approved_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX ux_payroll_period ON payroll_runs(farm_id, period) WHERE status <> 'CANCELLED';
CREATE TABLE payslips(
  id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL REFERENCES payroll_runs(id),
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  days_worked REAL NOT NULL DEFAULT 0, overtime_hours REAL NOT NULL DEFAULT 0,
  basic INTEGER NOT NULL, overtime INTEGER NOT NULL DEFAULT 0, allowances INTEGER NOT NULL DEFAULT 0, taxable_allowances INTEGER NOT NULL DEFAULT 0,
  gross INTEGER NOT NULL, ssnit_employee INTEGER NOT NULL DEFAULT 0, taxable INTEGER NOT NULL DEFAULT 0, paye INTEGER NOT NULL DEFAULT 0,
  other_deductions INTEGER NOT NULL DEFAULT 0, net INTEGER NOT NULL, ssnit_employer INTEGER NOT NULL DEFAULT 0,
  lines TEXT NOT NULL DEFAULT '[]',
  UNIQUE(run_id, employee_id)
);
CREATE TABLE statutory_remittances(
  id INTEGER PRIMARY KEY,
  remit_no TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK(kind IN ('PAYE','SSNIT','OTHER')),
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  remit_date TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount > 0),
  account_code TEXT NOT NULL, reference TEXT, journal_id INTEGER REFERENCES journals(id),
  created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ---------- equipment ----------
CREATE TABLE assets(
  id INTEGER PRIMARY KEY,
  asset_no TEXT NOT NULL UNIQUE,
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK(category IN ('TRACTOR','VEHICLE','IMPLEMENT','PUMP','GENERATOR','BUILDING','IRRIGATION','PROCESSING','OTHER')),
  make TEXT, model TEXT, serial_no TEXT, registration_no TEXT,
  location_id INTEGER REFERENCES locations(id),
  purchase_date TEXT, cost INTEGER NOT NULL DEFAULT 0, residual_value INTEGER NOT NULL DEFAULT 0, useful_life_months INTEGER,
  asset_account_code TEXT NOT NULL DEFAULT '1400',
  accumulated_depreciation INTEGER NOT NULL DEFAULT 0,
  meter_unit TEXT NOT NULL DEFAULT 'NONE' CHECK(meter_unit IN ('NONE','HOURS','KM')),
  meter_reading REAL NOT NULL DEFAULT 0,
  condition TEXT NOT NULL DEFAULT 'GOOD' CHECK(condition IN ('GOOD','FAIR','POOR')),
  status TEXT NOT NULL DEFAULT 'IN_SERVICE' CHECK(status IN ('IN_SERVICE','UNDER_REPAIR','IDLE','DISPOSED')),
  disposed_date TEXT, notes TEXT,
  created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE maintenance_plans(
  id INTEGER PRIMARY KEY,
  asset_id INTEGER NOT NULL REFERENCES assets(id),
  task TEXT NOT NULL,
  every_days INTEGER, every_meter REAL,
  last_done_date TEXT, last_done_meter REAL,
  active INTEGER NOT NULL DEFAULT 1,
  CHECK(every_days IS NOT NULL OR every_meter IS NOT NULL)
);
CREATE TABLE work_orders(
  id INTEGER PRIMARY KEY,
  wo_no TEXT NOT NULL UNIQUE,
  asset_id INTEGER NOT NULL REFERENCES assets(id),
  plan_id INTEGER REFERENCES maintenance_plans(id),
  type TEXT NOT NULL CHECK(type IN ('PREVENTIVE','BREAKDOWN','INSPECTION')),
  reported_date TEXT NOT NULL, description TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'NORMAL' CHECK(priority IN ('LOW','NORMAL','HIGH','URGENT')),
  assigned_to TEXT,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','IN_PROGRESS','DONE','CANCELLED')),
  completed_date TEXT, work_done TEXT, meter_at_completion REAL, downtime_hours REAL,
  parts_cost INTEGER NOT NULL DEFAULT 0, outside_cost INTEGER NOT NULL DEFAULT 0,
  outside_journal_id INTEGER REFERENCES journals(id),
  created_by INTEGER REFERENCES users(id), completed_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE fuel_logs(
  id INTEGER PRIMARY KEY,
  asset_id INTEGER NOT NULL REFERENCES assets(id),
  log_date TEXT NOT NULL, litres REAL NOT NULL CHECK(litres > 0), meter_reading REAL,
  value INTEGER NOT NULL DEFAULT 0, operator TEXT,
  user_id INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE depreciation_runs(
  id INTEGER PRIMARY KEY,
  period TEXT NOT NULL UNIQUE,
  amount INTEGER NOT NULL, journal_id INTEGER REFERENCES journals(id),
  created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE depreciation_lines(
  run_id INTEGER NOT NULL REFERENCES depreciation_runs(id),
  asset_id INTEGER NOT NULL REFERENCES assets(id),
  amount INTEGER NOT NULL,
  PRIMARY KEY(run_id, asset_id)
);

-- ---------- quality ----------
CREATE TABLE qa_checklists(
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  area TEXT NOT NULL CHECK(area IN ('CROP','POULTRY','LIVESTOCK','STORE','PACKHOUSE','BIOSECURITY','EQUIPMENT','OTHER')),
  items TEXT NOT NULL,               -- JSON array of questions
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE qa_inspections(
  id INTEGER PRIMARY KEY,
  insp_no TEXT NOT NULL UNIQUE,
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  checklist_id INTEGER REFERENCES qa_checklists(id),
  area TEXT NOT NULL,
  subject TEXT,
  insp_date TEXT NOT NULL,
  answers TEXT NOT NULL,             -- JSON [{q, ok, note}]
  score REAL NOT NULL, result TEXT NOT NULL CHECK(result IN ('PASS','FAIL')),
  notes TEXT, inspector_id INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE qa_ncrs(
  id INTEGER PRIMARY KEY,
  ncr_no TEXT NOT NULL UNIQUE,
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  inspection_id INTEGER REFERENCES qa_inspections(id),
  raised_date TEXT NOT NULL,
  area TEXT NOT NULL,
  description TEXT NOT NULL,
  severity TEXT NOT NULL CHECK(severity IN ('MINOR','MAJOR','CRITICAL')),
  owner TEXT, due_date TEXT,
  root_cause TEXT, corrective_action TEXT, action_date TEXT, action_by INTEGER REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','ACTION_TAKEN','CLOSED')),
  raised_by INTEGER REFERENCES users(id), closed_by INTEGER REFERENCES users(id), closed_at TEXT, verification_note TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT OR IGNORE INTO qa_checklists(name,area,items) VALUES
 ('Poultry house daily biosecurity','BIOSECURITY','["Footbath at entrance filled and changed today","Visitors logged and wearing house boots","Dead birds removed and disposed of correctly","Feeders and drinkers clean","No wild birds or rodents seen inside","Litter dry, no caking"]'),
 ('Store hygiene and stock condition','STORE','["Floor clean and dry, pallets off the ground","Chemicals stored apart from feed and food","No pests or droppings seen","First-expiry-first-out followed","Expired items labelled and separated","Temperature-sensitive vaccines in the fridge (2-8 C)"]'),
 ('Egg grading and packing','PACKHOUSE','["Packing area clean","Cracked and dirty eggs removed","Crates labelled with date and flock","Eggs kept out of direct sun"]'),
 ('Pre-harvest crop check','CROP','["Spray withholding period passed for last agrochemical","Moisture checked before storage","Bags and tarpaulins clean","Harvest equipment cleaned"]');

-- ---------- permissions for existing system roles ----------
INSERT OR IGNORE INTO role_permissions(role_id, permission)
  SELECT r.id, p.perm FROM roles r JOIN (
    SELECT 'Managing Director' role, 'hr.read' perm UNION ALL SELECT 'Managing Director','hr.write' UNION ALL SELECT 'Managing Director','hr.approve'
    UNION ALL SELECT 'Managing Director','payroll.read' UNION ALL SELECT 'Managing Director','payroll.prepare' UNION ALL SELECT 'Managing Director','payroll.approve' UNION ALL SELECT 'Managing Director','payroll.pay'
    UNION ALL SELECT 'Managing Director','payroll.settings'
    UNION ALL SELECT 'Managing Director','equipment.read' UNION ALL SELECT 'Managing Director','equipment.write' UNION ALL SELECT 'Managing Director','equipment.depreciate'
    UNION ALL SELECT 'Managing Director','quality.read' UNION ALL SELECT 'Managing Director','quality.write' UNION ALL SELECT 'Managing Director','quality.close'
    UNION ALL SELECT 'Group Farm Manager','hr.read' UNION ALL SELECT 'Group Farm Manager','hr.approve' UNION ALL SELECT 'Group Farm Manager','payroll.read' UNION ALL SELECT 'Group Farm Manager','payroll.approve'
    UNION ALL SELECT 'Group Farm Manager','equipment.read' UNION ALL SELECT 'Group Farm Manager','equipment.write' UNION ALL SELECT 'Group Farm Manager','quality.read' UNION ALL SELECT 'Group Farm Manager','quality.write' UNION ALL SELECT 'Group Farm Manager','quality.close'
    UNION ALL SELECT 'Farm Manager','hr.read' UNION ALL SELECT 'Farm Manager','hr.write' UNION ALL SELECT 'Farm Manager','hr.approve'
    UNION ALL SELECT 'Farm Manager','equipment.read' UNION ALL SELECT 'Farm Manager','equipment.write' UNION ALL SELECT 'Farm Manager','quality.read' UNION ALL SELECT 'Farm Manager','quality.write'
    UNION ALL SELECT 'Accountant','hr.read' UNION ALL SELECT 'Accountant','payroll.read' UNION ALL SELECT 'Accountant','payroll.prepare' UNION ALL SELECT 'Accountant','payroll.pay' UNION ALL SELECT 'Accountant','payroll.settings'
    UNION ALL SELECT 'Accountant','equipment.read' UNION ALL SELECT 'Accountant','equipment.depreciate'
    UNION ALL SELECT 'HR Officer','hr.read' UNION ALL SELECT 'HR Officer','hr.write' UNION ALL SELECT 'HR Officer','payroll.read' UNION ALL SELECT 'HR Officer','payroll.prepare'
    UNION ALL SELECT 'Equipment Officer','equipment.read' UNION ALL SELECT 'Equipment Officer','equipment.write'
    UNION ALL SELECT 'Quality Assurance Officer','quality.read' UNION ALL SELECT 'Quality Assurance Officer','quality.write' UNION ALL SELECT 'Quality Assurance Officer','quality.close'
    UNION ALL SELECT 'Crop Supervisor','quality.read' UNION ALL SELECT 'Crop Supervisor','quality.write'
    UNION ALL SELECT 'Poultry Supervisor','quality.read' UNION ALL SELECT 'Poultry Supervisor','quality.write'
    UNION ALL SELECT 'Livestock Supervisor','quality.read' UNION ALL SELECT 'Livestock Supervisor','quality.write'
    UNION ALL SELECT 'Veterinary Officer','quality.read' UNION ALL SELECT 'Veterinary Officer','quality.write'
    UNION ALL SELECT 'Auditor','hr.read' UNION ALL SELECT 'Auditor','payroll.read' UNION ALL SELECT 'Auditor','equipment.read' UNION ALL SELECT 'Auditor','quality.read'
    UNION ALL SELECT 'Read Only (legacy v2)','equipment.read' UNION ALL SELECT 'Read Only (legacy v2)','quality.read'
  ) p ON p.role = r.name AND r.is_system = 1;
