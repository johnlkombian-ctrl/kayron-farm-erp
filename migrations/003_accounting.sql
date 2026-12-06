-- Migration 003: double-entry accounting with database-enforced integrity
CREATE TABLE accounts(
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('ASSET','LIABILITY','EQUITY','INCOME','EXPENSE')),
  subtype TEXT,
  is_cash INTEGER NOT NULL DEFAULT 0,
  is_contra INTEGER NOT NULL DEFAULT 0,
  allow_posting INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  is_system INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE cost_centres(
  id INTEGER PRIMARY KEY,
  farm_id INTEGER REFERENCES farms(id),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  enterprise_type TEXT CHECK(enterprise_type IN ('CROP','POULTRY','LIVESTOCK','ADMIN','SHARED')),
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE fiscal_periods(
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  start_date TEXT NOT NULL, end_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','CLOSED')),
  closed_by INTEGER, closed_at TEXT
);
CREATE TABLE journals(
  id INTEGER PRIMARY KEY,
  journal_no TEXT NOT NULL UNIQUE,
  journal_date TEXT NOT NULL,
  period_id INTEGER NOT NULL REFERENCES fiscal_periods(id),
  description TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'MANUAL',
  source_id INTEGER,
  farm_id INTEGER REFERENCES farms(id),
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','POSTED','REVERSED')),
  reference TEXT,
  created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  posted_by INTEGER REFERENCES users(id), posted_at TEXT,
  reversal_of INTEGER REFERENCES journals(id),
  reversed_by INTEGER REFERENCES journals(id)
);
CREATE TABLE journal_lines(
  id INTEGER PRIMARY KEY,
  journal_id INTEGER NOT NULL REFERENCES journals(id),
  line_no INTEGER NOT NULL,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  debit INTEGER NOT NULL DEFAULT 0 CHECK(debit >= 0),
  credit INTEGER NOT NULL DEFAULT 0 CHECK(credit >= 0),
  farm_id INTEGER REFERENCES farms(id),
  cost_centre_id INTEGER REFERENCES cost_centres(id),
  memo TEXT,
  CHECK((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0))
);
CREATE INDEX idx_jl_journal ON journal_lines(journal_id);
CREATE INDEX idx_jl_account ON journal_lines(account_id);

-- Integrity triggers: the database itself refuses unbalanced or edited postings.
CREATE TRIGGER trg_journal_insert_draft BEFORE INSERT ON journals
WHEN NEW.status != 'DRAFT'
BEGIN SELECT RAISE(ABORT,'Journals must be created as DRAFT and then posted'); END;

CREATE TRIGGER trg_journal_post_checks BEFORE UPDATE OF status ON journals
WHEN OLD.status = 'DRAFT' AND NEW.status = 'POSTED'
BEGIN
  SELECT RAISE(ABORT,'Journal must have at least two lines')
    WHERE (SELECT COUNT(*) FROM journal_lines WHERE journal_id = NEW.id) < 2;
  SELECT RAISE(ABORT,'Journal is not balanced: debits must equal credits')
    WHERE (SELECT COALESCE(SUM(debit),0) - COALESCE(SUM(credit),0) FROM journal_lines WHERE journal_id = NEW.id) != 0;
  SELECT RAISE(ABORT,'Financial period is closed or missing')
    WHERE (SELECT status FROM fiscal_periods WHERE id = NEW.period_id) IS NOT 'OPEN';
END;

CREATE TRIGGER trg_journal_immutable BEFORE UPDATE ON journals
WHEN OLD.status != 'DRAFT'
 AND NOT (OLD.status = 'POSTED' AND NEW.status = 'REVERSED' AND NEW.reversed_by IS NOT NULL
          AND NEW.journal_no = OLD.journal_no AND NEW.journal_date = OLD.journal_date
          AND NEW.period_id = OLD.period_id AND NEW.description = OLD.description
          AND NEW.source_type = OLD.source_type AND NEW.farm_id IS OLD.farm_id)
BEGIN SELECT RAISE(ABORT,'Posted journals cannot be edited; use a reversal'); END;

CREATE TRIGGER trg_journal_no_delete BEFORE DELETE ON journals
WHEN OLD.status != 'DRAFT'
BEGIN SELECT RAISE(ABORT,'Posted journals cannot be deleted; use a reversal'); END;

CREATE TRIGGER trg_jl_insert BEFORE INSERT ON journal_lines
BEGIN
  SELECT RAISE(ABORT,'Cannot add lines to a posted journal')
    WHERE (SELECT status FROM journals WHERE id = NEW.journal_id) != 'DRAFT';
  SELECT RAISE(ABORT,'Account is inactive or not open for posting')
    WHERE (SELECT allow_posting * active FROM accounts WHERE id = NEW.account_id) != 1;
END;
CREATE TRIGGER trg_jl_update BEFORE UPDATE ON journal_lines
BEGIN SELECT RAISE(ABORT,'Journal lines cannot be edited; delete and re-add on a draft or reverse the journal')
  WHERE (SELECT status FROM journals WHERE id = OLD.journal_id) != 'DRAFT'; END;
CREATE TRIGGER trg_jl_delete BEFORE DELETE ON journal_lines
BEGIN SELECT RAISE(ABORT,'Posted journal lines cannot be deleted')
  WHERE (SELECT status FROM journals WHERE id = OLD.journal_id) != 'DRAFT'; END;
