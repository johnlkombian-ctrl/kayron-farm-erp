import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { z } from 'zod';
import { HttpError, bad } from './errors';

export const w = (fn: (req: Request, res: Response) => void): RequestHandler => (req, res, next) => { try { fn(req, res); } catch (e) { next(e); } };
export function parse<S extends z.ZodTypeAny>(schema: S, data: unknown): z.output<S> {
  const r = schema.safeParse(data);
  if (!r.success) throw bad(r.error.issues.map(i => `${i.path.join('.') || 'request'}: ${i.message}`).join('; '));
  return r.data;
}
export const id = (req: Request, name = 'id'): number => { const n = Number(req.params[name]); if (!Number.isInteger(n) || n <= 0) throw bad('Invalid id.'); return n; };
export const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD');
export const optStr = z.string().trim().max(500).nullish().transform(v => (v === '' ? null : v ?? null));
export function errorHandler(err: any, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, code: err.code, ...(err.extra || {}) });
  if (err?.code?.startsWith?.('SQLITE_CONSTRAINT')) {
    const m = String(err.message || '');
    if (err.code === 'SQLITE_CONSTRAINT_TRIGGER') return res.status(409).json({ error: m, code: 'INTEGRITY' });
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE' || err.code === 'SQLITE_CONSTRAINT_PRIMARYKEY') return res.status(409).json({ error: 'A record with that unique value already exists.', code: 'DUPLICATE' });
    if (err.code === 'SQLITE_CONSTRAINT_FOREIGNKEY') return res.status(409).json({ error: 'This record is linked to other records, or refers to one that does not exist.', code: 'FOREIGN_KEY' });
    return res.status(400).json({ error: 'The data violates a database rule: ' + m.replace(/^CHECK constraint failed: /, ''), code: 'CONSTRAINT' });
  }
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Malformed JSON.' });
  console.error('[error]', err);
  res.status(500).json({ error: 'Unexpected server error.' });
}
