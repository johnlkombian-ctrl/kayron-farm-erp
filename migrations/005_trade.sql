-- Migration 005: procurement (Release 7) and sales (Release 8).
-- Purchases: requisition -> quotations -> purchase order (approval above a threshold) -> goods received
--   (Dr inventory, Cr 2210 Goods received not invoiced) -> supplier invoice matched to the receipt
--   (Dr 2210 / expense, Cr 2000 Accounts payable) -> payment (Dr 2000, Cr cash/bank/mobile money).
-- Sales: customer -> sales order (stock availability and credit limit checked) -> dispatch from stock
--   (Dr 5050 Cost of sales, Cr inventory) and invoice (Dr 1100 Accounts receivable, Cr sales) -> receipt
--   (Dr cash/bank/mobile money, Cr 1100); credit notes reduce what the customer owes.
-- Amounts are INTEGER minor units (pesewas), like the rest of the ledger.

ALTER TABLE company ADD COLUMN po_approval_threshold INTEGER NOT NULL DEFAULT 500000;
INSERT OR IGNORE INTO accounts(code,name,type,subtype,is_system) VALUES('2210','Goods Received Not Invoiced','LIABILITY','GRNI',1);
INSERT OR IGNORE INTO accounts(code,name,type,is_system) VALUES('5050','Cost of Sales','EXPENSE',1);
INSERT OR IGNORE INTO accounts(code,name,type,is_system) VALUES('4900','Sales Returns and Allowances','INCOME',1);

-- ---------- suppliers and purchasing ----------
CREATE TABLE suppliers(
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  contact_person TEXT, phone TEXT, email TEXT, momo_number TEXT, address TEXT, tin TEXT,
  payment_terms_days INTEGER NOT NULL DEFAULT 30 CHECK(payment_terms_days >= 0),
  active INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE requisitions(
  id INTEGER PRIMARY KEY,
  req_no TEXT NOT NULL UNIQUE,
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  req_date TEXT NOT NULL,
  needed_by TEXT,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'SUBMITTED' CHECK(status IN ('SUBMITTED','APPROVED','REJECTED','ORDERED','CANCELLED')),
  requested_by INTEGER NOT NULL REFERENCES users(id),
  decided_by INTEGER REFERENCES users(id), decided_at TEXT, decision_note TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE requisition_lines(
  id INTEGER PRIMARY KEY,
  requisition_id INTEGER NOT NULL REFERENCES requisitions(id),
  item_id INTEGER NOT NULL REFERENCES items(id),
  qty REAL NOT NULL CHECK(qty > 0),
  est_unit_cost INTEGER NOT NULL DEFAULT 0 CHECK(est_unit_cost >= 0)
);
CREATE TABLE quotations(
  id INTEGER PRIMARY KEY,
  requisition_id INTEGER NOT NULL REFERENCES requisitions(id),
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  quote_date TEXT NOT NULL,
  quote_ref TEXT,
  total INTEGER NOT NULL CHECK(total >= 0),
  delivery_days INTEGER CHECK(delivery_days IS NULL OR delivery_days >= 0),
  valid_until TEXT,
  notes TEXT,
  selected INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE purchase_orders(
  id INTEGER PRIMARY KEY,
  po_no TEXT NOT NULL UNIQUE,
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  requisition_id INTEGER REFERENCES requisitions(id),
  quotation_id INTEGER REFERENCES quotations(id),
  warehouse_id INTEGER NOT NULL REFERENCES locations(id),
  order_date TEXT NOT NULL,
  expected_date TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK(status IN ('PENDING_APPROVAL','APPROVED','PARTLY_RECEIVED','RECEIVED','CLOSED','CANCELLED','REJECTED')),
  total INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER NOT NULL REFERENCES users(id),
  approved_by INTEGER REFERENCES users(id), approved_at TEXT, decision_note TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE po_lines(
  id INTEGER PRIMARY KEY,
  po_id INTEGER NOT NULL REFERENCES purchase_orders(id),
  item_id INTEGER NOT NULL REFERENCES items(id),
  qty REAL NOT NULL CHECK(qty > 0),
  unit_cost INTEGER NOT NULL CHECK(unit_cost >= 0),
  qty_received REAL NOT NULL DEFAULT 0 CHECK(qty_received >= 0),
  value_received INTEGER NOT NULL DEFAULT 0,
  qty_invoiced REAL NOT NULL DEFAULT 0 CHECK(qty_invoiced >= 0),
  value_invoiced INTEGER NOT NULL DEFAULT 0,
  CHECK(qty_received <= qty + 0.0005)
);
CREATE TABLE goods_receipts(
  id INTEGER PRIMARY KEY,
  grn_no TEXT NOT NULL UNIQUE,
  po_id INTEGER NOT NULL REFERENCES purchase_orders(id),
  receipt_date TEXT NOT NULL,
  warehouse_id INTEGER NOT NULL REFERENCES locations(id),
  delivery_note TEXT,
  received_by INTEGER NOT NULL REFERENCES users(id),
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE grn_lines(
  id INTEGER PRIMARY KEY,
  grn_id INTEGER NOT NULL REFERENCES goods_receipts(id),
  po_line_id INTEGER NOT NULL REFERENCES po_lines(id),
  qty REAL NOT NULL CHECK(qty > 0),
  value INTEGER NOT NULL,
  movement_id INTEGER REFERENCES stock_movements(id)
);
CREATE TABLE supplier_invoices(
  id INTEGER PRIMARY KEY,
  bill_no TEXT NOT NULL UNIQUE,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  supplier_invoice_no TEXT NOT NULL,
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  po_id INTEGER REFERENCES purchase_orders(id),
  invoice_date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  total INTEGER NOT NULL CHECK(total > 0),
  price_variance INTEGER NOT NULL DEFAULT 0,
  journal_id INTEGER REFERENCES journals(id),
  notes TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(supplier_id, supplier_invoice_no)
);
CREATE TABLE supplier_invoice_lines(
  id INTEGER PRIMARY KEY,
  invoice_id INTEGER NOT NULL REFERENCES supplier_invoices(id),
  po_line_id INTEGER REFERENCES po_lines(id),
  description TEXT NOT NULL,
  qty REAL NOT NULL CHECK(qty > 0),
  amount INTEGER NOT NULL CHECK(amount >= 0),
  expense_account_code TEXT
);
CREATE TABLE supplier_payments(
  id INTEGER PRIMARY KEY,
  pay_no TEXT NOT NULL UNIQUE,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  pay_date TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount > 0),
  method TEXT NOT NULL CHECK(method IN ('CASH','BANK','MOBILE_MONEY','CHEQUE')),
  account_code TEXT NOT NULL,
  reference TEXT,
  journal_id INTEGER REFERENCES journals(id),
  notes TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE supplier_allocations(
  id INTEGER PRIMARY KEY,
  payment_id INTEGER NOT NULL REFERENCES supplier_payments(id),
  invoice_id INTEGER NOT NULL REFERENCES supplier_invoices(id),
  amount INTEGER NOT NULL CHECK(amount > 0)
);

-- ---------- customers and sales ----------
CREATE TABLE customers(
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  contact_person TEXT, phone TEXT, email TEXT, momo_number TEXT, address TEXT, tin TEXT,
  credit_limit INTEGER NOT NULL DEFAULT 0 CHECK(credit_limit >= 0),
  payment_terms_days INTEGER NOT NULL DEFAULT 0 CHECK(payment_terms_days >= 0),
  active INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE sale_prices(
  item_id INTEGER PRIMARY KEY REFERENCES items(id),
  unit_price INTEGER NOT NULL CHECK(unit_price >= 0),
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE sales_orders(
  id INTEGER PRIMARY KEY,
  so_no TEXT NOT NULL UNIQUE,
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  warehouse_id INTEGER NOT NULL REFERENCES locations(id),
  order_date TEXT NOT NULL,
  delivery_date TEXT,
  status TEXT NOT NULL DEFAULT 'CONFIRMED' CHECK(status IN ('CONFIRMED','DISPATCHED','CANCELLED')),
  invoice_id INTEGER,
  created_by INTEGER NOT NULL REFERENCES users(id),
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE so_lines(
  id INTEGER PRIMARY KEY,
  so_id INTEGER NOT NULL REFERENCES sales_orders(id),
  item_id INTEGER NOT NULL REFERENCES items(id),
  qty REAL NOT NULL CHECK(qty > 0),
  unit_price INTEGER NOT NULL CHECK(unit_price >= 0)
);
CREATE TABLE sales_invoices(
  id INTEGER PRIMARY KEY,
  inv_no TEXT NOT NULL UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  so_id INTEGER REFERENCES sales_orders(id),
  invoice_date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  total INTEGER NOT NULL CHECK(total > 0),
  cost_of_sales INTEGER NOT NULL DEFAULT 0,
  journal_id INTEGER REFERENCES journals(id),
  notes TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE sales_invoice_lines(
  id INTEGER PRIMARY KEY,
  invoice_id INTEGER NOT NULL REFERENCES sales_invoices(id),
  item_id INTEGER REFERENCES items(id),
  description TEXT NOT NULL,
  qty REAL NOT NULL CHECK(qty > 0),
  unit_price INTEGER NOT NULL CHECK(unit_price >= 0),
  amount INTEGER NOT NULL CHECK(amount >= 0),
  income_account_code TEXT NOT NULL
);
CREATE TABLE customer_receipts(
  id INTEGER PRIMARY KEY,
  rcpt_no TEXT NOT NULL UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  farm_id INTEGER NOT NULL REFERENCES farms(id),
  receipt_date TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount > 0),
  method TEXT NOT NULL CHECK(method IN ('CASH','BANK','MOBILE_MONEY','CHEQUE')),
  account_code TEXT NOT NULL,
  reference TEXT,
  journal_id INTEGER REFERENCES journals(id),
  notes TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE receipt_allocations(
  id INTEGER PRIMARY KEY,
  receipt_id INTEGER NOT NULL REFERENCES customer_receipts(id),
  invoice_id INTEGER NOT NULL REFERENCES sales_invoices(id),
  amount INTEGER NOT NULL CHECK(amount > 0)
);
CREATE TABLE credit_notes(
  id INTEGER PRIMARY KEY,
  cn_no TEXT NOT NULL UNIQUE,
  invoice_id INTEGER NOT NULL REFERENCES sales_invoices(id),
  cn_date TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount > 0),
  reason TEXT NOT NULL,
  journal_id INTEGER REFERENCES journals(id),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ---------- permissions for existing system roles ----------
INSERT OR IGNORE INTO role_permissions(role_id, permission)
  SELECT r.id, p.perm FROM roles r JOIN (
    SELECT 'Managing Director' role, 'procurement.read' perm UNION ALL SELECT 'Managing Director','procurement.write' UNION ALL SELECT 'Managing Director','procurement.approve'
    UNION ALL SELECT 'Managing Director','procurement.receive' UNION ALL SELECT 'Managing Director','procurement.pay' UNION ALL SELECT 'Managing Director','sales.read'
    UNION ALL SELECT 'Managing Director','sales.write' UNION ALL SELECT 'Managing Director','sales.receive' UNION ALL SELECT 'Managing Director','sales.credit'
    UNION ALL SELECT 'Group Farm Manager','procurement.read' UNION ALL SELECT 'Group Farm Manager','procurement.approve' UNION ALL SELECT 'Group Farm Manager','sales.read'
    UNION ALL SELECT 'Farm Manager','procurement.read' UNION ALL SELECT 'Farm Manager','procurement.write' UNION ALL SELECT 'Farm Manager','procurement.receive'
    UNION ALL SELECT 'Farm Manager','sales.read' UNION ALL SELECT 'Farm Manager','sales.write'
    UNION ALL SELECT 'Accountant','procurement.read' UNION ALL SELECT 'Accountant','procurement.pay' UNION ALL SELECT 'Accountant','sales.read'
    UNION ALL SELECT 'Accountant','sales.receive' UNION ALL SELECT 'Accountant','sales.credit'
    UNION ALL SELECT 'Storekeeper','procurement.read' UNION ALL SELECT 'Storekeeper','procurement.receive' UNION ALL SELECT 'Storekeeper','sales.read'
    UNION ALL SELECT 'Procurement Officer','procurement.read' UNION ALL SELECT 'Procurement Officer','procurement.write'
    UNION ALL SELECT 'Sales Officer','sales.read' UNION ALL SELECT 'Sales Officer','sales.write' UNION ALL SELECT 'Sales Officer','sales.receive'
    UNION ALL SELECT 'Auditor','procurement.read' UNION ALL SELECT 'Auditor','sales.read'
    UNION ALL SELECT 'Read Only (legacy v2)','procurement.read' UNION ALL SELECT 'Read Only (legacy v2)','sales.read'
  ) p ON p.role = r.name AND r.is_system = 1;
