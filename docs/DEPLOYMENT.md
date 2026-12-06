# Deployment — KAYRON FARMS ERP v3.0

## Windows 11 (primary target)
Requirements: Windows 10/11 64-bit, Node.js 20 or 22 LTS (64-bit), internet for the first `INSTALL.bat` (npm packages, including the prebuilt `better-sqlite3` binary).

1. Unzip anywhere (e.g. `C:\KayronERP`; avoid folders needing admin rights).
2. *Optional – migrating v2.0:* copy v2's `kayron_farms.sqlite` into `data\` before step 3.
3. Double-click `INSTALL.bat`. It creates `.env`, installs, builds, backs up any existing v3 database, migrates, and imports v2 data if present.
4. Edit `.env`: set `APP_MODE=production` for real use (default `demo` shows a demo banner), optionally set `ADMIN_PASSWORD`.
5. `START.bat`, then open http://127.0.0.1:3000. Use `STOP.bat` to stop.
6. `BACKUP.bat` any time; scheduled backups run while the server runs (`BACKUP_INTERVAL_HOURS`, `BACKUP_RETENTION`). `RESTORE.bat` restores (stop first).

> The `.bat` files were written for Windows but could **not** be executed in the Linux build environment. The Node commands they call (`migrate`, `backup`, `restore`, `import-v2`) were tested on Linux; please report any Windows-specific problem.

## Demo data
`npm run seed-demo` (after build) loads sample farms, stock and journals; users `md, groupmgr, fm1, fm2, accountant, store1, auditor, sysadmin`, password `Demo@Kayron2026`. Never use this on a database holding real records.

## Docker (untested)
`Dockerfile` and `docker-compose.yml` are provided but were not built or run (no Docker daemon available). Review, set `ADMIN_PASSWORD`, add an HTTPS proxy.

## Upgrades
Migrations are versioned and checksummed; an edited, already-applied migration is refused. Always take a backup first (INSTALL.bat does this automatically when a database exists).
