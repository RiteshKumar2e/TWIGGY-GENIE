import { migrate } from 'drizzle-orm/libsql/migrator';
import { db, libsql } from '../src/db/client.js';

/** Applies pending SQL migrations from ./drizzle to the Turso database. Safe to rerun. */
await migrate(db, { migrationsFolder: './drizzle' });
const rows = await libsql.execute("select name from sqlite_master where type='table' and name not like 'sqlite_%' and name not like '__drizzle%' order by name");
console.log(`Migrations applied. Tables (${rows.rows.length}): ${rows.rows.map((r) => r.name).join(', ')}`);
libsql.close();
