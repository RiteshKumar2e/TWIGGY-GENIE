/**
 * Creates (or refreshes) the shared hackathon demo customer.
 *
 *   npm run db:seed-demo                    create or refresh the account and its profile
 *   npm run db:seed-demo -- --reset-orders  also clear its cart and order history and place fresh ones
 *
 * The account is kind 'demo' and role 'customer': it can never be an administrator. Its starter
 * orders go through the real cart → preview → confirmation → place flow, against real dataset dishes.
 * One-click demo login (POST /api/auth/demo) needs DEMO_LOGIN_ENABLED=true on the server; no
 * credentials are ever sent to the browser.
 */
import { randomBytes } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { db, libsql, schema } from '../src/db/client.js';
import { env } from '../src/config/env.js';
import { hashPassword } from '../src/auth/password.js';
import { newId } from '../src/lib/ids.js';
import { getProfile, updateProfile } from '../src/services/user.service.js';
import { searchRestaurants } from '../src/services/catalog.service.js';
import { addToCart, clearCart } from '../src/services/cart.service.js';
import { listOrders, placeOrder, previewOrder } from '../src/services/order.service.js';

const email = env.DEMO_CUSTOMER_EMAIL.toLowerCase();
const resetOrders = process.argv.includes('--reset-orders');

// Non-personal demo data. The address is a city-centre landmark, not anyone's home.
const PROFILE = {
  displayName: 'Demo Customer',
  city: 'Bengaluru',
  deliveryAddress: 'Demo address · MG Road, Bengaluru 560001',
  diet: 'veg' as const,
  allergens: ['peanut'],
  defaultBudget: 600,
};

let generatedPassword: string | null = null;
let user = await db.select().from(schema.users).where(eq(schema.users.email, email)).get();

if (user && (user.kind !== 'demo' || user.role !== 'customer')) {
  // Never take over a real account (or an admin) that happens to use the configured address.
  throw new Error(`${email} belongs to a ${user.kind}/${user.role} account, not the demo customer. Choose another DEMO_CUSTOMER_EMAIL.`);
}

if (!user) {
  const password = env.DEMO_CUSTOMER_PASSWORD ?? (generatedPassword = randomBytes(18).toString('base64url'));
  const id = newId('usr');
  await db.batch([
    db.insert(schema.users).values({ id, email, passwordHash: await hashPassword(password), kind: 'demo', role: 'customer', accountStatus: 'active' }),
    db.insert(schema.userProfiles).values({ userId: id, displayName: PROFILE.displayName, city: PROFILE.city }),
    db.insert(schema.userPreferences).values({ userId: id, diet: PROFILE.diet, allergensJson: '[]' }),
  ]);
  user = await db.select().from(schema.users).where(eq(schema.users.id, id)).get();
  console.log(`Created demo customer ${email}`);
} else {
  const patch: Partial<typeof schema.users.$inferInsert> = { accountStatus: 'active', role: 'customer' };
  if (env.DEMO_CUSTOMER_PASSWORD) patch.passwordHash = await hashPassword(env.DEMO_CUSTOMER_PASSWORD);
  await db.update(schema.users).set(patch).where(eq(schema.users.id, user.id));
  console.log(`Refreshed demo customer ${email}`);
}
if (!user) throw new Error('Demo user could not be created.');
const userId = user.id;

// Restores the reference profile, so whatever earlier visitors changed is reset.
await updateProfile(userId, PROFILE);

if (resetOrders) {
  const orderIds = (await db.select({ id: schema.orders.id }).from(schema.orders).where(eq(schema.orders.userId, userId)).all()).map((o) => o.id);
  if (orderIds.length) {
    await db.batch([
      db.delete(schema.orderEvents).where(inArray(schema.orderEvents.orderId, orderIds)),
      db.delete(schema.orderItems).where(inArray(schema.orderItems.orderId, orderIds)),
      db.delete(schema.orders).where(eq(schema.orders.userId, userId)),
      db.delete(schema.orderConfirmations).where(eq(schema.orderConfirmations.userId, userId)),
    ]);
  }
  console.log(`Cleared ${orderIds.length} demo orders.`);
}

// A small order history, placed through the genuine confirmation flow.
const existing = await listOrders(userId);
if (existing.orders.length === 0) {
  const found = await searchRestaurants(userId, { city: PROFILE.city, sortBy: 'rating', pageSize: 6 });
  let placed = 0;
  for (const r of found.results) {
    if (placed === 2) break;
    const dish = r.top_matches.find((d) => d.price <= 350);
    if (!dish) continue;
    await clearCart(userId);
    await addToCart(userId, { dishId: dish.dish_id, quantity: 1 });
    const preview = await previewOrder(userId);
    const order = await placeOrder(userId, { confirmationId: preview.confirmation_id });
    console.log(`Placed demo order ${order.order_id}: ${dish.name} from ${r.name} (₹${dish.price})`);
    placed++;
  }
  await clearCart(userId);
} else {
  console.log(`Demo order history kept (${existing.orders.length} orders). Use --reset-orders to start fresh.`);
}

const profile = await getProfile(userId);
console.log(`Profile: ${profile.displayName}, ${profile.city}, diet ${profile.diet}, avoids ${profile.allergens.join(', ') || 'nothing'}, budget ₹${profile.defaultBudget}`);
console.log(`One-click demo login is ${env.DEMO_LOGIN_ENABLED ? 'ENABLED' : 'DISABLED (set DEMO_LOGIN_ENABLED=true to show it)'}.`);
if (generatedPassword) {
  // Shown once, here only. It is stored nowhere but as a bcrypt hash.
  console.log(`\nForm-login password for ${email} (shown once, keep it out of the repo):\n  ${generatedPassword}\n`);
}
libsql.close();
