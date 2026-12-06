import path from 'node:path';
import dotenv from 'dotenv';
dotenv.config({ quiet: true } as any);

export const ROOT = path.resolve(__dirname, '../..');
export type AppMode = 'development' | 'demo' | 'production';
const rawMode = (process.env.APP_MODE || 'demo').toLowerCase();

export const config = {
  version: '3.0.0',
  mode: (['development', 'demo', 'production'].includes(rawMode) ? rawMode : 'demo') as AppMode,
  trustProxy: String(process.env.TRUST_PROXY || 'false') === 'true',
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || '127.0.0.1',
  dataDir: path.resolve(ROOT, process.env.DATA_DIR || './data'),
  adminPassword: process.env.ADMIN_PASSWORD || '',
  cookieSecure: String(process.env.COOKIE_SECURE || 'false') === 'true',
  backupEnabled: String(process.env.BACKUP_ENABLED || 'true') === 'true',
  backupIntervalHours: Number(process.env.BACKUP_INTERVAL_HOURS || 24),
  backupRetention: Number(process.env.BACKUP_RETENTION || 14),
  loginRateLimit: Number(process.env.LOGIN_RATE_LIMIT || 30),
  sessionHours: 12,
  idleMinutes: 240,
  lockoutAttempts: 5,
  lockoutMinutes: 15,
};
