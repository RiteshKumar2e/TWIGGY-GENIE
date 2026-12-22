/**
 * Checkout and simulated payments, end to end through the HTTP API.
 *
 * Needs a real libSQL database. Tests that change shared catalogue rows (closing a restaurant,
 * disabling a dish) or rewrite confirmations run only against a local test server, never a hosted
 * database: see LOCAL_TEST_DB below and README "Integration tests".
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { api, bearer, evalUser, fixtures, hasDb, listen } from './helpers.js';
import { db, schema } from '../../src/db/client.js';
import { env } from '../../src/config/env.js';
import { hashPassword } from '../../src/auth/password.js';
import { advanceDueOrders } from '../../src/services/order.service.js';
import { newId } from '../../src/lib/ids.js';

/** Row-mutating tests are allowed only on a local libSQL server (127.0.0.1 / localhost). */
const LOCAL_TEST_DB = hasDb && /^libsql:\/\/(127\.0\.0\.1|localhost)[:/?]/.test(process.env.DATABASE_URL ?? '');

const dish = fixtures.safeVegDish; // R001, veg, no allergens
const key = () => newId('idem').replace(/[^A-Za-z0-9_-]/g, '') + 'x'.repeat(8);
const add = (t: string, dish_id: string, quantity = 1, mode: 'add' | 'set' = 'add') =>
  api().post('/api/cart/items').set(bearer(t)).send({ dish_id, quantity, mode });
const preview = (t: string) => api().post('/api/orders/preview').set(bearer(t));
const pay = (t: string, body: Record<string, unknown>) => api().post('/api/checkout/place').set(bearer(t)).send(body);

async function readyToPay(diet: 'veg' | 'nonveg' = 'veg', qty = 1) {
  const t = await evalUser({ diet });
  expect((await add(t, dish.id, qty)).status).toBe(200);
  const p = await preview(t);
  expect(p.status).toBe(200);
  return { t, conf: p.body.confirmation_id as string, total: p.body.preview.total as number, previewBody: p.body };
}
const checkoutBody = (conf: string, total: number, method: string, extra: Record<string, unknown> = {}) => ({
  confirmation_id: conf, payment_method: method, expected_total: total, idempotency_key: key(), ...extra,
});
async function ordersOf(t: string) {
  return (await api().get('/api/orders').set(bearer(t))).body.orders as Array<{ order_id: string; payment: { method: string; status: string } | null }>;
}

describe.skipIf(!hasDb)('checkout: pricing comes from the server', () => {
  it('subtotal, delivery fee, tax and total match the configured rules (no discounts invented)', async () => {
    const t = await evalUser({ diet: 'veg' });
    const r = await add(t, dish.id, 2);
    const c = r.body.cart;
    expect(c.subtotal).toBe(dish.price * 2);
    expect(c.delivery_fee).toBe(env.DELIVERY_FEE_INR);
    expect(c.platform_fee).toBe(env.PLATFORM_FEE_INR);
    expect(c.tax).toBe(env.TAX_RATE_BPS === 0 ? 0 : Math.floor((c.subtotal * env.TAX_RATE_BPS + 5000) / 10000));
    expect(c.total).toBe(c.subtotal + c.delivery_fee + c.platform_fee + c.tax);
    expect(c.total_paise).toBe(c.total * 100);
    expect(c.price_lines.map((l: { code: string }) => l.code)).not.toContain('DISCOUNT');
    expect(c.price_lines.reduce((s: number, l: { amount: number }) => s + l.amount, 0)).toBe(c.total);
  });
});

describe.skipIf(!hasDb)('checkout: demo payment methods', () => {
  it('rejects checkout of an empty cart', async () => {
    const t = await evalUser({ diet: 'veg' });
    const p = await preview(t);
    expect(p.status).toBe(422);
    expect(p.body.error.code).toBe('CART_EMPTY');
    const r = await pay(t, checkoutBody('conf_does_not_exist_000', 0, 'upi_demo'));
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('CONFIRMATION_INVALID');
  });

  for (const [method, status] of [['upi_demo', 'SIMULATED_SUCCESS'], ['card_demo', 'SIMULATED_SUCCESS'], ['cod_demo', 'PAYMENT_DUE']] as const) {
    it(`places a valid ${method} checkout with payment ${status} and persists the payment record`, async () => {
      const { t, conf, total } = await readyToPay();
      const r = await pay(t, checkoutBody(conf, total, method));
      expect(r.status).toBe(201);
      expect(r.body.replayed).toBe(false);
      const o = r.body.order;
      expect(o.status).toBe('PLACED');
      expect(o.total).toBe(total);
      expect(o.payment).toMatchObject({ method, status, simulated: true, amount_paise: total * 100, currency: 'INR', channel: 'web' });

      // Persisted in the database, tied to the order and its owner.
      const row = await db.select().from(schema.payments).where(eq(schema.payments.orderId, o.order_id)).get();
      expect(row).toMatchObject({ method, status, amountPaise: total * 100, isSimulated: true, currency: 'INR' });
      const order = await db.select().from(schema.orders).where(eq(schema.orders.id, o.order_id)).get();
      expect(row!.userId).toBe(order!.userId);
      // The cart was emptied in the same transaction.
      expect((await api().get('/api/cart').set(bearer(t))).body.items).toHaveLength(0);
    });
  }

  it('Cash on Delivery stays unpaid all the way to delivery, and cancellation voids what is due', async () => {
    const { t, conf, total } = await readyToPay();
    const o = (await pay(t, checkoutBody(conf, total, 'cod_demo'))).body.order;
    for (let i = 0; i < 6; i++) await advanceDueOrders(0, [o.order_id], 0);
    const done = await api().get(`/api/orders/${o.order_id}`).set(bearer(t));
    expect(done.body.status).toBe('DELIVERED');
    expect(done.body.payment.status).toBe('PAYMENT_DUE');

    const b = await readyToPay();
    const o2 = (await pay(b.t, checkoutBody(b.conf, b.total, 'cod_demo'))).body.order;
    const c = await api().post(`/api/orders/${o2.order_id}/cancel`).set(bearer(b.t)).send({});
    expect(c.body.payment.status).toBe('CANCELLED');
  });

  it('COD is paid at the door (demo QR) only after delivery, idempotently, and only by its owner', async () => {
    const { t, conf, total } = await readyToPay();
    const o = (await pay(t, checkoutBody(conf, total, 'cod_demo'))).body.order;
    const early = await api().post(`/api/orders/${o.order_id}/pay-on-delivery`).set(bearer(t)).send({});
    expect(early.status).toBe(409);
    for (let i = 0; i < 6; i++) await advanceDueOrders(0, [o.order_id], 0);

    const other = await readyToPay();
    const stranger = await api().post(`/api/orders/${o.order_id}/pay-on-delivery`).set(bearer(other.t)).send({});
    expect(stranger.status).toBe(404);

    const paid = await api().post(`/api/orders/${o.order_id}/pay-on-delivery`).set(bearer(t)).send({});
    expect(paid.status).toBe(200);
    expect(paid.body.payment.status).toBe('SIMULATED_SUCCESS');
    expect(paid.body.replayed).toBe(false);
    const again = await api().post(`/api/orders/${o.order_id}/pay-on-delivery`).set(bearer(t)).send({});
    expect(again.body.replayed).toBe(true);

    const card = (await pay(other.t, checkoutBody(other.conf, other.total, 'card_demo'))).body.order;
    for (let i = 0; i < 6; i++) await advanceDueOrders(0, [card.order_id], 0);
    const notCod = await api().post(`/api/orders/${card.order_id}/pay-on-delivery`).set(bearer(other.t)).send({});
    expect(notCod.status).toBe(409);
  });

  it('a cancelled UPI/Card demo order is marked refunded (simulation), never as money returned', async () => {
    const { t, conf, total } = await readyToPay();
    const o = (await pay(t, checkoutBody(conf, total, 'card_demo'))).body.order;
    const c = await api().post(`/api/orders/${o.order_id}/cancel`).set(bearer(t)).send({});
    expect(c.status).toBe(200);
    expect(c.body.payment.status).toBe('REFUNDED_SIMULATION');
  });

  it('rejects card or UPI details: the request schema has no place for them', async () => {
    const { t, conf, total } = await readyToPay();
    const r = await pay(t, { ...checkoutBody(conf, total, 'card_demo'), card_number: '4111111111111111', cvv: '123' });
    expect(r.status).toBe(400);
    expect(await ordersOf(t)).toHaveLength(0);
  });
});

describe.skipIf(!hasDb)('checkout: confirmation security and failures', () => {
  it('rejects a total that differs from the confirmed total, and creates nothing', async () => {
    const { t, conf, total } = await readyToPay();
    const r = await pay(t, checkoutBody(conf, total - 1, 'upi_demo'));
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('PRICE_MISMATCH');
    expect(await ordersOf(t)).toHaveLength(0);
    // The confirmation is still usable with the right total.
    expect((await pay(t, checkoutBody(conf, total, 'upi_demo'))).status).toBe(201);
  });

  it('rejects a replayed confirmation ID with a new request', async () => {
    const { t, conf, total } = await readyToPay();
    expect((await pay(t, checkoutBody(conf, total, 'upi_demo'))).status).toBe(201);
    const again = await pay(t, checkoutBody(conf, total, 'upi_demo'));
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('CONFIRMATION_USED');
    expect(await ordersOf(t)).toHaveLength(1);
  });

  it('rejects a confirmation once the cart changed after the preview', async () => {
    const { t, conf, total } = await readyToPay();
    expect((await add(t, dish.id, 1)).status).toBe(200);
    const r = await pay(t, checkoutBody(conf, total, 'upi_demo'));
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('CART_CHANGED');
    expect(await ordersOf(t)).toHaveLength(0);
  });

  it('prevents duplicate orders: the same idempotency key returns the first order, even concurrently', async () => {
    const { t, conf, total } = await readyToPay();
    const body = checkoutBody(conf, total, 'upi_demo');
    const [a, b] = await Promise.all([pay(t, body), pay(t, body)]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.order.order_id).toBe(b.body.order.order_id);
    const c = await pay(t, body);
    expect(c.status).toBe(200);
    expect(c.body.replayed).toBe(true);
    expect(c.body.order.order_id).toBe(a.body.order.order_id);
    expect(await ordersOf(t)).toHaveLength(1);
    expect(await db.select().from(schema.payments).where(eq(schema.payments.orderId, a.body.order.order_id)).all()).toHaveLength(1);
  });

  it('a failed payment simulation rolls everything back: no order, no payment, cart and confirmation intact', async () => {
    const { t, conf, total } = await readyToPay();
    const before = (await api().get('/api/cart').set(bearer(t))).body;
    const r = await pay(t, checkoutBody(conf, total, 'upi_demo', { simulate_failure: true }));
    expect(r.status).toBe(402);
    expect(r.body.error.code).toBe('PAYMENT_SIMULATED_FAILED');

    expect(await ordersOf(t)).toHaveLength(0);
    const c = await db.select().from(schema.orderConfirmations).where(eq(schema.orderConfirmations.id, conf)).get();
    expect(c!.consumedAt).toBeNull();
    expect(c!.orderId).toBeNull();
    expect(await db.select().from(schema.payments).where(eq(schema.payments.userId, c!.userId)).all()).toHaveLength(0);
    const after = (await api().get('/api/cart').set(bearer(t))).body;
    expect(after.items).toEqual(before.items);
    expect(after.version).toBe(before.version);

    // The customer can simply try again with the same preview.
    expect((await pay(t, checkoutBody(conf, total, 'upi_demo'))).status).toBe(201);
  });

  it('rejects a preview whose cart breaks allergen, diet or budget rules', async () => {
    const a = await evalUser({ diet: 'nonveg' });
    expect((await add(a, fixtures.peanutDishBlr.id)).status).toBe(200);
    await api().patch('/api/me').set(bearer(a)).send({ allergens: ['peanut'] });
    const pa = await preview(a);
    expect(pa.status).toBe(422);
    expect(pa.body.error.code).toBe('ALLERGEN_VIOLATION');

    const d = await evalUser({ diet: 'nonveg' });
    expect((await add(d, fixtures.meatBlr.id)).status).toBe(200);
    await api().patch('/api/me').set(bearer(d)).send({ diet: 'veg' });
    const pd = await preview(d);
    expect(pd.status).toBe(422);
    expect(pd.body.error.code).toBe('DIET_VIOLATION');

    const b = await evalUser({ diet: 'veg' });
    expect((await add(b, dish.id, 3)).status).toBe(200);
    await api().patch('/api/me').set(bearer(b)).send({ budget: dish.price });
    const pb = await preview(b);
    expect(pb.status).toBe(422);
    expect(pb.body.error.code).toBe('BUDGET_EXCEEDED');
  });

  it('a profile change after the preview (allergens) invalidates the confirmation', async () => {
    const { t, conf, total } = await readyToPay('nonveg');
    await api().patch('/api/me').set(bearer(t)).send({ allergens: ['peanut'] });
    const r = await pay(t, checkoutBody(conf, total, 'upi_demo'));
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('CART_CHANGED');
  });
});

describe.skipIf(!LOCAL_TEST_DB)('checkout: live revalidation (local test database only)', () => {
  it('rejects an expired confirmation', async () => {
    const { t, conf, total } = await readyToPay();
    await db.update(schema.orderConfirmations).set({ expiresAt: Date.now() - 1000 }).where(eq(schema.orderConfirmations.id, conf));
    const r = await pay(t, checkoutBody(conf, total, 'upi_demo'));
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('CONFIRMATION_EXPIRED');
    expect(await ordersOf(t)).toHaveLength(0);
  });

  it('rejects checkout when the restaurant closed after the preview', async () => {
    const { t, conf, total } = await readyToPay();
    await db.update(schema.restaurants).set({ isOpen: false }).where(eq(schema.restaurants.id, dish.restaurant_id));
    try {
      const r = await pay(t, checkoutBody(conf, total, 'upi_demo'));
      expect(r.status).toBe(422);
      expect(r.body.error.code).toBe('RESTAURANT_CLOSED');
      expect(await ordersOf(t)).toHaveLength(0);
    } finally {
      await db.update(schema.restaurants).set({ isOpen: true }).where(eq(schema.restaurants.id, dish.restaurant_id));
    }
  });

  it('rejects checkout when a dish became unavailable after the preview', async () => {
    const { t, conf, total } = await readyToPay();
    await db.update(schema.dishes).set({ isActive: false }).where(eq(schema.dishes.id, dish.id));
    try {
      const r = await pay(t, checkoutBody(conf, total, 'card_demo'));
      expect(r.status).toBe(422);
      expect(r.body.error.code).toBe('DISH_UNAVAILABLE');
      expect(await ordersOf(t)).toHaveLength(0);
    } finally {
      await db.update(schema.dishes).set({ isActive: true }).where(eq(schema.dishes.id, dish.id));
    }
  });

  it('rejects checkout when a price changed after the preview', async () => {
    const { t, conf, total } = await readyToPay();
    await db.update(schema.dishes).set({ price: dish.price + 10 }).where(eq(schema.dishes.id, dish.id));
    try {
      const r = await pay(t, checkoutBody(conf, total, 'upi_demo'));
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe('CART_CHANGED');
    } finally {
      await db.update(schema.dishes).set({ price: dish.price }).where(eq(schema.dishes.id, dish.id));
    }
  });
});

describe.skipIf(!hasDb)('checkout: addresses', () => {
  it('saves and selects an address, invalidates the old preview, and copies it onto the order', async () => {
    const { t, conf, total } = await readyToPay();
    const a = await api().post('/api/addresses').set(bearer(t)).send({
      label: 'work', recipient_name: 'Asha Rao', phone: '+91 98450 12345', address_line: '12 MG Road, Ashok Nagar', city: 'Bengaluru', instructions: 'Leave at reception',
    });
    expect(a.status).toBe(201);
    expect(a.body.addresses[0]).toMatchObject({ selected: true, recipient_name: 'Asha Rao' });

    // Changing the delivery address changes the cart snapshot: the old confirmation is dead.
    const stale = await pay(t, checkoutBody(conf, total, 'upi_demo'));
    expect(stale.body.error.code).toBe('CART_CHANGED');

    const p = await preview(t);
    expect(p.body.preview.delivery.address).toBe('12 MG Road, Ashok Nagar');
    const r = await pay(t, checkoutBody(p.body.confirmation_id, p.body.preview.total, 'cod_demo'));
    expect(r.status).toBe(201);
    expect(r.body.order.delivery_details).toMatchObject({ label: 'work', recipient_name: 'Asha Rao', phone: '+91 98450 12345', instructions: 'Leave at reception' });
  });

  it('rejects an address in a city Twiggy does not serve', async () => {
    const t = await evalUser({ diet: 'veg' });
    const r = await api().post('/api/addresses').set(bearer(t)).send({ label: 'home', recipient_name: 'A', address_line: '1 Some Street', city: 'Atlantis' });
    expect(r.status).toBe(400);
  });
});

describe.skipIf(!hasDb)('checkout: data isolation and admin visibility', () => {
  let admin: string;
  beforeAll(async () => {
    const email = `admin-checkout-${Date.now()}@test.twiggy.invalid`;
    const password = 'admin-test-password-1';
    const id = newId('usr');
    await db.batch([
      db.insert(schema.users).values({ id, email, passwordHash: await hashPassword(password), kind: 'standard', role: 'admin' }),
      db.insert(schema.userProfiles).values({ userId: id, displayName: 'Checkout test admin', city: 'Bengaluru' }),
      db.insert(schema.userPreferences).values({ userId: id }),
    ]);
    const login = await api().post('/api/admin/auth/login').send({ email, password });
    expect(login.status).toBe(200);
    admin = login.body.token;
  });

  it("never exposes one customer's order, payment, confirmation or address to another", async () => {
    const a = await readyToPay();
    const o = (await pay(a.t, checkoutBody(a.conf, a.total, 'upi_demo'))).body.order;
    const addr = (await api().post('/api/addresses').set(bearer(a.t)).send({ label: 'home', recipient_name: 'A', address_line: '1 Private Lane', city: 'Bengaluru' })).body.addresses[0];

    const b = await readyToPay();
    expect((await api().get(`/api/orders/${o.order_id}`).set(bearer(b.t))).status).toBe(404);
    expect((await api().get(`/api/orders/${o.order_id}/tracking`).set(bearer(b.t))).status).toBe(404);
    expect((await ordersOf(b.t)).some((x) => x.order_id === o.order_id)).toBe(false);
    expect((await api().post(`/api/addresses/${addr.address_id}/select`).set(bearer(b.t))).status).toBe(404);
    expect((await api().put(`/api/addresses/${addr.address_id}`).set(bearer(b.t)).send({ label: 'home', recipient_name: 'B', address_line: '2 Other Lane', city: 'Bengaluru' })).status).toBe(404);
    expect((await api().get('/api/addresses').set(bearer(b.t))).body.addresses).toHaveLength(0);
    // B cannot spend A's confirmation, even with A's exact total.
    const a2 = await readyToPay();
    const steal = await pay(b.t, checkoutBody(a2.conf, a2.total, 'upi_demo'));
    expect(steal.body.error.code).toBe('CONFIRMATION_INVALID');
    // Unauthenticated: refused outright.
    expect((await api().post('/api/checkout/place').send(checkoutBody(a2.conf, a2.total, 'upi_demo'))).status).toBe(401);
  });

  it('admins see payment records with method/status filters and ₹0 collected revenue; customers cannot', async () => {
    const { t, conf, total } = await readyToPay();
    const o = (await pay(t, checkoutBody(conf, total, 'card_demo'))).body.order;

    const r = await api().get(`/api/admin/payments?method=card_demo&search=${o.order_id}`).set(bearer(admin));
    expect(r.status).toBe(200);
    expect(r.body.payments).toHaveLength(1);
    expect(r.body.payments[0]).toMatchObject({ order_id: o.order_id, method: 'card_demo', status: 'SIMULATED_SUCCESS', simulated: true, amount_paise: total * 100 });
    expect(r.body.summary.collected_revenue_paise).toBe(0);
    const none = await api().get(`/api/admin/payments?method=cod_demo&search=${o.order_id}`).set(bearer(admin));
    expect(none.body.payments).toHaveLength(0);

    const orders = await api().get(`/api/admin/orders?payment_method=card_demo&search=${o.order_id}`).set(bearer(admin));
    expect(orders.body.orders[0].payment).toMatchObject({ method: 'card_demo', status: 'SIMULATED_SUCCESS' });

    expect((await api().get('/api/admin/payments').set(bearer(t))).status).toBe(403);
  });
});

describe.skipIf(!hasDb)('checkout: MCP place_order contract unchanged', () => {
  it('REST place_order mirror still takes only confirmation_id and records Cash on Delivery (demo)', async () => {
    const { t, conf } = await readyToPay();
    const r = await api().post('/api/orders').set(bearer(t)).send({ confirmation_id: conf });
    expect(r.status).toBe(201);
    expect(r.body.payment).toMatchObject({ method: 'cod_demo', status: 'PAYMENT_DUE' });
  });
});

describe.skipIf(!hasDb)('checkout: tracking uses the existing stream', () => {
  let server: Awaited<ReturnType<typeof listen>>;
  beforeAll(async () => { server = await listen(); });
  afterAll(async () => { await server?.close(); });

  it('a new order streams its snapshot and status changes over the authenticated SSE endpoint', async () => {
    const { t, conf, total } = await readyToPay();
    const o = (await pay(t, checkoutBody(conf, total, 'upi_demo'))).body.order;

    const tracking = await api().get(`/api/orders/${o.order_id}/tracking`).set(bearer(t));
    expect(tracking.status).toBe(200);
    expect(tracking.body).toMatchObject({ order_id: o.order_id, mode: 'simulated' });

    const ctrl = new AbortController();
    const res = await fetch(`${server.url}/api/orders/${o.order_id}/stream?tracking=1`, { headers: bearer(t), signal: ctrl.signal });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let text = '';
    const deadline = Date.now() + 15_000;
    let advanced = false;
    while (Date.now() < deadline && !/event: status[\s\S]*"ACCEPTED"/.test(text)) {
      const { value, done } = await reader.read();
      if (done) break;
      text += dec.decode(value);
      if (!advanced && text.includes('event: snapshot')) {
        advanced = true;
        await advanceDueOrders(0, [o.order_id], 0); // PLACED → ACCEPTED
      }
    }
    ctrl.abort();
    expect(text).toContain('event: snapshot');
    expect(text).toContain('"payment"');
    expect(text).toMatch(/event: status[\s\S]*"ACCEPTED"/);
    // Unauthenticated streams are refused.
    expect((await fetch(`${server.url}/api/orders/${o.order_id}/stream`)).status).toBe(401);
  });
});

