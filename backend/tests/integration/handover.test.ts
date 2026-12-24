/**
 * Doorstep hand-over and the customer's avatar choice, end to end through the HTTP API.
 *
 * The hand-over tests rewind an order's timestamps to put the rider at the door, so they run only
 * against a local libSQL test server (see README "Integration tests"), never a hosted database.
 */
import { describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { api, bearer, evalUser, fixtures, hasDb } from './helpers.js';
import { db, schema } from '../../src/db/client.js';
import { env } from '../../src/config/env.js';
import { advanceDueOrders } from '../../src/services/order.service.js';
import { newId } from '../../src/lib/ids.js';

const LOCAL_TEST_DB = hasDb && /^libsql:\/\/(127\.0\.0\.1|localhost)[:/?]/.test(process.env.DATABASE_URL ?? '');
// Long enough that stepping PLACED → OUT_FOR_DELIVERY at step 0 never also finishes the ride.
const LEG = 3_600_000;
const HANDOVER = env.HANDOVER_SECONDS * 1000;

async function codOrderOutForDelivery() {
  const t = await evalUser({ diet: 'veg' });
  expect((await api().post('/api/cart/items').set(bearer(t)).send({ dish_id: fixtures.safeVegDish.id, quantity: 1 })).status).toBe(200);
  const p = await api().post('/api/orders/preview').set(bearer(t));
  const placed = await api().post('/api/checkout/place').set(bearer(t)).send({
    confirmation_id: p.body.confirmation_id, payment_method: 'cod_demo', expected_total: p.body.preview.total,
    idempotency_key: newId('idem').replace(/[^A-Za-z0-9_-]/g, '') + 'xxxxxxxx',
  });
  expect(placed.status).toBe(201);
  const id = placed.body.order.order_id as string;
  // PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY (step 0, but never past the ride).
  for (let i = 0; i < 3; i++) await advanceDueOrders(0, [id], LEG, HANDOVER);
  expect((await api().get(`/api/orders/${id}`).set(bearer(t))).body.status).toBe('OUT_FOR_DELIVERY');
  return { t, id };
}

/** Moves the dispatch back so the rider is `msAfterArrival` past arriving at the door. */
async function rewindDispatch(t: string, id: string, msAfterArrival: number) {
  // The order's own ride (pickup + leg): distance-based unless DELIVERY_LEG_SECONDS is set.
  const tr = await api().get(`/api/orders/${id}/tracking`).set(bearer(t));
  const rideMs = ((tr.body.pickup?.seconds ?? 0) + tr.body.leg_seconds) * 1000;
  const at = Date.now() - rideMs - msAfterArrival;
  await db.update(schema.orderEvents).set({ createdAt: at }).where(and(eq(schema.orderEvents.orderId, id), eq(schema.orderEvents.status, 'OUT_FOR_DELIVERY')));
  await db.update(schema.orders).set({ updatedAt: at }).where(eq(schema.orders.id, id));
}

describe.skipIf(!LOCAL_TEST_DB)('doorstep hand-over (local test database only)', () => {
  it('is reported by tracking while the order is still out for delivery, then DELIVERED only after it ends', async () => {
    const { t, id } = await codOrderOutForDelivery();
    await rewindDispatch(t, id, 12_000);
    const tr = await api().get(`/api/orders/${id}/tracking`).set(bearer(t));
    expect(tr.status).toBe(200);
    expect(tr.body.state).toBe('at_door');
    expect(tr.body.handover).toMatchObject({ seconds: env.HANDOVER_SECONDS });
    expect(['door_opening', 'customer_coming_out']).toContain(tr.body.handover.phase);

    // The ride is over but the hand-over is not: the simulator must not deliver yet.
    await advanceDueOrders(undefined, [id]);
    expect((await api().get(`/api/orders/${id}`).set(bearer(t))).body.status).toBe('OUT_FOR_DELIVERY');

    // Once the hand-over window has passed, the next simulator pass delivers.
    await rewindDispatch(t, id, HANDOVER + 1_000);
    await advanceDueOrders(undefined, [id]);
    const done = await api().get(`/api/orders/${id}`).set(bearer(t));
    expect(done.body.status).toBe('DELIVERED');
    const after = await api().get(`/api/orders/${id}/tracking`).set(bearer(t));
    expect(after.body.state).toBe('delivered');
    expect(after.body.handover.phase).toBe('complete');
  });

  it('lets Cash on Delivery be paid at the door during the hand-over, not before the rider arrives', async () => {
    const { t, id } = await codOrderOutForDelivery();
    const early = await api().post(`/api/orders/${id}/pay-on-delivery`).set(bearer(t)).send({});
    expect(early.status).toBe(409);
    await rewindDispatch(t, id, 15_000);
    const paid = await api().post(`/api/orders/${id}/pay-on-delivery`).set(bearer(t)).send({});
    expect(paid.status).toBe(200);
    expect(paid.body.payment.status).toBe('SIMULATED_SUCCESS');
    expect((await api().get(`/api/orders/${id}`).set(bearer(t))).body.status).toBe('OUT_FOR_DELIVERY');
  });
});

describe.skipIf(!hasDb)('avatar preference', () => {
  it('starts unset, can be chosen, changed and cleared, and is never guessed', async () => {
    const t = await evalUser({ diet: 'veg' });
    const me = await api().get('/api/me').set(bearer(t));
    expect(me.body.avatar_preference).toBeNull();
    for (const v of ['female', 'male', 'neutral', null]) {
      const r = await api().patch('/api/me').set(bearer(t)).send({ avatar_preference: v });
      expect(r.status).toBe(200);
      expect(r.body.avatar_preference).toBe(v);
    }
    // Setting a name never sets an avatar.
    const named = await api().patch('/api/me').set(bearer(t)).send({ name: 'Priya Sharma' });
    expect(named.body.avatar_preference).toBeNull();
  });

  it('rejects values outside male / female / neutral', async () => {
    const t = await evalUser({ diet: 'veg' });
    const r = await api().patch('/api/me').set(bearer(t)).send({ avatar_preference: 'robot' });
    expect(r.status).toBe(400);
  });

  it('changing only the avatar keeps an order confirmation valid', async () => {
    const t = await evalUser({ diet: 'veg' });
    await api().post('/api/cart/items').set(bearer(t)).send({ dish_id: fixtures.safeVegDish.id, quantity: 1 });
    const p = await api().post('/api/orders/preview').set(bearer(t));
    await api().patch('/api/me').set(bearer(t)).send({ avatar_preference: 'female' });
    const placed = await api().post('/api/orders').set(bearer(t)).send({ confirmation_id: p.body.confirmation_id });
    expect(placed.status).toBe(201);
  });
});
