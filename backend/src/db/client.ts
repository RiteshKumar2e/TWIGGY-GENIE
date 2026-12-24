import { createClient, type Client } from '@libsql/client';
import { drizzle, type LibSQLDatabase } from 'drizzle-orm/libsql';
import { env } from '../config/env.js';
import * as schema from './schema.js';

/**
 * fetch with a deadline for every request to Turso (the client sends each statement / pipeline as one
 * HTTPS request). Without it a dropped or very slow network left requests hanging for minutes (seen
 * live: 289 s), holding up API answers and the simulator. The request is really cancelled, and the
 * caller gets an error it already handles. `ms <= 0` keeps the plain fetch.
 */
export function timedFetch(ms: number): ((req: Request) => Promise<Response>) | undefined {
  if (!(ms > 0)) return undefined;
  return (req: Request) => {
    const deadline = AbortSignal.timeout(ms);
    return fetch(new Request(req, { signal: req.signal ? AbortSignal.any([req.signal, deadline]) : deadline }));
  };
}

/** Single hosted Turso connection shared by the process. */
export const libsql: Client = createClient({
  url: env.DATABASE_URL,
  authToken: env.DATABASE_AUTH_TOKEN,
  fetch: timedFetch(env.DB_REQUEST_TIMEOUT_MS),
});

export const db: LibSQLDatabase<typeof schema> = drizzle(libsql, { schema });
export type Db = typeof db;
export { schema };
