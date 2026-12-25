import { randomUUID } from 'node:crypto';
import type { Request, Response, NextFunction, ErrorRequestHandler } from 'express';
import { isAppError } from '../lib/errors.js';
import { describeCauses, isTransientDbError } from '../lib/dbErrors.js';
import { logger } from '../lib/logger.js';
import { recordGuardrail } from '../services/guardrailLog.service.js';

export function requestId(req: Request, res: Response, next: NextFunction) {
  const incoming = req.headers['x-request-id'];
  const id = typeof incoming === 'string' && /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID();
  req.requestId = id;
  res.setHeader('X-Request-Id', id);
  const started = Date.now();
  res.on('finish', () => {
    logger.info('http', { rid: id, method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - started });
  });
  next();
}

export function notFound(req: Request, res: Response) {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: `No route for ${req.method} ${req.path}` }, request_id: req.requestId });
}

/** Last-resort handler: structured errors out, stack traces only in logs. */
export const errorHandler: ErrorRequestHandler = async (err, req, res, _next) => {
  if (isAppError(err)) {
    // Customer refusals from the website feed the admin guardrail monitor (admin actions do not).
    if (req.user && !req.originalUrl.startsWith('/api/admin')) {
      await recordGuardrail({ userId: req.user.id, code: err.code, channel: 'web', tool: `${req.method} ${(req.baseUrl ?? '') + (req.route?.path ?? req.path)}`, message: err.message, details: err.details });
    }
    res.status(err.status).json({
      error: { code: err.code, message: err.message, ...(err.details !== undefined ? { details: err.details } : {}) },
      request_id: req.requestId,
    });
    return;
  }
  const e = err as { type?: string; status?: number };
  if (e?.type === 'entity.parse.failed') {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Malformed JSON body.' }, request_id: req.requestId });
    return;
  }
  if (e?.type === 'entity.too.large') {
    res.status(413).json({ error: { code: 'VALIDATION_ERROR', message: 'Request body too large.' }, request_id: req.requestId });
    return;
  }
  // The database briefly out of reach (deadline, dropped connection): a retryable 503, not a bug.
  if (isTransientDbError(err)) {
    logger.warn('http.db_unavailable', { rid: req.requestId, path: req.path, causes: describeCauses(err) });
    if (!res.headersSent) {
      res.setHeader('Retry-After', '2');
      res.status(503).json({ error: { code: 'SERVICE_UNAVAILABLE', message: 'The service is busy for a moment. Please try again.' }, request_id: req.requestId });
    }
    return;
  }
  logger.error('http.unhandled', { rid: req.requestId, error: err instanceof Error ? err.message : String(err), causes: describeCauses(err).slice(1), stack: err instanceof Error ? err.stack : undefined });
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong.' }, request_id: req.requestId });
};
