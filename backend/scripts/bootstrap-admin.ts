import { db, libsql, schema } from '../src/db/client.js';
import { env } from '../src/config/env.js';
import { hashPassword } from '../src/auth/password.js';
import { newId } from '../src/lib/ids.js';
import { eq, sql } from 'drizzle-orm';

if (!env.ADMIN_BOOTSTRAP_EMAIL || !env.ADMIN_BOOTSTRAP_PASSWORD) {
  throw new Error('Set ADMIN_BOOTSTRAP_EMAIL and ADMIN_BOOTSTRAP_PASSWORD before bootstrapping an administrator.');
}

const email = env.ADMIN_BOOTSTRAP_EMAIL.trim().toLowerCase();
const existing = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email)).get();
if (existing) {
  await db.update(schema.users).set({
    role: 'superadmin',
    accountStatus: 'active',
    tokenVersion: sql`${schema.users.tokenVersion} + 1`,
  }).where(eq(schema.users.id, existing.id));
  console.log(`Administrator role ensured for ${email}`);
} else {
  const id = newId('usr');
  await db.batch([
    db.insert(schema.users).values({
      id,
      email,
      passwordHash: await hashPassword(env.ADMIN_BOOTSTRAP_PASSWORD),
      kind: 'standard',
      role: 'superadmin',
      accountStatus: 'active',
    }),
    db.insert(schema.userProfiles).values({ userId: id, displayName: 'Administrator', city: 'Bengaluru' }),
    db.insert(schema.userPreferences).values({ userId: id, diet: 'nonveg', allergensJson: '[]' }),
  ]);
  console.log(`Created initial administrator ${email}`);
}
libsql.close();
