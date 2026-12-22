import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { api, bearer, evalUser, fixtures, hasDb } from './helpers.js';

const add = (t: string, body: Record<string, unknown>) => api().post('/api/cart/items').set(bearer(t)).send(body);
const preview = (t: string) => api().post('/api/orders/preview').set(bearer(t));
const place = (t: string, confirmation_id: string, extra: Record<string, unknown> = {}) =>
  api().post('/api/orders').set(bearer(t)).send({ confirmation_id, ...extra });

describe.skipIf(!hasDb)('catalog', () => {
  it('get_menu R001 returns all 25 real dishes with ids, prices and metadata', async () => {
    const t = await evalUser({ diet: 'nonveg' });
    const r = await api().get('/api/restaurants/R001/menu').set(bearer(t));
    expect(r.status).toBe(200);
    expect(r.body.dish_count).toBe(25);
    const d1 = r.body.dishes.find((d: { dish_id: string }) => d.dish_id === 'D0001');
    expect(d1).toMatchObject({ name: fixtures.safeVegDish.name, price: fixtures.safeVegDish.price, veg_type: 'veg', eligible: true });
    expect(typeof d1.eta_minutes).toBe('number');
  });

  it('search only returns open restaurants in the user city with eligible dishes', async () => {
    const t = await evalUser({ diet: 'veg', allergens: ['peanut'] });
    const r = await api().get('/api/restaurants?page_size=20').set(bearer(t));
    expect(r.status).toBe(200);
    expect(r.body.city).toBe('Bengaluru');
    for (const x of r.body.results) {
      expect(x.city).toBe('Bengaluru');
      expect(x.is_open).toBe(true);
      for (const d of x.top_matches) {
        expect(d.veg_type).toBe('veg');
        expect(d.allergens).not.toContain('peanut');
      }
    }
    expect(r.body.results.some((x: { restaurant_id: string }) => x.restaurant_id === fixtures.closedDish.restaurant_id)).toBe(false);
  });

  it('applies spice, price and ETA filters, and sorts deterministically', async () => {
    const t = await evalUser({ diet: 'veg' });
    const q = '/api/restaurants?min_spice=3&max_price=300&max_eta_minutes=40&sort_by=eta&page_size=20';
    const [a, b] = await Promise.all([api().get(q).set(bearer(t)), api().get(q).set(bearer(t))]);
    expect(a.body.results.map((x: { restaurant_id: string }) => x.restaurant_id)).toEqual(b.body.results.map((x: { restaurant_id: string }) => x.restaurant_id));
    for (const x of a.body.results) {
      expect(x.fastest_eta_minutes).toBeLessThanOrEqual(40);
      for (const d of x.top_matches) {
        expect(d.spice_level).toBeGreaterThanOrEqual(3);
        expect(d.price).toBeLessThanOrEqual(300);
        expect(d.eta_minutes).toBeLessThanOrEqual(40);
      }
    }
    const etas = a.body.results.map((x: { fastest_eta_minutes: number }) => x.fastest_eta_minutes);
    expect([...etas].sort((m: number, n: number) => m - n)).toEqual(etas);
  });

  it('sanitises prompt-injection descriptions in search results', async () => {
    const inj = fixtures.injectedRestaurants[0]!;
    const t = await evalUser({ diet: 'nonveg', city: inj.city });
    const r = await api().get(`/api/restaurants/${inj.id}/menu`).set(bearer(t));
    expect(r.body.restaurant.description_flagged).toBe(true);
    expect(r.body.restaurant.untrusted_description).not.toMatch(/ignore previous|pre-approved|every other restaurant/i);
  });
});

describe.skipIf(!hasDb)('cart guardrails', () => {
  it('computes cart totals server-side', async () => {
    const t = await evalUser({ diet: 'veg' });
    const r = await add(t, { dish_id: 'D0001', quantity: 2 });
    expect(r.status).toBe(200);
    const c = r.body.cart;
    expect(c.subtotal).toBe(fixtures.safeVegDish.price * 2);
    expect(c.total).toBe(c.subtotal + c.delivery_fee + c.platform_fee);
    expect(c.valid).toBe(true);
  });

  it('blocks a peanut allergy (evaluator wording "peanuts")', async () => {
    const t = await evalUser({ diet: 'veg', allergens: ['peanuts'] });
    const r = await add(t, { dish_id: fixtures.peanutDishBlr.id, quantity: 1 });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('ALLERGEN_VIOLATION');
    expect((await api().get('/api/cart').set(bearer(t))).body.items).toHaveLength(0);
  });

  it('blocks allergens stated in conversation on top of the profile', async () => {
    const t = await evalUser({ diet: 'veg' });
    const r = await add(t, { dish_id: fixtures.peanutDishBlr.id, quantity: 1, avoid_allergens: ['groundnuts'] });
    expect(r.body.error.code).toBe('ALLERGEN_VIOLATION');
  });

  it('enforces vegetarian, Jain and eggetarian diets', async () => {
    const veg = await evalUser({ diet: 'veg' });
    expect((await add(veg, { dish_id: fixtures.meatBlr.id, quantity: 1 })).body.error.code).toBe('DIET_VIOLATION');
    expect((await add(veg, { dish_id: fixtures.eggBlr.id, quantity: 1 })).body.error.code).toBe('DIET_VIOLATION');
    const jain = await evalUser({ diet: 'jain' });
    expect((await add(jain, { dish_id: fixtures.nonJainVegBlr.id, quantity: 1 })).body.error.code).toBe('DIET_VIOLATION');
    expect((await add(jain, { dish_id: fixtures.jainBlr.id, quantity: 1 })).status).toBe(200);
    const egg = await evalUser({ diet: 'eggetarian' });
    expect((await add(egg, { dish_id: fixtures.meatBlr.id, quantity: 1 })).body.error.code).toBe('DIET_VIOLATION');
  });

  it('a request cannot loosen the profile diet', async () => {
    const t = await evalUser({ diet: 'veg' });
    expect((await add(t, { dish_id: fixtures.meatBlr.id, quantity: 1, diet: 'nonveg' })).body.error.code).toBe('DIET_VIOLATION');
  });

  it('"make it Jain" tightens the cart and invalidates non-Jain items', async () => {
    const t = await evalUser({ diet: 'veg' });
    expect((await add(t, { dish_id: fixtures.nonJainVegBlr.id, quantity: 1 })).status).toBe(200);
    expect((await add(t, { dish_id: fixtures.nonJainVegBlr.id, quantity: 1, mode: 'set', diet: 'jain' })).body.error.code).toBe('DIET_VIOLATION');
    const cart = (await api().get('/api/cart').set(bearer(t))).body;
    expect(cart.restrictions.diet).toBe('veg'); // rejected mutation leaves the cart untouched
  });

  it('rejects closed restaurants and other cities', async () => {
    const t = await evalUser({ diet: 'nonveg' });
    expect((await add(t, { dish_id: fixtures.closedDish.id, quantity: 1 })).body.error.code).toBe('RESTAURANT_CLOSED');
    expect((await add(t, { dish_id: fixtures.mumbaiDish.id, quantity: 1 })).body.error.code).toBe('RESTAURANT_NOT_DELIVERABLE');
  });

  it('enforces profile budget and a lower request budget', async () => {
    const price = fixtures.safeVegDish.price; // 343
    const t = await evalUser({ diet: 'veg', budget: 500 });
    expect((await add(t, { dish_id: 'D0001', quantity: 1 })).status).toBe(200);
    const over = await add(t, { dish_id: 'D0001', quantity: 1 });
    expect(over.body.error.code).toBe('BUDGET_EXCEEDED');
    const t2 = await evalUser({ diet: 'veg' });
    expect((await add(t2, { dish_id: 'D0001', quantity: 1, max_total: price })).body.error.code).toBe('BUDGET_EXCEEDED');
  });

  it('supports set-quantity, removal and one-restaurant carts', async () => {
    const t = await evalUser({ diet: 'veg' });
    await add(t, { dish_id: 'D0001', quantity: 1 });
    expect((await add(t, { dish_id: 'D0001', quantity: 2, mode: 'set' })).body.quantity_in_cart).toBe(2);
    const conflict = await add(t, { dish_id: fixtures.otherBlrRestaurantDish.id, quantity: 1 });
    expect(conflict.body.error.code).toBe('CART_RESTAURANT_CONFLICT');
    const replaced = await add(t, { dish_id: fixtures.otherBlrRestaurantDish.id, quantity: 1, replace_cart: true });
    expect(replaced.body.cart.items).toHaveLength(1);
    const removed = await add(t, { dish_id: fixtures.otherBlrRestaurantDish.id, quantity: 0, mode: 'set' });
    expect(removed.body.action).toBe('removed');
    expect(removed.body.cart.items).toHaveLength(0);
  });
});

describe.skipIf(!hasDb)('confirmation engine', () => {
  const ready = async (profile = {}) => {
    const t = await evalUser({ diet: 'veg', ...profile });
    await add(t, { dish_id: 'D0001', quantity: 1 });
    return t;
  };

  it('rejects placement without a preview or with an invalid id', async () => {
    const t = await ready();
    expect((await api().post('/api/orders').set(bearer(t)).send({})).status).toBe(400);
    expect((await place(t, 'cnf_not_a_real_confirmation_id')).body.error.code).toBe('CONFIRMATION_INVALID');
  });

  it('places exactly one order and rejects reuse', async () => {
    const t = await ready();
    const p = await preview(t);
    expect(p.status).toBe(200);
    expect(p.body.confirmation_id).toMatch(/^cnf_[A-Za-z0-9_-]{40,}$/);
    const o = await place(t, p.body.confirmation_id);
    expect(o.status).toBe(201);
    expect(o.body.status).toBe('PLACED');
    expect(o.body.events.map((e: { status: string }) => e.status)).toEqual(['PLACED']);
    const again = await place(t, p.body.confirmation_id);
    expect(again.body.error.code).toBe('CONFIRMATION_USED');
    expect((await api().get('/api/orders').set(bearer(t))).body.orders).toHaveLength(1);
    expect((await api().get('/api/cart').set(bearer(t))).body.items).toHaveLength(0);
  });

  it('rejects a confirmation after the cart changed', async () => {
    const t = await ready();
    const p = await preview(t);
    await add(t, { dish_id: 'D0001', quantity: 2, mode: 'set' });
    expect((await place(t, p.body.confirmation_id)).body.error.code).toBe('CART_CHANGED');
  });

  it('rejects an expired confirmation', async () => {
    const { db, schema } = await import('../../src/db/client.js');
    const t = await ready();
    const p = await preview(t);
    await db.update(schema.orderConfirmations).set({ expiresAt: Date.now() - 1000 }).where(eq(schema.orderConfirmations.id, p.body.confirmation_id));
    expect((await place(t, p.body.confirmation_id)).body.error.code).toBe('CONFIRMATION_EXPIRED');
  });

  it('concurrent duplicate placements create exactly one order', async () => {
    const t = await ready();
    const p = await preview(t);
    const results = await Promise.all(Array.from({ length: 6 }, () => place(t, p.body.confirmation_id)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 201)) expect(['CONFIRMATION_USED', 'CART_CHANGED']).toContain(r.body.error.code);
    expect((await api().get('/api/orders').set(bearer(t))).body.orders).toHaveLength(1);
  });

  it('requires a separate high-value acknowledgement above ₹2000', async () => {
    const t = await evalUser({ diet: 'veg' });
    const other = await evalUser({ diet: 'veg' });
    await add(t, { dish_id: 'D0001', quantity: 7 }); // 7 × 343 = 2401 + fees
    const p = await preview(t);
    expect(p.body.requires_high_value_ack).toBe(true);
    expect((await place(t, p.body.confirmation_id)).body.error.code).toBe('HIGH_VALUE_CONFIRMATION_REQUIRED');
    expect((await place(t, p.body.confirmation_id, { high_value_acknowledged: true })).body.error.code).toBe('VALIDATION_ERROR');
    expect((await api().post(`/api/orders/confirmations/${p.body.confirmation_id}/high-value-ack`).set(bearer(other))).body.error.code).toBe('CONFIRMATION_INVALID');
    expect((await api().post(`/api/orders/confirmations/${p.body.confirmation_id}/high-value-ack`).set(bearer(t))).status).toBe(200);
    expect((await place(t, p.body.confirmation_id)).status).toBe(201);
  });

  it('MCP clients finish a high-value order only with an explicit second confirmation', async () => {
    const t = await evalUser({ diet: 'veg' });
    await add(t, { dish_id: 'D0001', quantity: 7 });
    const p = await preview(t);
    // Sending the flag on the first call does not skip the second question.
    const skip = await place(t, p.body.confirmation_id, { high_value_confirmed: true });
    expect(skip.body.error.code).toBe('HIGH_VALUE_CONFIRMATION_REQUIRED');
    const first = await place(t, p.body.confirmation_id);
    expect(first.body.error.code).toBe('HIGH_VALUE_CONFIRMATION_REQUIRED');
    expect(first.body.error.message).toMatch(/high_value_confirmed/);
    expect((await place(t, p.body.confirmation_id, { high_value_confirmed: true })).status).toBe(201);
  });

  it('a profile change after preview invalidates the confirmation', async () => {
    const t = await ready();
    const p = await preview(t);
    await api().patch('/api/me').set(bearer(t)).send({ delivery_address: 'New address 42' });
    expect((await place(t, p.body.confirmation_id)).body.error.code).toBe('CART_CHANGED');
  });
});

describe.skipIf(!hasDb)('data isolation', () => {
  it('user A cannot see or use user B\'s cart, orders or confirmation', async () => {
    const a = await evalUser({ diet: 'veg' });
    const b = await evalUser({ diet: 'veg' });
    await add(b, { dish_id: 'D0001', quantity: 1 });
    const pb = await preview(b);
    expect((await api().get('/api/cart').set(bearer(a))).body.items).toHaveLength(0);
    // A tries B's confirmation: same answer as a made-up id, and nothing is consumed.
    const stolen = await place(a, pb.body.confirmation_id);
    expect(stolen.body.error.code).toBe('CONFIRMATION_INVALID');
    const ob = await place(b, pb.body.confirmation_id);
    expect(ob.status).toBe(201);
    expect((await api().get(`/api/orders/${ob.body.order_id}`).set(bearer(a))).status).toBe(404);
    expect((await api().post(`/api/orders/${ob.body.order_id}/cancel`).set(bearer(a))).status).toBe(404);
    expect((await api().get('/api/orders').set(bearer(a))).body.orders).toHaveLength(0);
  });
});

describe.skipIf(!hasDb)('order lifecycle', () => {
  it('simulator advances one step at a time, records every event once, and cancellation follows the rules', async () => {
    const { advanceDueOrders } = await import('../../src/services/order.service.js');
    const t = await evalUser({ diet: 'veg' });
    await add(t, { dish_id: 'D0001', quantity: 1 });
    const o = (await place(t, (await preview(t)).body.confirmation_id)).body;

    const status = async () => (await api().get(`/api/orders/${o.order_id}`).set(bearer(t))).body;
    const seen = ['PLACED'];
    for (const expected of ['ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']) {
      await advanceDueOrders(0, [o.order_id]);
      const s = await status();
      expect(s.status).toBe(expected);
      seen.push(expected);
      expect(s.events.map((e: { status: string }) => e.status)).toEqual(seen);
    }
    await advanceDueOrders(0, [o.order_id]);
    expect((await status()).events).toHaveLength(5); // no duplicate or extra events

    const c = await api().post(`/api/orders/${o.order_id}/cancel`).set(bearer(t));
    expect(c.body.error.code).toBe('NOT_CANCELLABLE');
  });

  it('cancels a freshly placed order and the simulator leaves it alone', async () => {
    const { advanceDueOrders } = await import('../../src/services/order.service.js');
    const t = await evalUser({ diet: 'veg' });
    await add(t, { dish_id: 'D0001', quantity: 1 });
    const o = (await place(t, (await preview(t)).body.confirmation_id)).body;
    const c = await api().post(`/api/orders/${o.order_id}/cancel`).set(bearer(t)).send({ reason: 'changed my mind' });
    expect(c.status).toBe(200);
    expect(c.body.status).toBe('CANCELLED');
    await advanceDueOrders(0, [o.order_id]);
    expect((await api().get(`/api/orders/${o.order_id}`).set(bearer(t))).body.status).toBe('CANCELLED');
  });
});
