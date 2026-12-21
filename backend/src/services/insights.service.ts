import { and, desc, eq, inArray } from 'drizzle-orm';
import { db, schema } from '../db/client.js';
import { checkDish } from '../domain/guardrails.js';
import { dishFacts, loadUserContext, policyFor } from './context.service.js';

/**
 * Preference memory (G2), derived only from the user's real, non-cancelled order history.
 * Suggestions are re-checked against today's diet and allergen policy, so a past favourite
 * that is no longer safe (e.g. after adding an allergen) is never suggested.
 */
export async function preferenceInsights(userId: string) {
  const { profile } = await loadUserContext(userId);
  const policy = policyFor(profile);
  const orders = await db
    .select({ id: schema.orders.id, restaurantId: schema.orders.restaurantId, total: schema.orders.total })
    .from(schema.orders)
    .where(and(eq(schema.orders.userId, userId), inArray(schema.orders.status, ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'])))
    .orderBy(desc(schema.orders.createdAt))
    .limit(50)
    .all();
  if (orders.length === 0) return { order_count: 0, favourite_cuisines: [], favourite_dishes: [], average_order_value: null };

  const items = await db.select().from(schema.orderItems).where(inArray(schema.orderItems.orderId, orders.map((o) => o.id))).all();
  const rests = await db.select().from(schema.restaurants).where(inArray(schema.restaurants.id, [...new Set(orders.map((o) => o.restaurantId))])).all();
  const dishes = await db.select().from(schema.dishes).where(inArray(schema.dishes.id, [...new Set(items.map((i) => i.dishId))])).all();
  const restById = new Map(rests.map((r) => [r.id, r]));
  const dishById = new Map(dishes.map((d) => [d.id, d]));

  const cuisineCount = new Map<string, number>();
  for (const o of orders) {
    const c = restById.get(o.restaurantId)?.cuisine;
    if (c) cuisineCount.set(c, (cuisineCount.get(c) ?? 0) + 1);
  }
  const dishCount = new Map<string, number>();
  for (const i of items) dishCount.set(i.dishId, (dishCount.get(i.dishId) ?? 0) + i.quantity);

  const favouriteDishes = [...dishCount.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([id, qty]) => ({ d: dishById.get(id), qty }))
    .filter((x): x is { d: NonNullable<typeof x.d>; qty: number } => x.d !== undefined)
    .filter((x) => checkDish(dishFacts(x.d), policy).length === 0)
    .slice(0, 5)
    .map((x) => ({ dish_id: x.d.id, name: x.d.name, restaurant_id: x.d.restaurantId, restaurant_name: restById.get(x.d.restaurantId)?.name ?? null, times_ordered: x.qty, price: x.d.price }));

  return {
    order_count: orders.length,
    favourite_cuisines: [...cuisineCount.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([cuisine, count]) => ({ cuisine, orders: count })),
    favourite_dishes: favouriteDishes,
    average_order_value: Math.round(orders.reduce((s, o) => s + o.total, 0) / orders.length),
  };
}
