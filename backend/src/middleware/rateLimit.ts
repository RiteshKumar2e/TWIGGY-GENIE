import { rateLimit, type Options } from 'express-rate-limit';
import { env } from '../config/env.js';

const handler: Options['handler'] = (_req, res) => {
  res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many requests. Please slow down.' } });
};

const make = (limit: number) =>
  rateLimit({ windowMs: 60_000, limit, standardHeaders: 'draft-8', legacyHeaders: false, handler });

export const apiLimiter = make(env.RATE_LIMIT_API_PER_MIN);
export const authLimiter = make(env.RATE_LIMIT_AUTH_PER_MIN);
export const evalTokenLimiter = make(env.RATE_LIMIT_EVAL_TOKEN_PER_MIN);
export const mcpLimiter = make(env.RATE_LIMIT_MCP_PER_MIN);
export const genieLimiter = make(env.RATE_LIMIT_GENIE_PER_MIN);
