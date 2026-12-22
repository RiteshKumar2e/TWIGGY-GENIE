import { AppError } from '../lib/errors.js';
import { addToCart, viewCart } from './cart.service.js';
import { getOrderForUser } from './order.service.js';

export interface ReorderResult {
  order_id: string;
  restaurant: { id: string; name: string } | null;
  added: Array<{ dish_id: string; name: string; quantity: number; unit_price: number }>;
  price_changed: Array<{ dish_id: string; name: string; old_price: number; new_price: number }>;
  skipped: Array<{ dish_id: string; name: string; code: string; reason: string }>;
  cart: Awaited<ReturnType<typeof viewCart>>;
}

/**
 * Puts a past order back in the cart, one line at a time through addToCart, so every current rule
 * applies again: restaurant open and deliverable, dish still listed, today's price, the user's
 * current diet and allergens, and their budget. Nothing is copied from the old order except the
 * dish ids and quantities. A line that fails is reported, not forced in.
 */
export async function reorder(userId: string, orderId: string, opts: { replaceCart?: boolean } = {}): Promise<ReorderResult> {
  // Ownership: getOrderForUser only finds orders of this user (others get NOT_FOUND).
  const order = await getOrderForUser(userId, orderId);
  const result: Omit<ReorderResult, 'cart'> = {
    order_id: order.order_id,
    restaurant: order.restaurant ? { id: order.restaurant.id, name: order.restaurant.name } : null,
    added: [],
    price_changed: [],
    skipped: [],
  };

  let first = true;
  for (const item of order.items) {
    try {
      const r = await addToCart(userId, { dishId: item.dish_id, quantity: item.quantity, mode: 'set', replaceCart: first && opts.replaceCart === true });
      first = false;
      const line = r.cart.items.find((l) => l.dish_id === item.dish_id);
      const price = line?.unit_price ?? item.unit_price;
      result.added.push({ dish_id: item.dish_id, name: line?.name ?? item.name, quantity: item.quantity, unit_price: price });
      if (price !== item.unit_price) result.price_changed.push({ dish_id: item.dish_id, name: item.name, old_price: item.unit_price, new_price: price });
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      // A cart from another restaurant stops the whole reorder: the user decides whether to replace it.
      if (e.code === 'CART_RESTAURANT_CONFLICT') throw e;
      result.skipped.push({ dish_id: item.dish_id, name: item.name, code: e.code, reason: e.message });
    }
  }
  return { ...result, cart: await viewCart(userId) };
}
