-- Migration 007: weather and water (Release 13), reports (Release 15), AI assistant (Release 16), field app (Release 17).
-- Weather: manual rain-gauge readings always work; a forecast provider (Open-Meteo) can be switched on by an administrator.
-- AI: the provider and key come from server environment variables only (never stored in the database); every question is logged.
-- Field app: offline captures are replayed with an Idempotency-Key so a phone that resends never creates duplicates.

CREATE TABLE weather_settings(
  id INTEGER PRIMARY KEY CHECK(id = 1),
  provider TEXT CHECK(provider IS NULL OR provider IN ('OPEN_METEO')),
  enabled INTEGER NOT NULL DEFAULT 0,
  spray_wind_limit_kmh REAL NOT NULL DEFAULT 15,
  spray_rain_limit_mm REAL NOT NULL DEFAULT 2,
  updated_by INTEGER REFERENCES users(id), updated_at TEXT
);
INSERT OR IGNORE INTO weather_settings(id) VALUES(1);
CREATE TABLE weather_readings(
  id INTEGER PRIMARY KEY,
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  reading_date TEXT NOT NULL,
  rain_mm REAL CHECK(rain_mm IS NULL OR rain_mm >= 0),
  temp_min REAL, temp_max REAL,
  humidity_pct REAL CHECK(humidity_pct IS NULL OR (humidity_pct >= 0 AND humidity_pct <= 100)),
  wind_kmh REAL CHECK(wind_kmh IS NULL OR wind_kmh >= 0),
  source TEXT NOT NULL CHECK(source IN ('MANUAL','PROVIDER')),
  notes TEXT, user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(farm_id, reading_date, source)
);
CREATE TABLE weather_forecasts(
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  forecast_date TEXT NOT NULL,
  rain_mm REAL, rain_prob REAL, temp_min REAL, temp_max REAL, wind_kmh REAL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY(farm_id, forecast_date)
);
CREATE TABLE water_sources(
  id INTEGER PRIMARY KEY,
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('BOREHOLE','DAM','RIVER','MAINS','RAINWATER','WELL','OTHER')),
  capacity_m3 REAL, has_meter INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1, notes TEXT
);
CREATE TABLE water_readings(
  id INTEGER PRIMARY KEY,
  source_id INTEGER NOT NULL REFERENCES water_sources(id),
  reading_date TEXT NOT NULL,
  meter_m3 REAL, level_pct REAL CHECK(level_pct IS NULL OR (level_pct >= 0 AND level_pct <= 100)),
  notes TEXT, user_id INTEGER REFERENCES users(id),
  UNIQUE(source_id, reading_date)
);
CREATE TABLE irrigation_events(
  id INTEGER PRIMARY KEY,
  field_id INTEGER NOT NULL REFERENCES fields(id),
  cycle_id INTEGER REFERENCES crop_cycles(id),
  source_id INTEGER REFERENCES water_sources(id),
  event_date TEXT NOT NULL,
  hours REAL CHECK(hours IS NULL OR hours >= 0),
  volume_m3 REAL CHECK(volume_m3 IS NULL OR volume_m3 >= 0),
  method TEXT NOT NULL CHECK(method IN ('DRIP','SPRINKLER','FURROW','HOSE','CAN','OTHER')),
  notes TEXT, user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE soil_tests(
  id INTEGER PRIMARY KEY,
  field_id INTEGER NOT NULL REFERENCES fields(id),
  sample_date TEXT NOT NULL,
  ph REAL CHECK(ph IS NULL OR (ph >= 0 AND ph <= 14)),
  organic_matter_pct REAL, nitrogen_pct REAL, phosphorus_ppm REAL, potassium_ppm REAL, ec_ds_m REAL,
  lab TEXT, notes TEXT, user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ---------- finance: budgets and bank reconciliation (rest of Release 9; fixed assets live in Equipment) ----------
CREATE TABLE budgets(
  id INTEGER PRIMARY KEY,
  year INTEGER NOT NULL,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  farm_id INTEGER REFERENCES farms(id),            -- NULL = whole company
  month INTEGER NOT NULL CHECK(month BETWEEN 1 AND 12),
  amount INTEGER NOT NULL CHECK(amount >= 0),
  updated_by INTEGER REFERENCES users(id), updated_at TEXT
);
CREATE UNIQUE INDEX ux_budget ON budgets(year, account_id, COALESCE(farm_id, 0), month);
CREATE TABLE bank_statements(
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  statement_date TEXT NOT NULL,
  closing_balance INTEGER NOT NULL,                -- per the bank / mobile money statement, minor units
  reference TEXT,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','RECONCILED')),
  created_by INTEGER REFERENCES users(id), reconciled_by INTEGER REFERENCES users(id), reconciled_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE bank_clearings(
  journal_line_id INTEGER PRIMARY KEY REFERENCES journal_lines(id),
  statement_id INTEGER NOT NULL REFERENCES bank_statements(id)
);

-- GPS from the field app
ALTER TABLE fields ADD COLUMN boundary TEXT;          -- JSON [[lat,lng],...]
ALTER TABLE fields ADD COLUMN gps_area_ha REAL;
ALTER TABLE crop_activities ADD COLUMN latitude REAL;
ALTER TABLE crop_activities ADD COLUMN longitude REAL;
ALTER TABLE crop_activities ADD COLUMN gps_accuracy_m REAL;

CREATE TABLE idempotency_keys(
  user_id INTEGER NOT NULL REFERENCES users(id),
  key TEXT NOT NULL,
  method TEXT NOT NULL, path TEXT NOT NULL,
  status INTEGER NOT NULL, body TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(user_id, key)
);
CREATE TABLE ai_log(
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  question TEXT NOT NULL, answer TEXT,
  provider TEXT, model TEXT, ok INTEGER NOT NULL DEFAULT 1, error TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT OR IGNORE INTO role_permissions(role_id, permission)
  SELECT r.id, p.perm FROM roles r JOIN (
    SELECT 'Managing Director' role, 'accounting.budget' perm UNION ALL SELECT 'Managing Director','accounting.reconcile' UNION ALL SELECT 'Accountant','accounting.budget' UNION ALL SELECT 'Accountant','accounting.reconcile'
    UNION ALL SELECT 'Managing Director','weather.read' UNION ALL SELECT 'Managing Director','weather.write' UNION ALL SELECT 'Managing Director','ai.use'
    UNION ALL SELECT 'Group Farm Manager','weather.read' UNION ALL SELECT 'Group Farm Manager','weather.write' UNION ALL SELECT 'Group Farm Manager','ai.use'
    UNION ALL SELECT 'Farm Manager','weather.read' UNION ALL SELECT 'Farm Manager','weather.write' UNION ALL SELECT 'Farm Manager','ai.use'
    UNION ALL SELECT 'Accountant','ai.use'
    UNION ALL SELECT 'Crop Supervisor','weather.read' UNION ALL SELECT 'Crop Supervisor','weather.write'
    UNION ALL SELECT 'Poultry Supervisor','weather.read' UNION ALL SELECT 'Livestock Supervisor','weather.read'
    UNION ALL SELECT 'Field Worker','weather.read' UNION ALL SELECT 'Field Worker','weather.write'
    UNION ALL SELECT 'Auditor','weather.read' UNION ALL SELECT 'Read Only (legacy v2)','weather.read'
  ) p ON p.role = r.name AND r.is_system = 1;
