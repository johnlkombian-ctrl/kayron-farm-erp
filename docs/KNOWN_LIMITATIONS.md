# Known Limitations and Honest Status — v3.0.0

## Delivered (with automated tests, 81 passing)
Release 1 *(partial)* – security/RBAC/farm isolation/audit/MFA/backup; Release 6 – inventory and warehousing; Release 9 *(partial)* – general ledger, journals, vouchers, periods, trial balance, income statement, balance sheet, general ledger report; v2 import.

## NOT built (navigation shows "Planned" pages only)
Releases 2–5, 7, 8, 10–20: crop management, poultry, livestock, veterinary/biosecurity, procurement, sales/customers, HR, payroll, equipment/maintenance, quality assurance, weather/irrigation, business intelligence, AI assistant, mobile/offline/GPS, and the remaining hardening/release items. No data, forms or endpoints exist for them.

## Gaps inside delivered areas
- **Accounting:** no AR/AP ageing or cash-flow statement (need sub-ledgers), no budgets, bank reconciliation, fixed assets/depreciation, year-end closing entries (balance sheet shows unclosed earnings), no multi-currency/tax.
- **Platform:** generic approval engine only exists for stock adjustments and transfers; departments exist in the schema but have no screens; no notifications (email/SMS); no file attachments.
- **Exports:** CSV and browser print only; no PDF/Excel export.
- **Payroll rates:** none are pre-filled. Ghana PAYE/SSNIT rates must be loaded from current official publications when payroll is built.
- **Integrations:** none are live (Mobile Money, bank, SMS, weather, AI). Statuses are manual notes.
- **Stack:** SQL migrations instead of Prisma (see ARCHITECTURE.md). SQLite suits a single site/server with modest concurrency, not a multi-server cluster.
- **Windows scripts and Docker** are untested (built on Linux). Browser checks were done in Chrome at desktop and phone widths; no Edge/Firefox/Safari/real-device testing; accessibility (keyboard, focus, reduced motion, labels) was designed in but not audited with assistive technology.
- **v2 import** was verified with a database built from the v2 schema, not with production data.
- **Security:** no external penetration test; no HTTPS built in; backups not encrypted or sent off-site.
- Performance was measured only on small data (2,000 stock postings with journals ≈ 1.4 s; reports ≈ 60 ms).
- Some seeded roles (HR, Procurement, Sales, Equipment, QA, Field Worker) are placeholders with minimal rights until their modules exist.
