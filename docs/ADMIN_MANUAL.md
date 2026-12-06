# Administrator Manual — KAYRON FARMS ERP v3.0

## First start
New database → an administrator (**System Administrator** role, username `admin`, access to all farms) is created. This role manages users, roles, settings and backups but cannot post journals or move stock; create a Managing Director (or Accountant/Storekeeper) user for business work. Read the password in `data/first-run-credentials.txt` (or use `ADMIN_PASSWORD` from `.env`), sign in, change it, delete the file.

## Modes (`APP_MODE`)
`demo` (default; banner shows, for sample data), `development`, `production` (use for real records). The mode is shown in the header.

## Users and roles
*Administration → Users*: create (a temporary password is shown **once**), edit role/farms, reset password, unlock. Users flagged *all farms* see every farm; others only assigned farm IDs. The system refuses to leave zero active user-managers and refuses self-deactivation.

Built-in roles (17) plus *Read Only (legacy v2)*: Managing Director, Group Farm Manager, Farm Manager, Crop/Poultry/Livestock Supervisor, Veterinary Officer, Accountant, Storekeeper, Procurement Officer, Sales Officer, HR Officer, Equipment Officer, Quality Assurance Officer, Field Worker, Auditor, and **System Administrator** — an extra technical role (users/roles/backups/settings, no posting rights) added so administration need not use the owner account. Permissions of any role can be edited in *Roles and permissions*; custom roles can be added. Several roles (HR, Procurement, Sales, Equipment, QA, Field Worker, supervisors) hold only basic read/inventory rights today because their modules do not exist yet.

## Company settings
*Settings → Company*: name/TIN, **adjustment approval threshold** (default GH₵ 500) and **valuation method** (FIFO/WAC — locked once any stock movement exists).

## Backups
*Administration → Backups* creates and verifies backups (SHA-256 + integrity check). Automatic backups run while the server runs. **Restore is CLI only** (`RESTORE.bat`) after stopping the system. Backups stay on this computer: copy `data\backups` to external/cloud storage regularly.

## Audit
*Audit trail* shows change history and every sign-in attempt. It cannot be edited or deleted (database-enforced).

## Integrations
All start `UNCONFIGURED`. The status is a manual record only — no Mobile Money, bank, SMS, email or weather connection exists. `TESTED` requires a note describing the test.

## Migrating from v2.0
Place `kayron_farms.sqlite` in `data\` and run `INSTALL.bat`. The file is copied, never modified. Users (password hashes kept), farms, plots and inventory are mapped; opening stock is received as OPENING movements against account 3200; all other v2 tables are preserved verbatim as `legacy_v2_*` tables. Counts and values are verified and written to `data\import-v2-report.json`. A second import is refused. Migrated users receive access to all farms (restrict this afterwards) and v2 *Administrator* becomes *Managing Director*. Review the report before going live; the import was tested on a database built from v2's schema, not on your real data.

## Housekeeping
Keep `.env` private. Run `npm test` after upgrades if Node is installed. Close financial periods after review.
