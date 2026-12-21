import { createClient, type Client } from '@libsql/client';
import { drizzle, type LibSQLDatabase } from 'drizzle-orm/libsql';
import { env } from '../config/env.js';
import * as schema from './schema.js';

/** Single hosted Turso connection shared by the process. */
export const libsql: Client = createClient({
  url: env.DATABASE_URL,
  authToken: env.DATABASE_AUTH_TOKEN,
});

export const db: LibSQLDatabase<typeof schema> = drizzle(libsql, { schema });
export type Db = typeof db;
export { schema };
