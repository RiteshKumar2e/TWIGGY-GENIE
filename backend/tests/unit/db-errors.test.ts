import express from 'express';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { describeCauses, isTransientDbError } from '../../src/lib/dbErrors.js';
import { errorHandler, requestId } from '../../src/middleware/errors.js';

/** What the query layer throws: its own wrapper, the driver's error as the cause. */
const wrapped = (cause: unknown, params = 'usr_123') => Object.assign(new Error(`Failed query: select * from users where id = ?\nparams: ${params}`), { cause });
const withCode = (msg: string, code: string, name = 'Error') => Object.assign(new Error(msg), { code, name });

describe('database errors: transient or a bug', () => {
  it('treats a request deadline, a dropped connection and a DNS failure as transient', () => {
    expect(isTransientDbError(wrapped(new DOMException('The operation was aborted due to timeout', 'TimeoutError')))).toBe(true);
    expect(isTransientDbError(wrapped(Object.assign(new TypeError('fetch failed'), { cause: withCode('read ECONNRESET', 'ECONNRESET') })))).toBe(true);
    expect(isTransientDbError(wrapped(withCode('getaddrinfo ENOTFOUND db.example', 'ENOTFOUND')))).toBe(true);
    expect(isTransientDbError(new DOMException('This operation was aborted', 'AbortError'))).toBe(true);
  });

  it('keeps real query problems as bugs', () => {
    expect(isTransientDbError(wrapped(withCode('UNIQUE constraint failed: users.email', 'SQLITE_CONSTRAINT')))).toBe(false);
    expect(isTransientDbError(wrapped(withCode('no such column: foo', 'SQLITE_ERROR')))).toBe(false);
    expect(isTransientDbError(new Error('Cannot read properties of undefined'))).toBe(false);
  });

  it('is not fooled by user text in the query parameters', () => {
    // The wrapper quotes the parameters: a note saying "timed out" must not make a bug look transient.
    expect(isTransientDbError(wrapped(withCode('CHECK constraint failed', 'SQLITE_CONSTRAINT'), 'my last order timed out'))).toBe(false);
    expect(isTransientDbError(wrapped(new Error('weird driver failure'), 'fetch failed timeout 503'))).toBe(false);
  });

  it('describes every level of the chain for the log', () => {
    const d = describeCauses(wrapped(Object.assign(new TypeError('fetch failed'), { cause: withCode('read ECONNRESET', 'ECONNRESET') })));
    expect(d).toHaveLength(3);
    expect(d[1]).toContain('fetch failed');
    expect(d[2]).toContain('ECONNRESET');
  });
});

describe('error handler', () => {
  async function call(err: unknown) {
    const app = express().use(requestId).get('/x', () => { throw err; }).use(errorHandler);
    const server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    try {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/x`);
      return { status: res.status, retryAfter: res.headers.get('retry-after'), body: await res.json() as { error: { code: string } } };
    } finally {
      server.close();
    }
  }

  it('answers 503 with Retry-After when the database is briefly unreachable', async () => {
    const r = await call(wrapped(new DOMException('The operation was aborted due to timeout', 'TimeoutError')));
    expect(r.status).toBe(503);
    expect(r.retryAfter).toBe('2');
    expect(r.body.error.code).toBe('SERVICE_UNAVAILABLE');
  });

  it('still answers 500 for a bug', async () => {
    const r = await call(wrapped(withCode('UNIQUE constraint failed: users.email', 'SQLITE_CONSTRAINT')));
    expect(r.status).toBe(500);
    expect(r.body.error.code).toBe('INTERNAL');
  });
});
