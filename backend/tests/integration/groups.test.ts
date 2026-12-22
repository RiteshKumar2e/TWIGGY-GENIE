import { describe, expect, it } from 'vitest';
import { api, bearer, evalUser, fixtures, hasDb } from './helpers.js';

const r001 = fixtures.r001Dishes;
const safeVeg = fixtures.safeVegDish;
const meatAtR001 = r001.find((d) => d.veg_type === 'nonveg');

const view = (code: string, token?: string, participant_key?: string) => {
  const req = api().post(`/api/groups/${code}/view`).send(participant_key ? { participant_key } : {});
  return token ? req.set(bearer(token)) : req;
};

describe.skipIf(!hasDb)('group orders', () => {
  it('lets a guest join from the link, keeps each person\'s items apart, and checks out into the host cart', async () => {
    const host = await evalUser({ diet: 'veg' });
    const created = await api().post('/api/groups').set(bearer(host)).send({ restaurant_id: 'R001' });
    expect(created.status).toBe(201);
    const code = created.body.code as string;
    expect(created.body.is_host).toBe(true);

    // The menu friends see hides dishes that break the host's diet.
    const menu = await api().get(`/api/groups/${code}/menu`);
    expect(menu.status).toBe(200);
    expect(menu.body.dishes.every((d: { veg_type: string }) => d.veg_type === 'veg')).toBe(true);
    expect(menu.body).not.toHaveProperty('applied_restrictions');

    // A guest must give a name, then gets a private key for their own items.
    const noName = await api().post(`/api/groups/${code}/items`).send({ dish_id: safeVeg.id, quantity: 1 });
    expect(noName.status).toBe(400);
    const guest = await api().post(`/api/groups/${code}/items`).send({ dish_id: safeVeg.id, quantity: 2, name: 'Asha' });
    expect(guest.status).toBe(201);
    const key = guest.body.participant_key as string;
    expect(key).toMatch(/^gpk_/);
    expect(guest.body.group.items).toHaveLength(1);
    expect(guest.body.group.items[0]).toMatchObject({ participant_name: 'Asha', quantity: 2, mine: true });

    // Someone else without the key cannot remove Asha's item; the host can see it but it is not "mine".
    const itemId = guest.body.group.items[0].item_id as string;
    const stranger = await api().post(`/api/groups/${code}/items/${itemId}/remove`).send({});
    expect(stranger.status).toBe(403);
    const hostView = await view(code, host);
    expect(hostView.body.items[0].mine).toBe(false);
    expect(hostView.body.items[0].removable).toBe(true);

    // Only the host can check out; checkout fills the host's own cart, then the normal preview applies.
    const guestCheckout = await api().post(`/api/groups/${code}/checkout`).send({});
    expect(guestCheckout.status).toBe(401);
    const out = await api().post(`/api/groups/${code}/checkout`).set(bearer(host));
    expect(out.status).toBe(200);
    expect(out.body.group.status).toBe('locked');
    expect(out.body.cart.items).toEqual([expect.objectContaining({ dish_id: safeVeg.id, quantity: 2 })]);

    // Locked: friends can no longer change it.
    const late = await api().post(`/api/groups/${code}/items`).send({ dish_id: safeVeg.id, quantity: 1, name: 'Ravi' });
    expect(late.status).toBe(409);

    const preview = await api().post('/api/orders/preview').set(bearer(host));
    expect(preview.status).toBe(200);
    expect(preview.body.confirmation_id).toBeTruthy();
  });

  it.skipIf(!meatAtR001)('refuses a dish that breaks the host\'s diet, even when a friend adds it', async () => {
    const host = await evalUser({ diet: 'veg' });
    const { body } = await api().post('/api/groups').set(bearer(host)).send({ restaurant_id: 'R001' });
    const r = await api().post(`/api/groups/${body.code}/items`).send({ dish_id: meatAtR001!.id, quantity: 1, name: 'Kabir' });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('DIET_VIOLATION');
  });

  it('refuses dishes from another restaurant and unknown links', async () => {
    const host = await evalUser({ diet: 'veg' });
    const { body } = await api().post('/api/groups').set(bearer(host)).send({ restaurant_id: 'R001' });
    const other = await api().post(`/api/groups/${body.code}/items`).send({ dish_id: fixtures.otherBlrRestaurantDish.id, quantity: 1, name: 'Meera' });
    expect(other.status).toBe(404);
    const missing = await view('not-a-real-group-code');
    expect(missing.status).toBe(404);
  });
});
