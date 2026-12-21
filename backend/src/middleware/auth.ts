import type { Request, Response, NextFunction } from 'express';
import { AppError } from '../lib/errors.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { authenticate, type AuthUser } from '../services/user.service.js';
import { db, schema } from '../db/client.js';
import { eq } from 'drizzle-orm';

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthUser;
    accessToken?: string;
    requestId?: string;
    /** MCP auth context (set only on /mcp). */
    auth?: AuthInfo;
  }
}

/** REST authentication: identity is resolved only from a verified bearer token. */
export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '');
    if (!m?.[1]) throw new AppError('UNAUTHENTICATED', 'Missing bearer token.');
    req.accessToken = m[1].trim();
    req.user = await authenticate(req.accessToken);
    next();
  } catch (e) {
    next(e);
  }
}

/**
 * Public catalogue routes: guests browse without a token. A token that is present must still be
 * valid. A bad or revoked one is rejected, never silently downgraded to guest.
 */
export async function optionalAuth(req: Request, res: Response, next: NextFunction) {
  if (!req.headers.authorization) return next();
  return requireAuth(req, res, next);
}

export async function requireAdmin(req: Request, res: Response, next: NextFunction) {
  try {
    const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '');
    if (!m?.[1]) throw new AppError('UNAUTHENTICATED', 'Missing bearer token.');
    req.accessToken = m[1].trim();
    req.user = await authenticate(req.accessToken);
    const row = await db
      .select({ role: schema.users.role, accountStatus: schema.users.accountStatus })
      .from(schema.users)
      .where(eq(schema.users.id, req.user.id))
      .get();
    if (!row || row.accountStatus !== 'active' || !['admin', 'superadmin'].includes(row.role)) {
      throw new AppError('FORBIDDEN', 'Administrator access required.');
    }
    next();
  } catch (e) {
    next(e);
  }
}

export function currentUser(req: Request): AuthUser {
  if (!req.user) throw new AppError('UNAUTHENTICATED', 'Authentication required.');
  return req.user;
}
