-- Migration 002: inventory and warehouse engine
CREATE TABLE items(
  id INTEGER PRIMARY KEY,
  sku TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK(category IN ('SEED','FERTILIZER','AGROCHEMICAL','POULTRY_FEED','LIVESTOCK_FEED','VET_MEDICINE','VACCINE','EQUIPMENT','SPARE_PART','FUEL','PACKAGING','HARVESTED_CROP','EGGS','POULTRY_PRODUCT','LIVESTOCK_PRODUCT')),
  unit TEXT NOT NULL DEFAULT 'unit',
  barcode TEXT,
  track_batch INTEGER NOT NULL DEFAULT 0,
  track_expiry INTEGER NOT NULL DEFAULT 0,
  is_medicine INTEGER NOT NULL DEFAULT 0,
  withdrawal_days INTEGER NOT NULL DEFAULT 0,
  reorder_level REAL NOT NULL DEFAULT 0 CHECK(reorder_level>=0),
  min_stock REAL NOT NULL DEFAULT 0 CHECK(min_stock>=0),
  max_stock REAL NOT NULL DEFAULT 0 CHECK(max_stock>=0),
  active INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  legacy_v2_id INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE batches(
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES items(id),
  batch_no TEXT NOT NULL,
  expiry_date TEXT, manufacture_date TEXT, supplier_name TEXT,
  recalled INTEGER NOT NULL DEFAULT 0, recall_reason TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(item_id, batch_no)
);
CREATE TABLE stock_balances(
  item_id INTEGER NOT NULL REFERENCES items(id),
  warehouse_id INTEGER NOT NULL REFERENCES locations(id),
  batch_id INTEGER NOT NULL REFERENCES batches(id),
  qty REAL NOT NULL CHECK(qty >= 0),
  PRIMARY KEY(item_id, warehouse_id, batch_id)
);
CREATE TABLE stock_valuation(
  item_id INTEGER NOT NULL REFERENCES items(id),
  warehouse_id INTEGER NOT NULL REFERENCES locations(id),
  qty REAL NOT NULL DEFAULT 0 CHECK(qty >= 0),
  value INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(item_id, warehouse_id)
);
CREATE TABLE stock_layers(
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES items(id),
  warehouse_id INTEGER NOT NULL REFERENCES locations(id),
  batch_id INTEGER NOT NULL REFERENCES batches(id),
  received_date TEXT NOT NULL,
  qty_remaining REAL NOT NULL CHECK(qty_remaining >= 0),
  unit_cost REAL NOT NULL CHECK(unit_cost >= 0),
  movement_id INTEGER
);
CREATE INDEX idx_layers_fifo ON stock_layers(item_id, warehouse_id, received_date, id);
CREATE TABLE stock_movements(
  id INTEGER PRIMARY KEY,
  movement_no TEXT NOT NULL UNIQUE,
  movement_date TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('OPENING','RECEIPT','ISSUE','TRANSFER_OUT','TRANSFER_IN','ADJUST_IN','ADJUST_OUT','DAMAGE','SPOILAGE','EXPIRED','RETURN_IN')),
  item_id INTEGER NOT NULL REFERENCES items(id),
  warehouse_id INTEGER NOT NULL REFERENCES locations(id),
  batch_id INTEGER NOT NULL REFERENCES batches(id),
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  qty REAL NOT NULL CHECK(qty != 0),
  unit_cost REAL NOT NULL DEFAULT 0,
  value INTEGER NOT NULL DEFAULT 0,
  reference TEXT, related_activity TEXT, cost_centre_id INTEGER,
  notes TEXT,
  user_id INTEGER REFERENCES users(id),
  approval_id INTEGER REFERENCES approvals(id),
  transfer_id INTEGER, adjustment_id INTEGER, journal_id INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_mov_item ON stock_movements(item_id, warehouse_id);
CREATE TRIGGER trg_mov_no_update BEFORE UPDATE ON stock_movements BEGIN SELECT RAISE(ABORT,'stock_movements is an append-only ledger; post a correcting movement'); END;
CREATE TRIGGER trg_mov_no_delete BEFORE DELETE ON stock_movements BEGIN SELECT RAISE(ABORT,'stock_movements is an append-only ledger; post a correcting movement'); END;

CREATE TABLE stock_transfers(
  id INTEGER PRIMARY KEY,
  transfer_no TEXT NOT NULL UNIQUE,
  from_warehouse_id INTEGER NOT NULL REFERENCES locations(id),
  to_warehouse_id INTEGER NOT NULL REFERENCES locations(id),
  from_farm_id INTEGER NOT NULL REFERENCES farms(id),
  to_farm_id INTEGER NOT NULL REFERENCES farms(id),
  status TEXT NOT NULL CHECK(status IN ('DRAFT','APPROVED','DISPATCHED','RECEIVED','REJECTED','CANCELLED')),
  reason TEXT, notes TEXT,
  requested_by INTEGER NOT NULL REFERENCES users(id), requested_at TEXT NOT NULL,
  approved_by INTEGER REFERENCES users(id), approved_at TEXT, approval_id INTEGER,
  dispatched_by INTEGER REFERENCES users(id), dispatched_at TEXT,
  received_by INTEGER REFERENCES users(id), received_at TEXT,
  dispatch_journal_id INTEGER, receive_journal_id INTEGER,
  CHECK(from_warehouse_id != to_warehouse_id)
);
CREATE TABLE stock_transfer_lines(
  id INTEGER PRIMARY KEY,
  transfer_id INTEGER NOT NULL REFERENCES stock_transfers(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id),
  batch_id INTEGER REFERENCES batches(id),
  qty REAL NOT NULL CHECK(qty > 0),
  dispatched_qty REAL, dispatched_value INTEGER,
  received_qty REAL, received_value INTEGER
);
CREATE TABLE stock_adjustments(
  id INTEGER PRIMARY KEY,
  adj_no TEXT NOT NULL UNIQUE,
  warehouse_id INTEGER NOT NULL REFERENCES locations(id),
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  reason_type TEXT NOT NULL CHECK(reason_type IN ('COUNT_VARIANCE','DAMAGE','SPOILAGE','EXPIRED','CORRECTION','FOUND')),
  status TEXT NOT NULL CHECK(status IN ('PENDING_APPROVAL','POSTED','REJECTED')),
  total_value INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  requested_by INTEGER NOT NULL REFERENCES users(id), requested_at TEXT NOT NULL,
  approved_by INTEGER REFERENCES users(id), decided_at TEXT, decision_reason TEXT,
  approval_id INTEGER
);
CREATE TABLE stock_adjustment_lines(
  id INTEGER PRIMARY KEY,
  adjustment_id INTEGER NOT NULL REFERENCES stock_adjustments(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id),
  batch_id INTEGER REFERENCES batches(id),
  qty_delta REAL NOT NULL CHECK(qty_delta != 0),
  unit_cost REAL
);
