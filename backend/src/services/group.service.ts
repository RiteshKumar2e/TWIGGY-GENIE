import { randomBytes } from 'node:crypto';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { db, schema } from '../db/client.js';
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';
import { newId, sha256 } from '../lib/ids.js';
import { checkDish } from '../domain/guardrails.js';
import { availability, deliverable, dishFacts, getRestaurant, loadUserContext, policyFor } from './context.service.js';
import { getMenu, restaurantCard } from './catalog.service.js';
import { addToCart, clearCart, fees, viewCart } from './cart.service.js';
import { getProfile } from './user.service.js';

/**
 * Group orders. Anyone with the share link can add dishes under their name, but every dish is
 * checked against the host's diet and allergens (the order is placed on the host's account), and
 * checkout goes through the host's normal cart → preview → confirm flow. Nothing here can place
 * an order on its own.
 */

const GROUP_TTL_MS = 24 * 60 * 60_000;
const MAX_LINES = 60;

type GroupRow = typeof schema.groupOrders.$inferSelect;

export interface Participant {
  userId: string | null;
  /** Raw guest key from the client; only its hash is stored. */
  key: string | null;
}

const newShareCode = () => randomBytes(12).toString('base64url');
const newParticipantKey = () => `gpk_${randomBytes(24).toString('base64url')}`;

/** Display names are user text: trimmed, control characters removed, short. */
export function cleanName(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
}

async function loadGroup(code: string): Promise<GroupRow> {
  const g = await db.select().from(schema.groupOrders).where(eq(schema.groupOrders.shareCode, code)).get();
  if (!g) throw new AppError('NOT_FOUND', 'This group order link is not valid.');
  return g;
}

const isExpired = (g: GroupRow) => g.expiresAt < Date.now();

function assertOpen(g: GroupRow) {
  if (isExpired(g)) throw new AppError('CONFLICT', 'This group order has expired. Ask the host for a new link.');
  if (g.status !== 'open') throw new AppError('CONFLICT', 'The host is checking out this group order, so it is closed for changes.');
}

function assertHost(g: GroupRow, userId: string | null) {
  if (!userId || g.hostUserId !== userId) throw new AppError('FORBIDDEN', 'Only the host can do this.');
}

const firstName = (name: string | null | undefined, fallback: string) => (name?.trim().split(/\s+/)[0] || fallback).slice(0, 40);

const ownsItem = (item: { participantUserId: string | null; participantKeyHash: string | null }, who: Participant) =>
  (who.userId != null && item.participantUserId === who.userId) || (who.key != null && item.participantKeyHash === sha256(who.key));

export async function createGroup(hostUserId: string, restaurantId: string) {
  const r = await getRestaurant(restaurantId);
  if (!r) throw new AppError('NOT_FOUND', `Restaurant ${restaurantId} not found.`);
  const { profile } = await loadUserContext(hostUserId);
  const a = availability(r);
  if (!a.open) throw new AppError('RESTAURANT_CLOSED', a.reason ?? 'Restaurant closed.');
  const d = deliverable(r, profile);
  if (!d.open) throw new AppError('RESTAURANT_NOT_DELIVERABLE', d.reason ?? 'Restaurant does not deliver to you.');
  const shareCode = newShareCode();
  await db.insert(schema.groupOrders).values({ id: newId('grp'), hostUserId, restaurantId, shareCode, expiresAt: Date.now() + GROUP_TTL_MS });
  return viewGroup(shareCode, { userId: hostUserId, key: null });
}

export async function viewGroup(code: string, who: Participant) {
  const g = await loadGroup(code);
  const r = await getRestaurant(g.restaurantId);
  if (!r) throw new AppError('NOT_FOUND', 'Restaurant not found.');
  const host = await getProfile(g.hostUserId);
  const rows = await db.select().from(schema.groupOrderItems).where(eq(schema.groupOrderItems.groupId, g.id)).orderBy(asc(schema.groupOrderItems.addedAt)).all();
  const dishIds = [...new Set(rows.map((x) => x.dishId))];
  const dishes = dishIds.length ? await db.select().from(schema.dishes).where(inArray(schema.dishes.id, dishIds)).all() : [];
  const byId = new Map(dishes.map((d) => [d.id, d]));
  const isHost = who.userId === g.hostUserId;

  const items = rows.map((x) => {
    const dish = byId.get(x.dishId);
    const price = dish?.price ?? 0;
    return {
      item_id: x.id,
      participant_name: x.participantName,
      dish_id: x.dishId,
      dish_name: dish?.name ?? 'Unavailable dish',
      veg_type: dish?.vegType ?? 'veg',
      price,
      quantity: x.quantity,
      line_total: price * x.quantity,
      mine: ownsItem(x, who),
      removable: isHost || ownsItem(x, who),
    };
  });
  const subtotal = items.reduce((s, i) => s + i.line_total, 0);
  const people = [...new Set(items.map((i) => i.participant_name))].map((name) => ({
    name,
    item_count: items.filter((i) => i.participant_name === name).reduce((s, i) => s + i.quantity, 0),
    subtotal: items.filter((i) => i.participant_name === name).reduce((s, i) => s + i.line_total, 0),
  }));
  const avail = availability(r);

  return {
    code: g.shareCode,
    status: isExpired(g) ? ('expired' as const) : g.status,
    expires_at: new Date(g.expiresAt).toISOString(),
    host_name: firstName(host.displayName, 'Your friend'),
    is_host: isHost,
    restaurant: restaurantCard(r),
    accepting_orders: avail.open,
    not_accepting_reason: avail.reason ?? null,
    items,
    people,
    subtotal,
    estimated_total: subtotal > 0 ? fees(subtotal).total : 0,
    rules: `Every dish is checked against ${firstName(host.displayName, 'the host')}'s diet and allergy settings, because the order is placed on their account. Only dishes that fit are shown.`,
  };
}

/** The menu friends pick from: only dishes that pass the host's guardrails. Restrictions themselves stay private. */
export async function groupMenu(code: string) {
  const g = await loadGroup(code);
  const menu = await getMenu(g.hostUserId, g.restaurantId, { eligibleOnly: true });
  return {
    restaurant: menu.restaurant,
    accepting_orders: menu.accepting_orders,
    not_accepting_reason: menu.not_accepting_reason,
    dishes: menu.dishes.map((d) => ({
      dish_id: d.dish_id, name: d.name, price: d.price, veg_type: d.veg_type, spice_level: d.spice_level, rating: d.rating, eta_minutes: d.eta_minutes,
    })),
  };
}

export async function addGroupItem(code: string, who: Participant, input: { dishId: string; quantity: number; name?: string }) {
  const g = await loadGroup(code);
  assertOpen(g);

  let participantName: string;
  let key = who.key;
  if (who.userId) {
    const p = await getProfile(who.userId);
    participantName = cleanName(input.name ?? '') || firstName(p.displayName, 'Friend');
  } else {
    participantName = cleanName(input.name ?? '');
    if (!participantName) throw new AppError('VALIDATION_ERROR', 'Tell your friends who you are: add your name first.');
    key ??= newParticipantKey();
  }

  const dish = await db.select().from(schema.dishes).where(eq(schema.dishes.id, input.dishId)).get();
  if (!dish || dish.restaurantId !== g.restaurantId) throw new AppError('NOT_FOUND', 'That dish is not on this restaurant\'s menu.');
  if (!dish.isActive) throw new AppError('DISH_UNAVAILABLE', `${dish.name} is no longer available.`);
  const r = await getRestaurant(g.restaurantId);
  const a = r ? availability(r) : { open: false, reason: 'Restaurant not found.' };
  if (!a.open) throw new AppError('RESTAURANT_CLOSED', a.reason ?? 'Restaurant closed.');

  // Guardrails: the host's diet and allergens decide, exactly as they will at checkout.
  const { profile } = await loadUserContext(g.hostUserId);
  const violations = checkDish(dishFacts(dish), policyFor(profile, null));
  if (violations.length) {
    const code = violations.some((v) => v.code === 'ALLERGEN_VIOLATION') ? 'ALLERGEN_VIOLATION' : violations[0]!.code;
    throw new AppError(code, `${dish.name} doesn't fit the host's diet or allergy settings, so it can't join this group order.`);
  }

  const rows = await db.select().from(schema.groupOrderItems).where(eq(schema.groupOrderItems.groupId, g.id)).all();
  if (rows.length >= MAX_LINES) throw new AppError('QUANTITY_LIMIT', 'This group order is full.');
  const totalForDish = rows.filter((x) => x.dishId === dish.id).reduce((s, x) => s + x.quantity, 0) + input.quantity;
  if (totalForDish > env.MAX_ITEM_QUANTITY) throw new AppError('QUANTITY_LIMIT', `Maximum ${env.MAX_ITEM_QUANTITY} of one dish per order.`);

  const keyHash = !who.userId && key ? sha256(key) : null;
  const existing = rows.find((x) => x.dishId === dish.id && x.participantName === participantName && ownsItem(x, { userId: who.userId, key }));
  if (existing) {
    await db.update(schema.groupOrderItems).set({ quantity: existing.quantity + input.quantity }).where(eq(schema.groupOrderItems.id, existing.id));
  } else {
    await db.insert(schema.groupOrderItems).values({
      id: newId('gpi'), groupId: g.id, participantName, participantUserId: who.userId, participantKeyHash: keyHash, dishId: dish.id, quantity: input.quantity,
    });
  }
  return { participant_key: who.userId ? null : key, group: await viewGroup(code, { userId: who.userId, key }) };
}

export async function removeGroupItem(code: string, who: Participant, itemId: string) {
  const g = await loadGroup(code);
  assertOpen(g);
  const item = await db.select().from(schema.groupOrderItems)
    .where(and(eq(schema.groupOrderItems.id, itemId), eq(schema.groupOrderItems.groupId, g.id))).get();
  if (!item) throw new AppError('NOT_FOUND', 'Item not found in this group order.');
  if (who.userId !== g.hostUserId && !ownsItem(item, who)) throw new AppError('FORBIDDEN', 'You can only remove the dishes you added.');
  await db.delete(schema.groupOrderItems).where(eq(schema.groupOrderItems.id, item.id));
  return viewGroup(code, who);
}

/**
 * Host only: locks the group and moves its dishes into the host's own cart. Each line goes through
 * addToCart, so diet, allergen, budget, quantity and open-hours rules run again. If any line is
 * refused, the cart is cleared, the group stays open, and the host sees why.
 */
export async function checkoutGroup(code: string, hostUserId: string) {
  const g = await loadGroup(code);
  assertHost(g, hostUserId);
  if (isExpired(g)) throw new AppError('CONFLICT', 'This group order has expired.');
  const rows = await db.select().from(schema.groupOrderItems).where(eq(schema.groupOrderItems.groupId, g.id)).all();
  if (!rows.length) throw new AppError('CART_EMPTY', 'Nobody has added anything yet.');

  const qty = new Map<string, number>();
  for (const x of rows) qty.set(x.dishId, (qty.get(x.dishId) ?? 0) + x.quantity);

  await db.update(schema.groupOrders).set({ status: 'locked' }).where(eq(schema.groupOrders.id, g.id));
  try {
    await clearCart(hostUserId);
    for (const [dishId, quantity] of qty) {
      await addToCart(hostUserId, { dishId, quantity, mode: 'set', replaceCart: true });
    }
  } catch (e) {
    await clearCart(hostUserId).catch(() => undefined);
    await db.update(schema.groupOrders).set({ status: 'open' }).where(eq(schema.groupOrders.id, g.id));
    throw e;
  }
  return { cart: await viewCart(hostUserId), group: await viewGroup(code, { userId: hostUserId, key: null }) };
}

/** Host only: reopen a locked group so friends can change their picks. */
export async function reopenGroup(code: string, hostUserId: string) {
  const g = await loadGroup(code);
  assertHost(g, hostUserId);
  if (isExpired(g)) throw new AppError('CONFLICT', 'This group order has expired.');
  await db.update(schema.groupOrders).set({ status: 'open' }).where(eq(schema.groupOrders.id, g.id));
  return viewGroup(code, { userId: hostUserId, key: null });
}
