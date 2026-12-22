import { and, eq, inArray, sql } from 'drizzle-orm';
import { db, schema } from '../db/client.js';
import type { Diet } from '../db/schema.js';
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';
import { newId, parseJsonArray } from '../lib/ids.js';
import { normalizeAllergens } from '../domain/allergens.js';
import { stricterDiet } from '../domain/diet.js';
import { checkBudget, checkDish, isHighValue, type SafetyPolicy } from '../domain/guardrails.js';
import { estimateEta, type EtaEstimate } from '../domain/eta.js';
import { priceBreakdown, type PriceLine } from '../domain/pricing.js';
import {
  availability,
  deliverable,
  dishFacts,
  loadUserContext,
  policyFor,
  type CartRow,
  type DishRow,
  type RestaurantRow,
  type UserContext,
} from './context.service.js';
import { restaurantCard } from './catalog.service.js';

export interface CartIssue {
  code: 'RESTAURANT_CLOSED' | 'DISH_UNAVAILABLE' | 'RESTAURANT_NOT_DELIVERABLE' | 'ALLERGEN_VIOLATION' | 'ALLERGEN_INFO_MISSING' | 'DIET_VIOLATION' | 'BUDGET_EXCEEDED' | 'QUANTITY_LIMIT';
  message: string;
  dish_id?: string;
}

export interface CartLine {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number | null;
  allergens: string[] | null;
  prep_minutes: number | null;
  ok: boolean;
  issues: string[];
}

export interface CartView {
  cart_id: string;
  version: number;
  restaurant: ReturnType<typeof restaurantCard> | null;
  items: CartLine[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  platform_fee: number;
  /** Tax in whole rupees; 0 unless TAX_RATE_BPS is configured. */
  tax: number;
  tax_rate_percent: number;
  total: number;
  /** The same total in paise, as payment records store it. */
  total_paise: number;
  /** Each charge with a plain explanation, in display order. */
  price_lines: PriceLine[];
  eta: EtaEstimate | null;
  restrictions: { diet: Diet; allergens: string[]; budget_limit: number | null; budget_source: string | null };
  high_value: boolean;
  valid: boolean;
  issues: CartIssue[];
  delivery: { city: string | null; address: string | null; point: string | null; address_id: string | null };
}

/** Internal: cart plus loaded rows, used by both view_cart and preview/place. */
export interface CartState {
  cart: CartRow;
  restaurant: RestaurantRow | null;
  lines: Array<{ dish: DishRow; quantity: number }>;
  ctx: UserContext;
  policy: SafetyPolicy;
  view: CartView;
}

export async function getOrCreateCart(userId: string): Promise<CartRow> {
  const existing = await db.select().from(schema.carts).where(eq(schema.carts.userId, userId)).get();
  if (existing) return existing;
  await db.insert(schema.carts).values({ id: newId('cart'), userId }).onConflictDoNothing();
  const created = await db.select().from(schema.carts).where(eq(schema.carts.userId, userId)).get();
  if (!created) throw new AppError('INTERNAL', 'Could not create cart.');
  return created;
}

/** Server-side pricing for a subtotal: every total in the app comes from here. */
export function pricing(subtotal: number) {
  return priceBreakdown(subtotal, { deliveryFee: env.DELIVERY_FEE_INR, platformFee: env.PLATFORM_FEE_INR, taxRateBps: env.TAX_RATE_BPS });
}

export function fees(subtotal: number) {
  const p = pricing(subtotal);
  return { delivery_fee: p.delivery_fee, platform_fee: p.platform_fee, total: p.total };
}

/** Loads the cart and re-validates every line against current data and policy. */
export async function loadCartState(userId: string): Promise<CartState> {
  const ctx = await loadUserContext(userId);
  const cart = await getOrCreateCart(userId);
  const items = await db.select().from(schema.cartItems).where(eq(schema.cartItems.cartId, cart.id)).all();
  const dishRows = items.length
    ? await db.select().from(schema.dishes).where(inArray(schema.dishes.id, items.map((i) => i.dishId))).all()
    : [];
  const dishById = new Map(dishRows.map((d) => [d.id, d]));
  const lines = items
    .map((i) => ({ dish: dishById.get(i.dishId), quantity: i.quantity }))
    .filter((l): l is { dish: DishRow; quantity: number } => l.dish !== undefined)
    .sort((a, b) => a.dish.id.localeCompare(b.dish.id));
  const restaurant =
    lines.length && cart.restaurantId
      ? ((await db.select().from(schema.restaurants).where(eq(schema.restaurants.id, cart.restaurantId)).get()) ?? null)
      : null;
  const policy = policyFor(ctx.profile, cart);
  return { cart, restaurant, lines, ctx, policy, view: buildView(cart, restaurant, lines, ctx, policy) };
}

function buildView(
  cart: CartRow,
  restaurant: RestaurantRow | null,
  lines: Array<{ dish: DishRow; quantity: number }>,
  ctx: UserContext,
  policy: SafetyPolicy,
): CartView {
  const issues: CartIssue[] = [];
  if (restaurant) {
    const a = availability(restaurant);
    if (!a.open) issues.push({ code: 'RESTAURANT_CLOSED', message: a.reason ?? 'Restaurant closed.' });
    const d = deliverable(restaurant, ctx.profile);
    if (!d.open) issues.push({ code: 'RESTAURANT_NOT_DELIVERABLE', message: d.reason ?? 'Not deliverable.' });
  }
  const outLines: CartLine[] = lines.map(({ dish, quantity }) => {
    const v = checkDish(dishFacts(dish), policy);
    v.forEach((x) => issues.push({ code: x.code, message: x.message, dish_id: dish.id }));
    if (!dish.isActive) {
      issues.push({ code: 'DISH_UNAVAILABLE', message: `${dish.name} is no longer available.`, dish_id: dish.id });
    }
    if (quantity > env.MAX_ITEM_QUANTITY) {
      issues.push({ code: 'QUANTITY_LIMIT', message: `Maximum ${env.MAX_ITEM_QUANTITY} of one dish per order.`, dish_id: dish.id });
    }
    return {
      dish_id: dish.id,
      name: dish.name,
      quantity,
      unit_price: dish.price,
      line_total: dish.price * quantity,
      veg_type: dish.vegType,
      jain_friendly: dish.jainFriendly,
      spice_level: dish.spiceLevel,
      allergens: parseJsonArray(dish.allergensJson),
      prep_minutes: dish.prepMinutes,
      ok: v.length === 0 && dish.isActive,
      issues: [...v.map((x) => x.message), ...(!dish.isActive ? [`${dish.name} is no longer available.`] : [])],
    };
  });
  const subtotal = outLines.reduce((s, l) => s + l.line_total, 0);
  const f = pricing(subtotal);
  const budget = checkBudget(f.total, policy);
  if (!budget.ok) issues.push({ code: 'BUDGET_EXCEEDED', message: budget.message ?? 'Over budget.' });

  // An order is ready when its slowest dish is ready.
  const preps = lines.map((l) => l.dish.prepMinutes);
  const maxPrep = preps.length && preps.every((p) => p !== null) ? Math.max(...(preps as number[])) : null;
  const eta = restaurant ? estimateEta(restaurant, maxPrep, ctx.deliveryPoint) : null;

  return {
    cart_id: cart.id,
    version: cart.version,
    restaurant: restaurant ? restaurantCard(restaurant) : null,
    items: outLines,
    item_count: outLines.reduce((s, l) => s + l.quantity, 0),
    subtotal,
    delivery_fee: f.delivery_fee,
    platform_fee: f.platform_fee,
    tax: f.tax,
    tax_rate_percent: f.tax_rate_percent,
    total: f.total,
    total_paise: f.total_paise,
    price_lines: f.lines,
    eta,
    restrictions: { diet: policy.diet, allergens: policy.allergens, budget_limit: policy.budgetLimit, budget_source: policy.budgetSource },
    high_value: isHighValue(f.total),
    valid: outLines.length > 0 && issues.length === 0,
    issues,
    delivery: {
      city: ctx.profile.city,
      address: ctx.profile.deliveryAddress,
      point: ctx.deliveryPoint?.source ?? null,
      address_id: ctx.profile.selectedAddressId,
    },
  };
}

export async function viewCart(userId: string): Promise<CartView> {
  return (await loadCartState(userId)).view;
}

export interface AddToCartInput {
  dishId: string;
  quantity: number;
  mode?: 'add' | 'set';
  replaceCart?: boolean;
  maxTotal?: number;
  diet?: Diet;
  avoidAllergens?: string[];
}

/**
 * Adds, updates or removes (mode "set" with quantity 0) a cart line.
 * Guardrails run on every call; a rejected mutation leaves the cart untouched.
 */
export async function addToCart(userId: string, input: AddToCartInput) {
  const mode = input.mode ?? 'add';
  if (mode === 'add' && input.quantity < 1) throw new AppError('VALIDATION_ERROR', 'quantity must be at least 1 in "add" mode.');

  const dish = await db.select().from(schema.dishes).where(eq(schema.dishes.id, input.dishId)).get();
  if (!dish) throw new AppError('NOT_FOUND', `Dish ${input.dishId} not found.`);
  const restaurant = await db.select().from(schema.restaurants).where(eq(schema.restaurants.id, dish.restaurantId)).get();
  if (!restaurant) throw new AppError('NOT_FOUND', 'Restaurant not found.');

  const state = await loadCartState(userId);
  const { cart, ctx } = state;
  const warnings: string[] = [];

  // Request-scoped restrictions are merged into the cart; they can only tighten.
  const nextDietOverride = input.diet ? stricterDiet(cart.dietOverride ?? ctx.profile.diet, input.diet) : cart.dietOverride;
  if (input.diet && stricterDiet(ctx.profile.diet, input.diet) !== input.diet) {
    warnings.push(`Your profile diet (${ctx.profile.diet}) is stricter than "${input.diet}" and still applies.`);
  }
  const nextExtraAllergens = normalizeAllergens([...(parseJsonArray(cart.extraAllergensJson) ?? []), ...(input.avoidAllergens ?? [])]);
  // The latest budget the user states for this order replaces the earlier one ("under 300", then
  // "ok, up to 500"). The profile budget is still the ceiling: resolvePolicy always takes the lowest.
  const nextMaxTotal = input.maxTotal !== undefined ? input.maxTotal : cart.maxTotal;
  const nextCart = { ...cart, dietOverride: nextDietOverride ?? null, extraAllergensJson: JSON.stringify(nextExtraAllergens), maxTotal: nextMaxTotal ?? null };
  const policy = policyFor(ctx.profile, nextCart);

  const existingLine = state.lines.find((l) => l.dish.id === dish.id);
  const differentRestaurant = state.lines.length > 0 && cart.restaurantId !== dish.restaurantId;
  const clearing = differentRestaurant && input.replaceCart === true;
  if (differentRestaurant && !clearing) {
    throw new AppError(
      'CART_RESTAURANT_CONFLICT',
      `Your cart has items from ${state.restaurant?.name ?? 'another restaurant'}. A cart holds one restaurant; pass replace_cart=true to start a new cart.`,
      { current_restaurant_id: cart.restaurantId },
    );
  }
  const baseQty = clearing ? 0 : (existingLine?.quantity ?? 0);
  const newQty = mode === 'add' ? baseQty + input.quantity : input.quantity;

  if (newQty > 0) {
    if (!dish.isActive) throw new AppError('DISH_UNAVAILABLE', `${dish.name} is no longer available.`);
    const a = availability(restaurant);
    if (!a.open) throw new AppError('RESTAURANT_CLOSED', a.reason ?? 'Restaurant closed.');
    const d = deliverable(restaurant, ctx.profile);
    if (!d.open) throw new AppError('RESTAURANT_NOT_DELIVERABLE', d.reason ?? 'Restaurant does not deliver to you.');
    if (newQty > env.MAX_ITEM_QUANTITY) throw new AppError('QUANTITY_LIMIT', `Maximum ${env.MAX_ITEM_QUANTITY} of one dish per order.`);

    const violations = checkDish(dishFacts(dish), policy);
    if (violations.length) {
      const code = violations.find((v) => v.code === 'ALLERGEN_VIOLATION')?.code ?? violations[0]!.code;
      throw new AppError(code, violations.map((v) => v.message).join(' '), { violations });
    }

    // Projected total with this change (only enforced when the cart grows).
    const otherLines = clearing ? [] : state.lines.filter((l) => l.dish.id !== dish.id);
    const subtotal = otherLines.reduce((s, l) => s + l.dish.price * l.quantity, 0) + dish.price * newQty;
    const projected = fees(subtotal).total;
    const budget = checkBudget(projected, policy);
    if (!budget.ok && newQty > baseQty) {
      throw new AppError('BUDGET_EXCEEDED', budget.message ?? 'Over budget.', { projected_total: projected, budget_limit: budget.limit });
    }
  } else if (!existingLine) {
    throw new AppError('NOT_FOUND', `${dish.name} is not in your cart.`);
  }

  const now = Date.now();
  const remainingAfter = clearing ? (newQty > 0 ? 1 : 0) : state.lines.filter((l) => l.dish.id !== dish.id).length + (newQty > 0 ? 1 : 0);
  await db.transaction(async (tx) => {
    const changed = await tx.update(schema.carts).set({
        version: sql`${schema.carts.version} + 1`,
        restaurantId: remainingAfter > 0 ? dish.restaurantId : null,
        dietOverride: nextCart.dietOverride,
        extraAllergensJson: nextCart.extraAllergensJson,
        maxTotal: nextCart.maxTotal,
        updatedAt: now,
      })
      .where(and(
        eq(schema.carts.id, cart.id),
        eq(schema.carts.userId, userId),
        eq(schema.carts.version, cart.version),
      ));
    if (changed.rowsAffected !== 1) {
      throw new AppError('CART_CHANGED', 'Your cart changed during this update. Refresh it and try again.');
    }
    if (clearing) await tx.delete(schema.cartItems).where(eq(schema.cartItems.cartId, cart.id));
    if (newQty > 0) {
      await tx.insert(schema.cartItems)
        .values({ id: newId('ci'), cartId: cart.id, dishId: dish.id, quantity: newQty })
        .onConflictDoUpdate({ target: [schema.cartItems.cartId, schema.cartItems.dishId], set: { quantity: newQty } });
    } else {
      await tx.delete(schema.cartItems)
        .where(and(eq(schema.cartItems.cartId, cart.id), eq(schema.cartItems.dishId, dish.id)));
    }
  });

  const view = await viewCart(userId);
  return {
    action: newQty === 0 ? 'removed' : mode === 'set' ? 'quantity_set' : 'added',
    dish_id: dish.id,
    dish_name: dish.name,
    quantity_in_cart: newQty,
    warnings,
    cart: view,
  };
}

/** Empties the cart and resets request-scoped restrictions. */
export async function clearCart(userId: string): Promise<CartView> {
  const cart = await getOrCreateCart(userId);
  await db.transaction(async (tx) => {
    const changed = await tx.update(schema.carts)
      .set({ version: sql`${schema.carts.version} + 1`, restaurantId: null, maxTotal: null, dietOverride: null, extraAllergensJson: '[]', updatedAt: Date.now() })
      .where(and(eq(schema.carts.id, cart.id), eq(schema.carts.userId, userId), eq(schema.carts.version, cart.version)));
    if (changed.rowsAffected !== 1) {
      throw new AppError('CART_CHANGED', 'Your cart changed while clearing it. Refresh and try again.');
    }
    await tx.delete(schema.cartItems).where(eq(schema.cartItems.cartId, cart.id));
  });
  return viewCart(userId);
}
