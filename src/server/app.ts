import express from 'express';
import helmet from 'helmet';
import path from 'node:path';
import fs from 'node:fs';
import { DB } from './db';
import { config, ROOT } from './config';
import { HttpError } from './errors';
import { errorHandler } from './http';
import { authMiddleware, csrfGuard } from './security';
import { authRoutes, publicAuthRoutes } from './routes/auth';
import { adminRoutes } from './routes/admin';
import { farmRoutes } from './routes/farms';
import { inventoryRoutes } from './routes/inventory';
import { accountingRoutes } from './routes/accounting';
import { dashboardRoutes } from './routes/dashboard';
import { productionRoutes } from './routes/production';
import { tradeRoutes } from './routes/trade';
import { peopleRoutes } from './routes/people';
import { assetRoutes } from './routes/assets';
import { weatherRoutes } from './routes/weather';
import { financeRoutes } from './routes/finance';
import { insightRoutes, idempotency } from './routes/insights';

export function createApp(db: DB) {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);
  app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:'], connectSrc: ["'self'"], objectSrc: ["'none'"], frameAncestors: ["'none'"] } } }));
  app.use(express.json({ limit: '1mb' }));
  const api = express.Router();
  api.use(csrfGuard);
  api.get('/system/info', (_req, res) => res.json({ app: 'KAYRON FARMS ERP', version: config.version, mode: config.mode }));
  api.use('/auth', publicAuthRoutes(db));
  api.use(authMiddleware(db));
  api.use(idempotency(db));
  api.use('/auth', authRoutes(db));
  api.use('/', adminRoutes(db));
  api.use('/', farmRoutes(db));
  api.use('/inventory', inventoryRoutes(db));
  api.use('/accounting', accountingRoutes(db));
  api.use('/', dashboardRoutes(db));
  api.use('/', productionRoutes(db));
  api.use('/', tradeRoutes(db));
  api.use('/', peopleRoutes(db));
  api.use('/', assetRoutes(db));
  api.use('/', weatherRoutes(db));
  api.use('/', financeRoutes(db));
  api.use('/', insightRoutes(db));
  api.use((_req, _res, next) => next(new HttpError(404, 'Unknown API endpoint.')));
  app.use('/api', api);
  const web = path.join(ROOT, 'dist', 'web');
  if (fs.existsSync(web)) {
    app.use(express.static(web, { index: false, maxAge: '1h' }));
    app.get('*', (_req, res) => res.sendFile(path.join(web, 'index.html')));
  }
  app.use(errorHandler);
  return app;
}
