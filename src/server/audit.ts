import type { Request } from 'express';
import { DB } from './db';
import { AuthUser } from './security';

export interface AuditCtx { user?: { id: number; username: string } | null; ip?: string }
export function ctxOf(req: Request): AuditCtx { return { user: req.user ? { id: req.user.id, username: req.user.username } : null, ip: req.ip }; }
export function audit(db: DB, ctx: AuditCtx, action: string, entity: string | null, entityId: string | number | null,
  opts: { farmId?: number | null; before?: unknown; after?: unknown } = {}) {
  db.prepare('INSERT INTO audit_log(user_id,username,action,entity,entity_id,farm_id,before_json,after_json,ip) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(ctx.user?.id ?? null, ctx.user?.username ?? null, action, entity, entityId == null ? null : String(entityId), opts.farmId ?? null,
      opts.before === undefined ? null : JSON.stringify(opts.before), opts.after === undefined ? null : JSON.stringify(opts.after), ctx.ip ?? null);
}
export type { AuthUser };
