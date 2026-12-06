# Architecture — KAYRON FARMS ERP v3.0

## Stack (as built)
| Layer | Technology |
|---|---|
| Server | Node.js 20/22, TypeScript, Express 4 |
| Database | SQLite (better-sqlite3, WAL, foreign keys ON), versioned SQL migrations in `migrations/` |
| Validation | zod on every request body/query |
| Frontend | React 18, React Router 6, Vite 6, plain CSS (Aurora/glass design) |
| Tests | `node:test` run through `tsx`, against real temporary SQLite databases |

**Deviation from the brief:** the brief asked for Prisma. Prisma's engine binaries could not be downloaded in the build environment, so the schema is plain SQL migrations. Prisma can be layered on later without changing the schema.

## Layout
```
src/server   config, db, migrate, security, audit, permissions, bootstrap, backup, importV2, seedDemo, cli
  services/  inventory.ts (stock engine), accounting.ts (ledger + reports)
  routes/    auth, admin, farms, inventory, accounting, dashboard
src/web      React single-page app (pages/, ui.tsx, nav.ts, styles.css)
migrations   001_core, 002_inventory, 003_accounting
tests        81 tests (auth, authorisation, inventory, accounting, backup, migration, performance)
```

## Design rules that carry the integrity
1. **Money** is stored as integer pesewas; the API speaks cedis. Quantities are rounded to 3 dp.
2. **Ledger-based stock.** Quantities change only by inserting rows in `stock_movements`; `stock_balances` (item × warehouse × batch), `stock_layers` (FIFO) and `stock_valuation` (weighted average) are maintained in the same transaction. Movement rows are immutable (database triggers).
3. **Double-entry.** Every stock movement that has value posts a balanced journal (e.g. receipt Dr 1xxx inventory / Cr payable or equity; issue Dr expense / Cr inventory). Journals are created as DRAFT; the database refuses to post an unbalanced, <2-line or closed-period journal, and refuses edits to posted journals. Corrections are reversals.
4. **Audit log** is append-only (database triggers) and records user, action, entity, before/after and IP.
5. **Farm isolation** is enforced server-side in SQL scoping (`farmSql`) and `assertFarm`; the UI filter is cosmetic.
6. **Segregation of duties:** adjustments over the threshold and inter-farm transfers must be approved by a different user.
7. **Transfers** never create income: inter-farm moves go through account 1160 *In Transit*; shortages on receipt go to 5900.

## Request flow
Browser → Express (helmet CSP, CSRF header + Origin check, rate limit on login) → session cookie auth → `requirePerm` → zod parse → service in a single DB transaction → audit row → JSON.

## Data files
`data/kayron_erp.sqlite` (v3 database), `data/backups/*.sqlite` + `.json` manifest (SHA-256), `data/import-v2-report.json`, `data/first-run-credentials.txt` (only on first start).
