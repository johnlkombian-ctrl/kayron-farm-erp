# API Reference — KAYRON FARMS ERP v3.0

All endpoints are under `/api`, return JSON, and (except `/api/system/info` and `/api/auth/login`) require a signed-in session cookie.
State-changing requests must send the header `X-Kayron-CSRF: 1` and a same-origin `Origin`. Money values are in cedis (GH₵) with 2 decimals; quantities have up to 3 decimals. Errors: `{ "error": "message", "code": "..." }` with HTTP 400/401/403/404/409/429.

Required permission is enforced by the server on every route (see SECURITY.md). Routes below are extracted from the source; the permission column is the `requirePerm(...)` guard on that route (blank = any signed-in user, farm scope still applies).


## auth

| Method | Path | Permission |
|---|---|---|
| POST | `/api/auth/login` |  |
| GET | `/api/auth/me` |  |
| POST | `/api/auth/logout` |  |
| POST | `/api/auth/change-password` |  |
| POST | `/api/auth/mfa/setup` |  |
| POST | `/api/auth/mfa/enable` |  |
| POST | `/api/auth/mfa/disable` |  |

## admin

| Method | Path | Permission |
|---|---|---|
| GET | `/api/users` | users.manage |
| POST | `/api/users` | users.manage |
| PUT | `/api/users/:id` | users.manage |
| POST | `/api/users/:id/reset-password` | users.manage |
| POST | `/api/users/:id/unlock` | users.manage |
| GET | `/api/permissions` | roles.manage, users.manage |
| GET | `/api/roles` | roles.manage, users.manage |
| POST | `/api/roles` | roles.manage |
| PUT | `/api/roles/:id` | roles.manage |
| DELETE | `/api/roles/:id` | roles.manage |
| GET | `/api/audit` | audit.read |
| GET | `/api/audit/logins` | audit.read |
| GET | `/api/settings/company` |  |
| PUT | `/api/settings/company` | settings.manage |
| GET | `/api/integrations` | settings.manage |
| PUT | `/api/integrations/:key` | settings.manage |
| GET | `/api/backups` | backup.manage |
| POST | `/api/backups` | backup.manage |
| POST | `/api/backups/verify` | backup.manage |

## farms

| Method | Path | Permission |
|---|---|---|
| GET | `/api/farms` | farms.read |
| POST | `/api/farms` | farms.write |
| PUT | `/api/farms/:id` | farms.write |
| GET | `/api/locations` | farms.read |
| POST | `/api/locations` | farms.write |
| PUT | `/api/locations/:id` | farms.write |

## inventory

| Method | Path | Permission |
|---|---|---|
| GET | `/api/inventory/items` | inventory.read |
| POST | `/api/inventory/items` | inventory.items |
| PUT | `/api/inventory/items/:id` | inventory.items |
| GET | `/api/inventory/stock` | inventory.read |
| GET | `/api/inventory/valuation` | inventory.read |
| GET | `/api/inventory/ledger` | inventory.read |
| GET | `/api/inventory/batches` | inventory.read |
| POST | `/api/inventory/batches/:id/recall` | inventory.recall |
| GET | `/api/inventory/alerts` | inventory.read |
| POST | `/api/inventory/receive` | inventory.receive |
| POST | `/api/inventory/issue` | inventory.issue |
| POST | `/api/inventory/adjustments` | inventory.adjust |
| GET | `/api/inventory/adjustments` | inventory.read |
| POST | `/api/inventory/adjustments/:id/decide` | inventory.approve |
| POST | `/api/inventory/stocktake/preview` | inventory.adjust |
| POST | `/api/inventory/stocktake/submit` | inventory.adjust |
| GET | `/api/inventory/transfers` | inventory.read |
| POST | `/api/inventory/transfers` | inventory.transfer |
| POST | `/api/inventory/transfers/:id/decide` | inventory.approve |
| POST | `/api/inventory/transfers/:id/dispatch` | inventory.transfer |
| POST | `/api/inventory/transfers/:id/receive` | inventory.transfer |

## accounting

| Method | Path | Permission |
|---|---|---|
| GET | `/api/accounting/accounts` | accounting.read |
| POST | `/api/accounting/accounts` | accounting.coa |
| PUT | `/api/accounting/accounts/:id` | accounting.coa |
| GET | `/api/accounting/cost-centres` | accounting.read |
| POST | `/api/accounting/cost-centres` | accounting.coa |
| GET | `/api/accounting/periods` | accounting.read |
| POST | `/api/accounting/periods/:id/close` | accounting.periods |
| POST | `/api/accounting/periods/:id/reopen` | accounting.periods |
| GET | `/api/accounting/journals` | accounting.read |
| GET | `/api/accounting/journals/:id` | accounting.read |
| POST | `/api/accounting/journals` | accounting.journal |
| PUT | `/api/accounting/journals/:id` | accounting.journal |
| DELETE | `/api/accounting/journals/:id` | accounting.journal |
| POST | `/api/accounting/journals/:id/post` | accounting.post |
| POST | `/api/accounting/journals/:id/reverse` | accounting.post |
| POST | `/api/accounting/vouchers` | accounting.voucher |
| GET | `/api/accounting/reports/trial-balance` | reports.read or accounting.read |
| GET | `/api/accounting/reports/income-statement` | reports.read or accounting.read |
| GET | `/api/accounting/reports/balance-sheet` | reports.read or accounting.read |
| GET | `/api/accounting/reports/general-ledger` | reports.read or accounting.read |

## dashboard

| Method | Path | Permission |
|---|---|---|
| GET | `/api/dashboard` | reports.read |

## Public

| Method | Path | Notes |
|---|---|---|
| GET | `/api/system/info` | App name, version and mode |
| POST | `/api/auth/login` | `{username,password,otp?}`; sets an HttpOnly session cookie. Responds 401 `MFA_REQUIRED` when a code is needed |


## Not implemented

No endpoints exist for crops, poultry, livestock, veterinary, procurement, sales, HR/payroll, equipment, quality, weather, AI, mobile sync or file upload. They are planned (see KNOWN_LIMITATIONS.md).
