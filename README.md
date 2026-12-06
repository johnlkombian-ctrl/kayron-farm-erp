# KAYRON FARMS ERP v3.0 — Enterprise Edition (partial release)

An integrated farm ERP: security and farm isolation, **inventory and warehousing** (FIFO/WAC, batches, expiry, recalls, adjustments, inter-farm transfers) and **double-entry accounting** (journals, vouchers, periods, trial balance, income statement, balance sheet), with an import path from KAYRON FARMS v2.0.

> **Status:** this release delivers Releases 1 (part), 6 and 9 (part) of a 20-release plan. Crop, poultry, livestock, veterinary, procurement, sales, HR/payroll, equipment, QA, weather, AI and mobile modules are **not built** and appear only as labelled "Planned" pages. Read `RELEASE_REPORT.md` and `docs/KNOWN_LIMITATIONS.md`.

## Quick start (Windows 11)
1. Install Node.js 20/22 LTS (64-bit).
2. Unzip; (optional) put v2's `kayron_farms.sqlite` in `data\`.
3. Run `INSTALL.bat`, set `APP_MODE=production` in `.env`, run `START.bat`.
4. Open http://127.0.0.1:3000 — first-run admin password is in `data\first-run-credentials.txt`.

Other scripts: `STOP.bat`, `BACKUP.bat`, `RESTORE.bat`.

## Developers
```
npm install
npm run typecheck
npm test            # 81 tests on temporary databases
npm run build
npm run seed-demo   # sample data (demo mode only)
npm start
```

## Contents
`src/server` API and services · `src/web` React UI · `migrations` SQL schema · `tests` · `docs` (Architecture, API, User/Admin manuals, Deployment, Security, Known limitations, v2 audit report) · `original_v2/` untouched v2.0 ZIP · Dockerfile (untested).
