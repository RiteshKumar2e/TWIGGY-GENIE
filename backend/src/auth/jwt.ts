import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';

const ISSUER = 'twiggy-genie';
const AUDIENCE = 'twiggy-api';

export interface AccessClaims {
  sub: string;
  tv: number;
  kind: 'standard' | 'eval' | 'demo';
}

export function signAccessToken(claims: AccessClaims): { token: string; expiresAt: number } {
  const token = jwt.sign({ tv: claims.tv, kind: claims.kind }, env.JWT_SECRET, {
    algorithm: 'HS256',
    subject: claims.sub,
    issuer: ISSUER,
    audience: AUDIENCE,
    expiresIn: env.JWT_TTL_SECONDS,
  });
  return { token, expiresAt: Math.floor(Date.now() / 1000) + env.JWT_TTL_SECONDS };
}

export function verifyAccessToken(token: string): AccessClaims & { exp: number } {
  try {
    const p = jwt.verify(token, env.JWT_SECRET, {
      algorithms: ['HS256'], // pinned: rejects alg=none and algorithm confusion
      issuer: ISSUER,
      audience: AUDIENCE,
    });
    if (typeof p === 'string' || typeof p.sub !== 'string' || typeof p.tv !== 'number' || typeof p.exp !== 'number') {
      throw new AppError('UNAUTHENTICATED', 'Invalid access token.');
    }
    const kind = p.kind === 'eval' || p.kind === 'demo' ? p.kind : 'standard';
    return { sub: p.sub, tv: p.tv, kind, exp: p.exp };
  } catch (e) {
    if (e instanceof AppError) throw e;
    if (e instanceof jwt.TokenExpiredError) throw new AppError('TOKEN_EXPIRED', 'Access token has expired.');
    throw new AppError('UNAUTHENTICATED', 'Invalid access token.');
  }
}
