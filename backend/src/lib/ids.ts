import { randomBytes, randomUUID, createHash } from 'node:crypto';

export const newId = (prefix: string): string => `${prefix}_${randomUUID().replace(/-/g, '')}`;

/** 256-bit cryptographically secure, URL-safe confirmation token. */
export const newConfirmationId = (): string => `cnf_${randomBytes(32).toString('base64url')}`;

export const sha256 = (input: string): string => createHash('sha256').update(input).digest('hex');

/** Deterministic JSON (sorted keys) so equal snapshots always hash identically. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function parseJsonArray(text: string | null | undefined): string[] | null {
  if (text === null || text === undefined) return null;
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : null;
  } catch {
    return null;
  }
}
