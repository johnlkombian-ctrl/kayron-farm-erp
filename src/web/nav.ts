export interface NavItem { label: string; path: string; perm?: string[]; planned?: string }
export interface NavGroup { id: string; label: string; icon: string; section: string; items: NavItem[] }
/** Sidebar sections, in order (modelled on how leading farm systems group work: daily operations first, back office after). */
export const SECTIONS = ['Overview', 'Production', 'Stock and trade', 'Money', 'People and assets', 'Insights', 'System'];
const P = (label: string, release: string, key: string): NavItem => ({ label, path: `/planned/${key}`, planned: release });
export const NAV: NavGroup[] = [
  { id: 'dash', label: 'Home', icon: 'home', section: 'Overview', items: [{ label: 'Farm dashboard', path: '/dashboard', perm: ['reports.read'] }] },
  { id: 'org', label: 'Farms', icon: 'farm', section: 'Overview', items: [{ label: 'Farms and locations', path: '/farms', perm: ['farms.read'] }, { label: 'Inter-farm transfers', path: '/inventory/transfers', perm: ['inventory.read'] }] },
  { id: 'crop', label: 'Crops', icon: 'crop', section: 'Production', items: [{ label: 'Crop cycles and harvests', path: '/crops/cycles', perm: ['crops.read'] }, { label: 'Fields and crops', path: '/crops/fields', perm: ['crops.read'] }] },
  { id: 'poultry', label: 'Poultry', icon: 'poultry', section: 'Production', items: [{ label: 'Flocks and daily records', path: '/poultry/flocks', perm: ['poultry.read'] }, { label: 'Hatchery', path: '/poultry/hatchery', perm: ['poultry.read'] }] },
  { id: 'livestock', label: 'Livestock', icon: 'livestock', section: 'Production', items: [{ label: 'Animal register', path: '/livestock/animals', perm: ['livestock.read'] }, { label: 'Breeding and births', path: '/livestock/breeding', perm: ['livestock.read'] }] },
  { id: 'vet', label: 'Animal health', icon: 'vet', section: 'Production', items: [{ label: 'Medicine batches and recalls', path: '/inventory/batches', perm: ['inventory.read'] }, { label: 'Health cases and treatments', path: '/vet/cases', perm: ['vet.read'] }, { label: 'Vaccinations and withdrawals', path: '/vet/vaccinations', perm: ['vet.read'] }] },
  { id: 'inv', label: 'Inventory', icon: 'box', section: 'Stock and trade', items: [
    { label: 'Items', path: '/inventory/items', perm: ['inventory.read'] }, { label: 'Stock on hand', path: '/inventory/stock', perm: ['inventory.read'] },
    { label: 'Receive stock', path: '/inventory/receive', perm: ['inventory.receive'] }, { label: 'Issue stock', path: '/inventory/issue', perm: ['inventory.issue'] },
    { label: 'Transfers', path: '/inventory/transfers', perm: ['inventory.read'] }, { label: 'Adjustments', path: '/inventory/adjustments', perm: ['inventory.read'] },
    { label: 'Stocktake', path: '/inventory/stocktake', perm: ['inventory.adjust'] }, { label: 'Stock ledger', path: '/inventory/ledger', perm: ['inventory.read'] },
    { label: 'Valuation', path: '/inventory/valuation', perm: ['inventory.read'] }, { label: 'Alerts', path: '/inventory/alerts', perm: ['inventory.read'] }] },
  { id: 'proc', label: 'Procurement', icon: 'truck', section: 'Stock and trade', items: [{ label: 'Requisitions', path: '/procurement/requisitions', perm: ['procurement.read'] }, { label: 'Purchase orders', path: '/procurement/orders', perm: ['procurement.read', 'procurement.receive'] }, { label: 'Bills and payments', path: '/procurement/bills', perm: ['procurement.read', 'procurement.pay'] }, { label: 'Suppliers', path: '/procurement/suppliers', perm: ['procurement.read', 'procurement.pay'] }] },
  { id: 'sales', label: 'Sales', icon: 'cart', section: 'Stock and trade', items: [{ label: 'Sales orders', path: '/sales/orders', perm: ['sales.read'] }, { label: 'Invoices and payments', path: '/sales/invoices', perm: ['sales.read', 'sales.receive'] }, { label: 'Customers', path: '/sales/customers', perm: ['sales.read', 'sales.receive'] }] },
  { id: 'acc', label: 'Accounting', icon: 'cedi', section: 'Money', items: [
    { label: 'Chart of accounts', path: '/accounting/accounts', perm: ['accounting.read'] }, { label: 'Journals', path: '/accounting/journals', perm: ['accounting.read'] },
    { label: 'Payment and receipt vouchers', path: '/accounting/vouchers', perm: ['accounting.voucher'] }, { label: 'Cost centres', path: '/accounting/cost-centres', perm: ['accounting.read'] },
    { label: 'Financial periods', path: '/accounting/periods', perm: ['accounting.read'] }, { label: 'Financial statements', path: '/accounting/reports', perm: ['reports.read', 'accounting.read'] },
    { label: 'Budgets', path: '/accounting/budgets', perm: ['accounting.read'] }, { label: 'Bank and MoMo reconciliation', path: '/accounting/reconcile', perm: ['accounting.reconcile'] }, { label: 'Fixed assets and depreciation', path: '/equipment/maintenance', perm: ['equipment.read'] }] },
  { id: 'hr', label: 'People', icon: 'people', section: 'People and assets', items: [{ label: 'Employees', path: '/hr/employees', perm: ['hr.read', 'payroll.read'] }, { label: 'Attendance register', path: '/hr/attendance', perm: ['hr.read'] }, { label: 'Leave', path: '/hr/leave', perm: ['hr.read'] }] },
  { id: 'payroll', label: 'Payroll', icon: 'wallet', section: 'People and assets', items: [{ label: 'Payroll runs and payslips', path: '/payroll/runs', perm: ['payroll.read'] }, { label: 'PAYE, SSNIT and settings', path: '/payroll/settings', perm: ['payroll.read', 'payroll.settings'] }] },
  { id: 'equip', label: 'Equipment', icon: 'gear', section: 'People and assets', items: [{ label: 'Equipment register', path: '/equipment/assets', perm: ['equipment.read'] }, { label: 'Maintenance, fuel and depreciation', path: '/equipment/maintenance', perm: ['equipment.read'] }] },
  { id: 'qa', label: 'Quality', icon: 'check', section: 'People and assets', items: [{ label: 'Inspections', path: '/quality/inspections', perm: ['quality.read'] }, { label: 'Non-conformances (NCRs)', path: '/quality/ncrs', perm: ['quality.read'] }, { label: 'Checklists', path: '/quality/checklists', perm: ['quality.read'] }, { label: 'Batch recalls', path: '/inventory/batches', perm: ['inventory.read'] }] },
  { id: 'wx', label: 'Weather and water', icon: 'cloud', section: 'People and assets', items: [{ label: 'Weather, water and soil', path: '/weather', perm: ['weather.read'] }] },
  { id: 'rep', label: 'Reports', icon: 'chart', section: 'Insights', items: [{ label: 'Inventory valuation', path: '/inventory/valuation', perm: ['inventory.read'] }, { label: 'Financial statements', path: '/accounting/reports', perm: ['reports.read', 'accounting.read'] }, { label: 'Farm performance reports', path: '/reports', perm: ['reports.read', 'crops.read', 'poultry.read', 'sales.read', 'procurement.read', 'payroll.read', 'equipment.read'] }] },
  { id: 'ai', label: 'AI assistant', icon: 'spark', section: 'Insights', items: [{ label: 'Ask your farm records', path: '/assistant', perm: ['ai.use'] }] },
  { id: 'mobile', label: 'Field app', icon: 'phone', section: 'Insights', items: [{ label: 'Field capture (works offline)', path: '/field', perm: ['weather.write', 'poultry.write', 'crops.write', 'livestock.write'] }] },
  { id: 'admin', label: 'Admin', icon: 'shield', section: 'System', items: [
    { label: 'Users', path: '/admin/users', perm: ['users.manage'] }, { label: 'Roles and permissions', path: '/admin/roles', perm: ['roles.manage', 'users.manage'] },
    { label: 'Audit trail', path: '/admin/audit', perm: ['audit.read'] }, { label: 'Backups', path: '/admin/backups', perm: ['backup.manage'] }, { label: 'Integrations', path: '/admin/integrations', perm: ['settings.manage'] }] },
  { id: 'set', label: 'Settings', icon: 'sliders', section: 'System', items: [{ label: 'Company and valuation', path: '/settings/company', perm: ['settings.manage'] }, { label: 'My account and security', path: '/settings/account' }] },
];
export const PLANNED: Record<string, { title: string; release: string; scope: string[] }> = {
  crops: { title: 'Crop register and field management', release: 'Release 2', scope: ['Crop register and configurable crops', 'Fields, plots, GPS boundaries, soil data', 'Crop planning to harvest workflow with automatic input costing from Inventory'] },
  'crop-cycles': { title: 'Crop cycles and harvests', release: 'Release 2', scope: ['Planting, germination, spraying, field inspections', 'Harvest recording with yield per acre/hectare and cost per kg/tonne', 'Harvest receipt into warehouse stock'] },
  poultry: { title: 'Poultry flocks and daily records', release: 'Release 3', scope: ['Flock register, mortality, feed and water', 'FCR, livability, hen-day production', 'Feed issues from Inventory charged to the batch'] },
  eggs: { title: 'Egg production and hatchery', release: 'Release 3', scope: ['Egg grading and tray stock', 'Incubation, candling, hatchability', 'Chick classification and sales'] },
  livestock: { title: 'Animal register and herds', release: 'Release 4', scope: ['Individual animals with QR/barcode', 'Weights, movements, herd valuation'] },
  breeding: { title: 'Breeding and genealogy', release: 'Release 4', scope: ['Mating, insemination, pregnancy, births', 'Parentage and breeding history'] },
  vet: { title: 'Veterinary cases and vaccination', release: 'Release 5', scope: ['Health cases, treatments, vaccination schedules (configurable, for review by qualified veterinary staff)', 'Withdrawal-period holds on animal products', 'Quarantine and outbreak reporting'] },
  procurement: { title: 'Procurement', release: 'Release 7', scope: ['Requisition, quotation comparison, purchase order, goods received, invoice matching, payment', 'Approval thresholds and duplicate-payment prevention'] },
  suppliers: { title: 'Suppliers', release: 'Release 7', scope: ['Supplier register, balances, performance'] },
  sales: { title: 'Customers and sales orders', release: 'Release 8', scope: ['Customers, price lists, orders, stock reservation, dispatch', 'Mobile Money integration points (not live without provider credentials)'] },
  invoices: { title: 'Invoices and customer payments', release: 'Release 8', scope: ['Invoices, receipts, credit notes, receivable ageing'] },
  'finance-more': { title: 'Budgets, bank reconciliation, fixed assets', release: 'Release 9 (remaining parts)', scope: ['Budget versus actual', 'Bank reconciliation', 'Fixed assets and depreciation', 'Cash-flow statement and AR/AP ageing (need Release 7-8 sub-ledgers)'] },
  hr: { title: 'Human resources', release: 'Release 10', scope: ['Employee records, attendance, leave, training'] },
  payroll: { title: 'Payroll', release: 'Release 10', scope: ['Configurable PAYE and SSNIT tables — no rates are pre-filled; they must be entered from current official GRA/SSNIT publications'] },
  equipment: { title: 'Equipment and maintenance', release: 'Release 11', scope: ['Asset register, usage, fuel, maintenance reminders'] },
  quality: { title: 'Quality assurance and food safety', release: 'Release 12', scope: ['Inspections, rejections, non-conformance, traceability reports (batch recall flags already exist in Inventory)'] },
  weather: { title: 'Weather, soil and irrigation', release: 'Release 13', scope: ['Weather provider integration (needs a provider and credentials)', 'Soil tests, irrigation schedules and water use'] },
  analytics: { title: 'Business intelligence', release: 'Release 15', scope: ['Cross-module performance and profitability analytics'] },
  ai: { title: 'AI farm assistant', release: 'Release 16', scope: ['Permission-aware questions over farm records, with sources and period shown', 'Requires an AI service configured by the administrator'] },
  mobile: { title: 'Mobile, offline and GPS', release: 'Release 17', scope: ['Offline queue with duplicate and conflict handling', 'GPS-tagged inspections, QR scanning'] },
};
