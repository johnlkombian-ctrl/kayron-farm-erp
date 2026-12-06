import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
process.env.LOGIN_RATE_LIMIT = '100000';
process.env.APP_MODE = 'demo';
process.env.BACKUP_ENABLED = 'false';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kayron-data-'));
