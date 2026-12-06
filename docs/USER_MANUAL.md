# User Manual — KAYRON FARMS ERP v3.0

## Signing in
Open the address your administrator gives you, enter username and password (and the 6-digit authenticator code if MFA is on). First sign-in forces a new password. After 5 wrong attempts the account locks for 15 minutes; an administrator can unlock it.

## Navigating
The left menu has 20 groups. Items marked **soon** open a "Planned" page that states what the future module will cover — there is nothing behind them yet. You only see items your role may use. On a phone the menu opens from the ☰ button. The farm selector (top) narrows dashboards and stock lists to one farm.

## Every table
Search box, **CSV** export of what is shown, **Print**. (PDF and Excel export are not available.)

## Inventory
- **Items** – master list (SKU, category, unit, reorder level, batch/expiry tracking, medicine flag).
- **Receive stock** – choose warehouse and item, quantity, unit cost; items that track expiry need a batch and expiry date. Posting creates a stock ledger entry and a journal automatically.
- **Issue stock** – leave the batch on *Automatic* to use the earliest-expiry (FEFO) batch; expired or recalled batches cannot be issued, but can be written off with reason *Expired/Damage/Spoilage*.
- **Transfers** – same-farm moves happen at once. Between farms: create → another authorised person approves → dispatch → destination receives. Stock is "in transit" meanwhile; it is never income.
- **Adjustments / Stocktake** – enter counted quantities, preview variances, submit. Small adjustments post immediately; larger ones wait for a different approver.
- **Stock ledger** – every movement, immutable. **Valuation** – value by item/warehouse using the company method (FIFO or weighted average). **Alerts** – low stock, expiring in 30 days, expired, recalled. **Medicine batches and recalls** – recall a batch to block it.

## Accounting
- **Chart of accounts**, **cost centres**, **financial periods** (close/reopen with reason).
- **Journals** – save as draft, post when balanced. Posted journals cannot be edited: **Reverse** them (reason required).
- **Vouchers** – cash/bank payments and receipts.
- **Financial statements** – trial balance, income statement, balance sheet, general ledger, for all farms or one.
Stock transactions post their own journals; do not re-enter them by hand.

## My account
Change password; set up two-factor authentication with any authenticator app.

## What is not available yet
Crops, poultry, livestock, veterinary cases, procurement, sales/invoicing, receivables/payables, HR, payroll, equipment, quality, weather, AI assistant, offline/mobile capture, budgets, bank reconciliation, fixed assets. See KNOWN_LIMITATIONS.md.
