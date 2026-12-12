export const PERMISSIONS: Record<string, string> = {
  'farms.read': 'View farms and locations',
  'farms.write': 'Create and edit farms and locations',
  'users.manage': 'Create users, reset passwords, assign farms',
  'roles.manage': 'Edit roles and permissions',
  'audit.read': 'View audit trail and login events',
  'settings.manage': 'Change company settings and integrations',
  'backup.manage': 'Create, verify and list backups',
  'inventory.read': 'View inventory, stock and ledger',
  'inventory.items': 'Create and edit item master data',
  'inventory.receive': 'Receive stock',
  'inventory.issue': 'Issue stock to production',
  'inventory.transfer': 'Create and process stock transfers',
  'inventory.adjust': 'Request stock adjustments and stocktakes',
  'inventory.approve': 'Approve adjustments and inter-farm transfers',
  'inventory.recall': 'Recall or release batches',
  'accounting.read': 'View ledger, journals and chart of accounts',
  'accounting.journal': 'Prepare draft journals',
  'accounting.post': 'Post and reverse journals',
  'accounting.voucher': 'Create payment and receipt vouchers',
  'accounting.coa': 'Manage chart of accounts and cost centres',
  'accounting.periods': 'Close and reopen financial periods',
  'crops.read': 'View fields, crop cycles, activities and harvests',
  'crops.write': 'Record crop cycles, field activities, inputs and harvests',
  'poultry.read': 'View flocks, daily records and hatchery',
  'poultry.write': 'Record flocks, daily records, feed, eggs and hatchery batches',
  'livestock.read': 'View animals, weights, moves and breeding',
  'livestock.write': 'Register animals and record weights, moves and breeding',
  'vet.read': 'View health cases, treatments and vaccination plans',
  'vet.write': 'Record health cases, treatments and vaccinations',
  'reports.read': 'View reports and dashboard',
  'reports.export': 'Export reports',
};
const ALL = Object.keys(PERMISSIONS);
const READ_ALL = ALL.filter(p => p.endsWith('.read'));
const INV_OPS = ['inventory.read', 'inventory.receive', 'inventory.issue', 'inventory.transfer', 'inventory.adjust'];
const PROD_ALL = ['crops.read', 'crops.write', 'poultry.read', 'poultry.write', 'livestock.read', 'livestock.write', 'vet.read', 'vet.write'];
const PROD_READ = ['crops.read', 'poultry.read', 'livestock.read', 'vet.read'];

export interface RoleDef { name: string; description: string; permissions: string[]; allFarms: boolean }
export const SYSTEM_ROLES: RoleDef[] = [
  { name: 'Managing Director', description: 'Owner-level access to all enterprise information', permissions: ALL, allFarms: true },
  { name: 'Group Farm Manager', description: 'Oversees all farms', allFarms: true,
    permissions: ['farms.read', 'farms.write', ...INV_OPS, 'inventory.items', 'inventory.approve', 'inventory.recall', 'accounting.read', 'reports.read', 'reports.export', 'audit.read', ...PROD_ALL] },
  { name: 'Farm Manager', description: 'Manages assigned farms', allFarms: false,
    permissions: ['farms.read', ...INV_OPS, 'inventory.approve', 'accounting.read', 'reports.read', 'reports.export', ...PROD_ALL] },
  { name: 'Crop Supervisor', description: 'Crop operations', allFarms: false, permissions: ['farms.read', 'inventory.read', 'inventory.issue', 'reports.read', 'crops.read', 'crops.write'] },
  { name: 'Poultry Supervisor', description: 'Poultry operations', allFarms: false, permissions: ['farms.read', 'inventory.read', 'inventory.issue', 'reports.read', 'poultry.read', 'poultry.write', 'vet.read'] },
  { name: 'Livestock Supervisor', description: 'Livestock operations', allFarms: false, permissions: ['farms.read', 'inventory.read', 'inventory.issue', 'reports.read', 'livestock.read', 'livestock.write', 'vet.read'] },
  { name: 'Veterinary Officer', description: 'Veterinary and biosecurity', allFarms: false, permissions: ['farms.read', 'inventory.read', 'inventory.issue', 'inventory.recall', 'vet.read', 'vet.write', 'poultry.read', 'livestock.read'] },
  { name: 'Accountant', description: 'Accounting and finance', allFarms: true,
    permissions: ['farms.read', 'inventory.read', 'accounting.read', 'accounting.journal', 'accounting.post', 'accounting.voucher', 'accounting.coa', 'accounting.periods', 'reports.read', 'reports.export'] },
  { name: 'Storekeeper', description: 'Warehouse and stores', allFarms: false, permissions: ['farms.read', ...INV_OPS, 'inventory.items'] },
  { name: 'Procurement Officer', description: 'Purchasing and suppliers', allFarms: false, permissions: ['farms.read', 'inventory.read', 'inventory.items', 'reports.read'] },
  { name: 'Sales Officer', description: 'Sales and customers', allFarms: false, permissions: ['farms.read', 'inventory.read', 'reports.read'] },
  { name: 'HR Officer', description: 'Human resources', allFarms: false, permissions: ['farms.read'] },
  { name: 'Equipment Officer', description: 'Equipment and maintenance', allFarms: false, permissions: ['farms.read', 'inventory.read', 'inventory.issue'] },
  { name: 'Quality Assurance Officer', description: 'Quality and food safety', allFarms: false, permissions: ['farms.read', 'inventory.read', 'inventory.recall', 'reports.read', ...PROD_READ] },
  { name: 'Field Worker', description: 'Field data capture', allFarms: false, permissions: ['inventory.read', 'crops.read', 'poultry.read', 'livestock.read'] },
  { name: 'Auditor', description: 'Read-only audit access', allFarms: true, permissions: [...READ_ALL, 'audit.read', 'reports.export'] },
  { name: 'System Administrator', description: 'Technical administration only (no financial posting)', allFarms: false,
    permissions: ['farms.read', 'farms.write', 'users.manage', 'roles.manage', 'audit.read', 'settings.manage', 'backup.manage'] },
];
export const LEGACY_READONLY_ROLE: RoleDef = { name: 'Read Only (legacy v2)', description: 'Migrated from v2.0 Read Only accounts', allFarms: true, permissions: READ_ALL };
