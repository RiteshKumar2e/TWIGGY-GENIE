import { describe, expect, it } from 'vitest';
import { api, bearer, evalUser, hasDb } from './helpers.js';

/**
 * Access policy: the catalogue (search, menus) is public; carts, previews, orders, profile and
 * Genie need a customer account, and a customer only ever sees their own.
 */
describe.skipIf(!hasDb)('access policy', () => {
  it('guests can search the catalogue and read menus', async () => {
    const s = await api().get('/api/restaurants?city=Pune&page_size=5');
    expect(s.status).toBe(200);
    expect(s.body.results.length).toBeGreaterThan(0);
    expect(s.body.applied_restrictions).toEqual({ diet: 'nonveg', allergens: [] });
    const m = await api().get('/api/restaurants/R001/menu');
    expect(m.status).toBe(200);
    expect(m.body.dish_count).toBe(25);
  });

  it('guest request filters still apply (a guest asking for Jain only sees Jain-safe dishes)', async () => {
    const s = await api().get('/api/restaurants?city=Bengaluru&diet=jain&page_size=10');
    expect(s.status).toBe(200);
    for (const r of s.body.results) for (const d of r.top_matches) expect(d.veg_type).toBe('veg');
  });

  it.each([
    ['get', '/api/cart'],
    ['post', '/api/cart/items'],
    ['delete', '/api/cart'],
    ['post', '/api/orders/preview'],
    ['post', '/api/orders'],
    ['get', '/api/orders'],
    ['get', '/api/orders/ord_anything'],
    ['post', '/api/orders/ord_anything/cancel'],
    ['get', '/api/me'],
    ['patch', '/api/me'],
    ['get', '/api/genie/conversations'],
    ['post', '/api/genie/conversations'],
  ] as const)('guests cannot %s %s', async (method, path) => {
    const r = await api()[method](path).send({ dish_id: 'D0001', quantity: 1, confirmation_id: 'cnf_x' });
    expect(r.status).toBe(401);
  });

  it('a bad token on a public route is rejected, never treated as a guest', async () => {
    const r = await api().get('/api/restaurants').set(bearer('not-a-token'));
    expect(r.status).toBe(401);
  });

  it('signed-in search is personalised to the profile', async () => {
    const t = await evalUser({ diet: 'veg', allergens: ['dairy'] });
    const r = await api().get('/api/restaurants?page_size=5').set(bearer(t));
    expect(r.status).toBe(200);
    expect(r.body.applied_restrictions.diet).toBe('veg');
    expect(r.body.applied_restrictions.allergens).toContain('dairy');
  });

  it("one customer cannot read or cancel another customer's order", async () => {
    const a = await evalUser({ diet: 'nonveg' });
    const b = await evalUser({ diet: 'nonveg' });
    expect((await api().post('/api/cart/items').set(bearer(a)).send({ dish_id: 'D0001', quantity: 1 })).status).toBe(200);
    const p = await api().post('/api/orders/preview').set(bearer(a));
    expect(p.status).toBe(200);
    const placed = await api().post('/api/orders').set(bearer(a)).send({ confirmation_id: p.body.confirmation_id });
    expect(placed.status).toBe(201);
    const id = placed.body.order_id;
    expect((await api().get(`/api/orders/${id}`).set(bearer(b))).status).toBe(404);
    expect((await api().post(`/api/orders/${id}/cancel`).set(bearer(b))).status).toBe(404);
    // B's confirmation cannot be replayed against A's preview either.
    expect((await api().post('/api/orders').set(bearer(b)).send({ confirmation_id: p.body.confirmation_id })).status).toBeGreaterThanOrEqual(400);
  });
});
