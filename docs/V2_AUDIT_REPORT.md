# KAYRON FARMS v2.0 – Audit Report and v3.0 Migration Plan

Date: 2026-12-06. Method: full read of every source file, then ran v2.0 on a throwaway copy and probed it with API calls. Untouched original is preserved as `v2_original_backup.zip`.

## 1. Source code audit

The ZIP holds 10 files, about 536 lines of hand-written code in total.

| File | Lines | What it is |
|---|---|---|
| server.js | 230 | Express 4 server, SQLite (better-sqlite3), all routes, schema, auth |
| public/app.js | 62 | Vanilla JS single-page UI (very dense lines) |
| public/index.html | 52 | Login screen, sidebar with 33 nav items, modal |
| public/styles.css | 8 | Aurora/glass styling (minified) |
| smoke-test.js | 14 | Checks that strings exist in source files; never starts the server |
| package.json, .env.example, README.md, .gitignore | | Express + better-sqlite3 only |

Architecture: one generic CRUD engine. A `resources` map exposes 25 tables through `/api/:table` (GET, POST, PUT, DELETE). The UI builds forms from a `meta` map. Business logic is limited to three side effects (stock movements, flock records, harvests).

Stack gap against the v3.0 brief: the brief prefers React + TypeScript, Node/Express or NestJS, Prisma, PostgreSQL. v2.0 is vanilla JS, raw SQL and SQLite. No TypeScript, no ORM, no migrations, no Docker, no real tests.

## 2. Existing feature inventory

Working (verified by running it):
- Login, scrypt password hashing, 12-hour sessions, forced-change flag, password change.
- Create, edit, delete and search for 25 registers: farms, plots, crop cycles, crop operations, harvests, flocks, daily flock records, animals, animal events, health records, inventory, stock movements, suppliers, customers, purchase orders and lines, goods receipts, sales, payments, expenses, employees, attendance, payroll, tasks.
- Users (admin only) and audit log of creates, updates and deletes.
- Dashboard with 8 counters; reports page with 6 simple bar panels; CSV export; admin SQLite backup download.
- Responsive sidebar and glass styling.

Auto-calculated by the code (only these three):
- Stock movement adjusts item quantity.
- Flock daily record reduces current bird count by mortality plus culls.
- Harvest adds to the crop cycle's actual yield.

Everything else is a data-entry table. In particular: no accounting, no approvals, no costing, no KPIs, no documents, no offline sync, no AI, no weather, no equipment, no QA.

Coverage against the 20-group v3.0 navigation: roughly 9 of 20 groups have a basic register (Crop, Poultry, Livestock, Inventory, Procurement, Sales, HR, Payroll, Admin). Absent: Veterinary/Biosecurity depth, Accounting, Equipment, Quality, Weather/Irrigation, AI, Mobile/Offline, multi-farm isolation, approvals.

## 3. Database audit

27 tables in SQLite (WAL mode, foreign keys on): users, sessions, farms, plots, crop_cycles, crop_operations, harvests, flocks, flock_records, animals, animal_events, health_records, inventory_items, stock_movements, suppliers, customers, purchase_orders, purchase_items, goods_receipts, sales, payments, expenses, employees, attendance, payroll, tasks, audit_logs, settings.

Schema is created inline with `CREATE TABLE IF NOT EXISTS` and has no version table, so it cannot be migrated safely.

Structural problems:
- No `farm_id` on inventory, stock, sales, expenses, employees, tasks and most transactions, so farm-level isolation is impossible without schema changes.
- `health_records.subject_type/subject_id` is a polymorphic reference with no foreign key.
- `sales` is one line per sale (a single description, quantity and price), with no invoice lines.
- No batches, warehouses, journals, accounts, approvals, enterprises or cost centres.
- No indexes beyond primary and unique keys.
- No CHECK constraints; text is accepted in numeric columns.
- `crop_operations` and flock/animal events cascade-delete; other children block deletion with an FK error.
- Inventory quantity is a mutable number, not derived from movements.
- Seeded data: one admin user and three default farm units (Saboba). No demonstration data.

## 4. Defect and security report (evidence from running v2.0)

Verified by test:
| # | Finding | Evidence | Severity |
|---|---|---|---|
| D1 | Stock goes negative | Item with 5 units, `OUT 50` accepted, quantity became -46 | High |
| D2 | Invalid movement type accepted and treated as stock-out | `BOGUS` type decreased stock by 1 | High |
| D3 | Deleting a stock movement does not reverse stock | Deleted the OUT movement; quantity stayed -46 | High |
| D4 | Payments do not update the sale | Sale of 10 x 5, payment of 50 posted; sale still showed total 0, paid 0, Unpaid | High |
| D5 | Sale total is not computed server-side | Quantity 10, price 5 saved with total 0 | High |
| D6 | Goods received does not post stock | Receipt against a PO left stock unchanged | High |
| D7 | Numeric columns accept text | `quantity: "abc"` saved | Medium |
| D8 | No login rate limit or lockout | 8 bad attempts all answered 401 with no throttling | High |
| D9 | No security headers; `X-Powered-By: Express` exposed | Header check | Medium |
| D10 | Smoke test never runs the app | It only checks that strings occur in source files | Medium |

Found by code reading (not exercised):
- S1 Credentials printed on the login page ("admin / KayronFarm@2026") and prefilled username; the same fallback password is hard-coded in server.js.
- S2 RBAC is two-valued: Administrator, Read Only, and everything else identical. Any other role can edit and delete any register, and the role names offered in the UI are not enforced anywhere.
- S3 Server listens on all interfaces (no host binding), so the "local" app is reachable from the LAN.
- S4 Forced password change is only enforced by the browser; the modal can be dismissed and the API ignores `must_change_password`.
- S5 Session token in localStorage; no CSRF issue (bearer header) but exposed to any XSS. Output is HTML-escaped, which is good. Expired sessions are never purged; password change does not revoke other sessions.
- S6 `.env.example` implies `.env` support, but there is no dotenv loader, so the file does nothing.
- S7 Admin can demote or deactivate the last administrator; no admin password reset; role value is not validated.
- S8 PUT and DELETE skip side effects, so edits to flock records, harvests and movements drift from the derived totals (the same family as D3).
- S9 Backup files are written into `data/` and never pruned; `res.download` has no error handling; no restore tool.
- S10 `req.cookies` is referenced without cookie-parser (dead code).
- S11 Foreign IDs are typed as raw numbers in forms; no dropdowns, so data-entry errors are likely.
- S12 Financial records can be hard-deleted (breaks the "no silent deletion" rule). Audit log records the action but not before/after values.

Good practice already present: scrypt with salt and timing-safe compare, parameterized SQL, HTML escaping in the UI, table-name allow-list, hashed session tokens, audit log, read-only enforcement.

## 5. Migration plan (v2.0 to v3.0)

1. Keep `v2_original_backup.zip` untouched. Before any migration, the installer copies `data/kayron_farms.sqlite` to `data/backups/pre-v3-<timestamp>.sqlite`.
2. Add a `schema_migrations` table and numbered, forward-only SQL migration files. Migration 001 baselines the v2.0 schema exactly as is.
3. Subsequent migrations add `farm_id`, status and audit columns, then new tables (batches, warehouses, accounts, journals, approvals and so on). Existing rows are backfilled to a default "Kayron Farms" company and the existing three farm units.
4. Transform, don't drop: `inventory_items.quantity` becomes an opening-balance stock movement; `sales` and `payments` are mapped to invoices, receipts and posted journals only where data is complete; legacy rows that cannot be mapped stay in read-only legacy tables.
5. Migration verification script compares per-table record counts and key relationships before and after, and fails loudly on mismatch.
6. Rollback: restore the pre-migration backup file (scripted as RESTORE.bat); migrations never run twice.
7. Existing users and password hashes carry over (same scrypt format), roles map to the 16 v3.0 roles (Administrator to Managing Director/Admin).

## 6. Implementation priority list

Fix-first (before extending):
1. Server-side stock engine in one transaction with batches, no negative stock, reversal instead of delete (D1-D3, D6, S8).
2. Computed sales totals and payment application to invoices (D4, D5).
3. Input validation layer (types, enums, required fields) (D2, D7).
4. Login throttling, security headers, localhost binding, remove credentials from UI, server-enforced password change (D8, D9, S1, S3, S4).
5. Real RBAC with permission matrix and farm scoping (S2, S7).
6. Real tests that start the server and check database state (D10).

Then, in order of dependency: Release 1 foundation (migrations, farms, permissions, audit, shell) → inventory/warehouse engine → accounting core (double entry, because every other module posts to it) → crop, poultry, livestock → vet → procurement → sales → HR/payroll → equipment → QA → weather → analytics/AI → offline/mobile → security/backup → integration tests and packaging.

## Honest scope note

The v3.0 brief covers roughly 20 modules and several thousand lines per module, a multi-month engineering programme. v2.0 is about 536 lines. Any single delivery will be partial. Each release will ship only with tests that check database state, and the release report will list what is implemented, tested, and not yet built. Ghana PAYE/SSNIT rates will be configurable tables with no values pre-filled until verified against current GRA/SSNIT publications.
