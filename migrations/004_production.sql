-- Migration 004: production modules — crops (Release 2), poultry (Release 3), livestock (Release 4), animal health (Release 5).
-- Stock used by production is issued through the inventory engine (stock_movements.related_activity holds the link key,
-- e.g. 'CROP:CC-000001'), so cost of inputs always comes from the real stock ledger and is never typed twice.

-- ---------- crops ----------
CREATE TABLE crops(
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  variety TEXT,
  category TEXT NOT NULL DEFAULT 'GRAIN' CHECK(category IN ('GRAIN','LEGUME','VEGETABLE','FRUIT','TUBER','CASH_CROP','FODDER','OTHER')),
  harvest_unit TEXT NOT NULL DEFAULT 'kg',
  days_to_maturity INTEGER CHECK(days_to_maturity IS NULL OR days_to_maturity > 0),
  active INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  UNIQUE(name, variety)
);
CREATE TABLE fields(
  id INTEGER PRIMARY KEY,
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  area_hectares REAL NOT NULL CHECK(area_hectares > 0),
  soil_type TEXT, irrigation TEXT,
  latitude REAL, longitude REAL,
  active INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  UNIQUE(farm_id, code)
);
CREATE TABLE crop_cycles(
  id INTEGER PRIMARY KEY,
  cycle_no TEXT NOT NULL UNIQUE,
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  field_id INTEGER NOT NULL REFERENCES fields(id),
  crop_id INTEGER NOT NULL REFERENCES crops(id),
  season TEXT,
  area_hectares REAL NOT NULL CHECK(area_hectares > 0),
  planting_date TEXT,
  expected_harvest_date TEXT,
  target_yield_per_ha REAL CHECK(target_yield_per_ha IS NULL OR target_yield_per_ha >= 0),
  status TEXT NOT NULL DEFAULT 'PLANNED' CHECK(status IN ('PLANNED','ACTIVE','HARVESTING','CLOSED','FAILED')),
  closed_date TEXT,
  notes TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_cycles_farm ON crop_cycles(farm_id, status);
CREATE TABLE crop_activities(
  id INTEGER PRIMARY KEY,
  cycle_id INTEGER NOT NULL REFERENCES crop_cycles(id),
  activity_date TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('LAND_PREPARATION','PLANTING','GERMINATION_CHECK','FERTILISING','SPRAYING','WEEDING','IRRIGATION','SCOUTING','INSPECTION','OTHER')),
  description TEXT NOT NULL,
  labour_hours REAL NOT NULL DEFAULT 0 CHECK(labour_hours >= 0),
  other_cost INTEGER NOT NULL DEFAULT 0 CHECK(other_cost >= 0),
  findings TEXT,
  user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE crop_harvests(
  id INTEGER PRIMARY KEY,
  cycle_id INTEGER NOT NULL REFERENCES crop_cycles(id),
  harvest_date TEXT NOT NULL,
  qty REAL NOT NULL CHECK(qty > 0),
  grade TEXT,
  moisture_pct REAL CHECK(moisture_pct IS NULL OR (moisture_pct >= 0 AND moisture_pct <= 100)),
  item_id INTEGER REFERENCES items(id),
  warehouse_id INTEGER REFERENCES locations(id),
  movement_id INTEGER REFERENCES stock_movements(id),
  notes TEXT,
  user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ---------- poultry ----------
CREATE TABLE flocks(
  id INTEGER PRIMARY KEY,
  flock_no TEXT NOT NULL UNIQUE,
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  house_id INTEGER REFERENCES locations(id),
  purpose TEXT NOT NULL CHECK(purpose IN ('LAYER','BROILER','BREEDER','COCKEREL','OTHER')),
  breed TEXT,
  placed_date TEXT NOT NULL,
  age_at_placement_days INTEGER NOT NULL DEFAULT 1 CHECK(age_at_placement_days >= 0),
  opening_count INTEGER NOT NULL CHECK(opening_count > 0),
  chick_cost INTEGER NOT NULL DEFAULT 0 CHECK(chick_cost >= 0),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','CLOSED')),
  closed_date TEXT,
  notes TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE flock_daily(
  id INTEGER PRIMARY KEY,
  flock_id INTEGER NOT NULL REFERENCES flocks(id),
  record_date TEXT NOT NULL,
  mortality INTEGER NOT NULL DEFAULT 0 CHECK(mortality >= 0),
  culls INTEGER NOT NULL DEFAULT 0 CHECK(culls >= 0),
  sold INTEGER NOT NULL DEFAULT 0 CHECK(sold >= 0),
  feed_kg REAL NOT NULL DEFAULT 0 CHECK(feed_kg >= 0),
  water_l REAL NOT NULL DEFAULT 0 CHECK(water_l >= 0),
  eggs_total INTEGER NOT NULL DEFAULT 0 CHECK(eggs_total >= 0),
  eggs_damaged INTEGER NOT NULL DEFAULT 0 CHECK(eggs_damaged >= 0 AND eggs_damaged <= eggs_total),
  avg_weight_kg REAL CHECK(avg_weight_kg IS NULL OR avg_weight_kg > 0),
  notes TEXT,
  user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(flock_id, record_date)
);
CREATE TABLE incubations(
  id INTEGER PRIMARY KEY,
  batch_no TEXT NOT NULL UNIQUE,
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  source_flock_id INTEGER REFERENCES flocks(id),
  set_date TEXT NOT NULL,
  eggs_set INTEGER NOT NULL CHECK(eggs_set > 0),
  candling_date TEXT,
  infertile INTEGER CHECK(infertile IS NULL OR infertile >= 0),
  hatch_date TEXT,
  chicks_hatched INTEGER CHECK(chicks_hatched IS NULL OR chicks_hatched >= 0),
  chicks_grade_a INTEGER CHECK(chicks_grade_a IS NULL OR chicks_grade_a >= 0),
  status TEXT NOT NULL DEFAULT 'INCUBATING' CHECK(status IN ('INCUBATING','HATCHED','FAILED')),
  notes TEXT,
  user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK(chicks_hatched IS NULL OR chicks_hatched <= eggs_set)
);

-- ---------- livestock ----------
CREATE TABLE animals(
  id INTEGER PRIMARY KEY,
  tag_no TEXT NOT NULL UNIQUE,
  name TEXT,
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  location_id INTEGER REFERENCES locations(id),
  species TEXT NOT NULL CHECK(species IN ('CATTLE','GOAT','SHEEP','PIG','RABBIT','OTHER')),
  breed TEXT,
  sex TEXT NOT NULL CHECK(sex IN ('M','F')),
  birth_date TEXT,
  source TEXT NOT NULL DEFAULT 'BORN' CHECK(source IN ('BORN','PURCHASED','GIFTED')),
  acquired_date TEXT,
  purchase_price INTEGER NOT NULL DEFAULT 0 CHECK(purchase_price >= 0),
  dam_id INTEGER REFERENCES animals(id),
  sire_id INTEGER REFERENCES animals(id),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','SOLD','DIED','CULLED','SLAUGHTERED')),
  exit_date TEXT, exit_reason TEXT,
  notes TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_animals_farm ON animals(farm_id, status);
CREATE TABLE animal_weights(
  id INTEGER PRIMARY KEY,
  animal_id INTEGER NOT NULL REFERENCES animals(id),
  weigh_date TEXT NOT NULL,
  weight_kg REAL NOT NULL CHECK(weight_kg > 0),
  body_condition REAL CHECK(body_condition IS NULL OR (body_condition >= 1 AND body_condition <= 5)),
  user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE animal_moves(
  id INTEGER PRIMARY KEY,
  animal_id INTEGER NOT NULL REFERENCES animals(id),
  move_date TEXT NOT NULL,
  from_location_id INTEGER REFERENCES locations(id),
  to_location_id INTEGER NOT NULL REFERENCES locations(id),
  reason TEXT,
  user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE breeding_events(
  id INTEGER PRIMARY KEY,
  female_id INTEGER NOT NULL REFERENCES animals(id),
  male_id INTEGER REFERENCES animals(id),
  event_type TEXT NOT NULL CHECK(event_type IN ('HEAT','MATING','INSEMINATION','PREGNANCY_CHECK','BIRTH','ABORTION')),
  event_date TEXT NOT NULL,
  result TEXT,
  expected_due_date TEXT,
  offspring_count INTEGER CHECK(offspring_count IS NULL OR offspring_count >= 0),
  notes TEXT,
  user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ---------- animal health ----------
CREATE TABLE health_cases(
  id INTEGER PRIMARY KEY,
  case_no TEXT NOT NULL UNIQUE,
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  subject_type TEXT NOT NULL CHECK(subject_type IN ('ANIMAL','FLOCK')),
  animal_id INTEGER REFERENCES animals(id),
  flock_id INTEGER REFERENCES flocks(id),
  opened_date TEXT NOT NULL,
  symptoms TEXT NOT NULL,
  diagnosis TEXT,
  affected_count INTEGER NOT NULL DEFAULT 1 CHECK(affected_count >= 0),
  quarantined INTEGER NOT NULL DEFAULT 0,
  notifiable INTEGER NOT NULL DEFAULT 0,
  vet_name TEXT,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','RECOVERED','DIED','CLOSED')),
  closed_date TEXT,
  notes TEXT,
  user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK((subject_type='ANIMAL' AND animal_id IS NOT NULL) OR (subject_type='FLOCK' AND flock_id IS NOT NULL))
);
CREATE TABLE treatments(
  id INTEGER PRIMARY KEY,
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  case_id INTEGER REFERENCES health_cases(id),
  subject_type TEXT NOT NULL CHECK(subject_type IN ('ANIMAL','FLOCK')),
  animal_id INTEGER REFERENCES animals(id),
  flock_id INTEGER REFERENCES flocks(id),
  kind TEXT NOT NULL DEFAULT 'TREATMENT' CHECK(kind IN ('TREATMENT','VACCINATION','DEWORMING','SUPPLEMENT')),
  treat_date TEXT NOT NULL,
  item_id INTEGER REFERENCES items(id),
  warehouse_id INTEGER REFERENCES locations(id),
  qty REAL CHECK(qty IS NULL OR qty > 0),
  dose_note TEXT,
  administered_by TEXT,
  withdrawal_until TEXT,
  movement_id INTEGER REFERENCES stock_movements(id),
  notes TEXT,
  user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK((subject_type='ANIMAL' AND animal_id IS NOT NULL) OR (subject_type='FLOCK' AND flock_id IS NOT NULL))
);
CREATE TABLE vaccination_plans(
  id INTEGER PRIMARY KEY,
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  subject_type TEXT NOT NULL CHECK(subject_type IN ('ANIMAL','FLOCK')),
  animal_id INTEGER REFERENCES animals(id),
  flock_id INTEGER REFERENCES flocks(id),
  vaccine TEXT NOT NULL,
  due_date TEXT NOT NULL,
  done_treatment_id INTEGER REFERENCES treatments(id),
  status TEXT NOT NULL DEFAULT 'DUE' CHECK(status IN ('DUE','DONE','SKIPPED')),
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK((subject_type='ANIMAL' AND animal_id IS NOT NULL) OR (subject_type='FLOCK' AND flock_id IS NOT NULL))
);

-- ---------- permissions for existing databases (new databases get them from the role definitions) ----------
INSERT OR IGNORE INTO role_permissions(role_id, permission)
  SELECT r.id, p.perm FROM roles r JOIN (
    SELECT 'Managing Director' role, 'crops.read' perm UNION ALL SELECT 'Managing Director','crops.write' UNION ALL SELECT 'Managing Director','poultry.read' UNION ALL SELECT 'Managing Director','poultry.write'
    UNION ALL SELECT 'Managing Director','livestock.read' UNION ALL SELECT 'Managing Director','livestock.write' UNION ALL SELECT 'Managing Director','vet.read' UNION ALL SELECT 'Managing Director','vet.write'
    UNION ALL SELECT 'Group Farm Manager','crops.read' UNION ALL SELECT 'Group Farm Manager','crops.write' UNION ALL SELECT 'Group Farm Manager','poultry.read' UNION ALL SELECT 'Group Farm Manager','poultry.write'
    UNION ALL SELECT 'Group Farm Manager','livestock.read' UNION ALL SELECT 'Group Farm Manager','livestock.write' UNION ALL SELECT 'Group Farm Manager','vet.read' UNION ALL SELECT 'Group Farm Manager','vet.write'
    UNION ALL SELECT 'Farm Manager','crops.read' UNION ALL SELECT 'Farm Manager','crops.write' UNION ALL SELECT 'Farm Manager','poultry.read' UNION ALL SELECT 'Farm Manager','poultry.write'
    UNION ALL SELECT 'Farm Manager','livestock.read' UNION ALL SELECT 'Farm Manager','livestock.write' UNION ALL SELECT 'Farm Manager','vet.read' UNION ALL SELECT 'Farm Manager','vet.write'
    UNION ALL SELECT 'Crop Supervisor','crops.read' UNION ALL SELECT 'Crop Supervisor','crops.write'
    UNION ALL SELECT 'Poultry Supervisor','poultry.read' UNION ALL SELECT 'Poultry Supervisor','poultry.write' UNION ALL SELECT 'Poultry Supervisor','vet.read'
    UNION ALL SELECT 'Livestock Supervisor','livestock.read' UNION ALL SELECT 'Livestock Supervisor','livestock.write' UNION ALL SELECT 'Livestock Supervisor','vet.read'
    UNION ALL SELECT 'Veterinary Officer','vet.read' UNION ALL SELECT 'Veterinary Officer','vet.write' UNION ALL SELECT 'Veterinary Officer','poultry.read' UNION ALL SELECT 'Veterinary Officer','livestock.read'
    UNION ALL SELECT 'Field Worker','crops.read' UNION ALL SELECT 'Field Worker','poultry.read' UNION ALL SELECT 'Field Worker','livestock.read'
    UNION ALL SELECT 'Quality Assurance Officer','crops.read' UNION ALL SELECT 'Quality Assurance Officer','poultry.read' UNION ALL SELECT 'Quality Assurance Officer','livestock.read' UNION ALL SELECT 'Quality Assurance Officer','vet.read'
    UNION ALL SELECT 'Auditor','crops.read' UNION ALL SELECT 'Auditor','poultry.read' UNION ALL SELECT 'Auditor','livestock.read' UNION ALL SELECT 'Auditor','vet.read'
    UNION ALL SELECT 'Read Only (legacy v2)','crops.read' UNION ALL SELECT 'Read Only (legacy v2)','poultry.read' UNION ALL SELECT 'Read Only (legacy v2)','livestock.read' UNION ALL SELECT 'Read Only (legacy v2)','vet.read'
  ) p ON p.role = r.name AND r.is_system = 1;
