-- KAYRON FARMS ERP v3.0 - Migration 001: core organisation, security, audit
CREATE TABLE company(
  id INTEGER PRIMARY KEY CHECK(id=1),
  name TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'GHS',
  tin TEXT, address TEXT, phone TEXT, email TEXT,
  valuation_method TEXT NOT NULL DEFAULT 'FIFO' CHECK(valuation_method IN ('FIFO','WAC')),
  adjustment_approval_threshold INTEGER NOT NULL DEFAULT 50000, -- minor units (pesewas)
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE farms(
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  enterprise_types TEXT NOT NULL DEFAULT 'CROP,POULTRY,LIVESTOCK',
  location TEXT, latitude REAL, longitude REAL, area_hectares REAL,
  manager_user_id INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE locations(
  id INTEGER PRIMARY KEY,
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  type TEXT NOT NULL CHECK(type IN ('WAREHOUSE','STORE','OFFICE','POULTRY_HOUSE','LIVESTOCK_SECTION','LAND_PLOT')),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  latitude REAL, longitude REAL, area_hectares REAL,
  active INTEGER NOT NULL DEFAULT 1,
  UNIQUE(farm_id, code)
);
CREATE TABLE departments(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE roles(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, description TEXT,
  is_system INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE role_permissions(
  role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission TEXT NOT NULL,
  PRIMARY KEY(role_id, permission)
);
CREATE TABLE users(
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role_id INTEGER NOT NULL REFERENCES roles(id),
  all_farms INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 1,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  mfa_secret TEXT,
  mfa_enabled INTEGER NOT NULL DEFAULT 0,
  last_login_at TEXT,
  legacy_v2_id INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE user_farms(
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  PRIMARY KEY(user_id, farm_id)
);
CREATE TABLE sessions(
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  ip TEXT, user_agent TEXT
);
CREATE TABLE login_events(
  id INTEGER PRIMARY KEY, ts TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  username TEXT, user_id INTEGER, success INTEGER NOT NULL, reason TEXT, ip TEXT
);
CREATE TABLE audit_log(
  id INTEGER PRIMARY KEY,
  ts TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  user_id INTEGER, username TEXT,
  action TEXT NOT NULL, entity TEXT, entity_id TEXT, farm_id INTEGER,
  before_json TEXT, after_json TEXT, ip TEXT
);
CREATE TRIGGER trg_audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT,'audit_log is append-only'); END;
CREATE TRIGGER trg_audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT,'audit_log is append-only'); END;
CREATE TABLE sequences(name TEXT PRIMARY KEY, next INTEGER NOT NULL);
CREATE TABLE approvals(
  id INTEGER PRIMARY KEY,
  entity TEXT NOT NULL, entity_id INTEGER NOT NULL, farm_id INTEGER,
  requested_by INTEGER NOT NULL REFERENCES users(id),
  requested_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  approver_id INTEGER REFERENCES users(id),
  decision TEXT NOT NULL DEFAULT 'PENDING' CHECK(decision IN ('PENDING','APPROVED','REJECTED')),
  decided_at TEXT, reason TEXT
);
CREATE TABLE integrations(
  key TEXT PRIMARY KEY, label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'UNCONFIGURED' CHECK(status IN ('UNCONFIGURED','CONFIGURED','TESTED')),
  notes TEXT, updated_at TEXT
);
