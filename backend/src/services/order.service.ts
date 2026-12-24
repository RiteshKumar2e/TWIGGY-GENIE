import { and, asc, desc, eq, gt, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import { db, schema } from '../db/client.js';
import type { OrderStatus, PaymentMethod, PaymentStatus } from '../db/schema.js';
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';
import { canonicalJson, newConfirmationId, newId, parseJsonArray, sha256 } from '../lib/ids.js';
import { logger } from '../lib/logger.js';
import { loadCartState, type CartState, type CartView } from './cart.service.js';
import { selectedAddressFor } from './address.service.js';
import { paymentJson, type PaymentChannel } from './payment.service.js';
import { minLegMs } from '../domain/rideTiming.js';
import { checkDelivery, type DeliveryCheck } from '../domain/deliveryGuard.js';

// ---------------------------------------------------------------------------
// Lifecycle state machine
// ---------------------------------------------------------------------------

export const NEXT_STATUS: Partial<Record<OrderStatus, OrderStatus>> = {
  PLACED: 'ACCEPTED',
  ACCEPTED: 'PREPARING',
  PREPARING: 'OUT_FOR_DELIVERY',
  OUT_FOR_DELIVERY: 'DELIVERED',
};
export const CANCELLABLE: readonly OrderStatus[] = ['PLACED', 'ACCEPTED'];
export const TERMINAL: readonly OrderStatus[] = ['DELIVERED', 'CANCELLED'];

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  if (to === 'CANCELLED') return CANCELLABLE.includes(from);
  return NEXT_STATUS[from] === to;
}

// ---------------------------------------------------------------------------
// Snapshot: exactly what a confirmation authorises
// ---------------------------------------------------------------------------

function snapshotOf(state: CartState) {
  const v = state.view;
  return {
    user_id: state.cart.userId,
    cart_id: v.cart_id,
    cart_version: v.version,
    restaurant_id: v.restaurant?.restaurant_id ?? null,
    items: v.items.map((i) => ({ dish_id: i.dish_id, quantity: i.quantity, unit_price: i.unit_price })),
    subtotal: v.subtotal,
    delivery_fee: v.delivery_fee,
    platform_fee: v.platform_fee,
    tax: v.tax,
    total: v.total,
    diet: v.restrictions.diet,
    allergens: v.restrictions.allergens,
    budget_limit: v.restrictions.budget_limit,
    delivery_city: v.delivery.city,
    delivery_address: v.delivery.address,
    delivery_address_id: v.delivery.address_id,
  };
}
type Snapshot = ReturnType<typeof snapshotOf>;

function assertCartOrderable(view: CartView): void {
  if (view.items.length === 0) throw new AppError('CART_EMPTY', 'Your cart is empty.');
  if (view.valid) return;
  // Report the most important issue first: safety, then availability, then budget.
  const order = ['ALLERGEN_VIOLATION', 'ALLERGEN_INFO_MISSING', 'DIET_VIOLATION', 'DISH_UNAVAILABLE', 'RESTAURANT_CLOSED', 'RESTAURANT_NOT_DELIVERABLE', 'BUDGET_EXCEEDED', 'QUANTITY_LIMIT'] as const;
  const top = order.find((c) => view.issues.some((i) => i.code === c)) ?? 'VALIDATION_ERROR';
  throw new AppError(top, view.issues.map((i) => i.message).join(' '), { issues: view.issues });
}

// ---------------------------------------------------------------------------
// preview_order
// ---------------------------------------------------------------------------

export async function previewOrder(userId: string) {
  const state = await loadCartState(userId);
  assertCartOrderable(state.view);
  const snapshot = snapshotOf(state);
  const snapshotJson = canonicalJson(snapshot);
  const id = newConfirmationId();
  const expiresAt = Date.now() + env.CONFIRMATION_TTL_SECONDS * 1000;
  await db.insert(schema.orderConfirmations).values({
    id,
    userId,
    cartId: state.cart.id,
    cartVersion: state.cart.version,
    snapshotHash: sha256(snapshotJson),
    snapshotJson,
    total: snapshot.total,
    highValue: state.view.high_value,
    highValueAckAt: null,
    expiresAt,
  });
  return {
    confirmation_id: id,
    expires_at: new Date(expiresAt).toISOString(),
    expires_in_seconds: env.CONFIRMATION_TTL_SECONDS,
    requires_high_value_ack: state.view.high_value,
    high_value_threshold: env.HIGH_VALUE_THRESHOLD_INR,
    preview: state.view,
    instructions:
      'Show this full preview to the user and wait for their explicit approval before calling place_order. ' +
      (state.view.high_value
        ? `The total exceeds ₹${env.HIGH_VALUE_THRESHOLD_INR}: the server requires a separate high-value confirmation before order placement.`
        : ''),
  };
}

/**
 * high_value_ack_at holds the second-approval state of a high-value confirmation:
 *   null      → never asked;
 *   negative  → place_order refused it once and asked for the second yes (value = -time of refusal);
 *   positive  → second approval given (value = time of approval).
 * Kept in this existing column so the rule needs no extra table or migration.
 */
const isAcknowledged = (ackAt: number | null) => ackAt !== null && ackAt > 0;

/** Record a second, explicit high-value approval in the database, never in tool arguments. */
export async function acknowledgeHighValueOrder(userId: string, confirmationId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const conf = await tx.select().from(schema.orderConfirmations)
      .where(and(eq(schema.orderConfirmations.id, confirmationId), eq(schema.orderConfirmations.userId, userId))).get();
    if (!conf) throw new AppError('CONFIRMATION_INVALID', 'Confirmation ID is not valid. Call preview_order again.');
    if (!conf.highValue) throw new AppError('VALIDATION_ERROR', 'This order does not require high-value confirmation.');
    if (conf.consumedAt !== null) throw new AppError('CONFIRMATION_USED', 'This confirmation has already been used.');
    if (conf.expiresAt <= Date.now()) throw new AppError('CONFIRMATION_EXPIRED', 'Confirmation has expired. Call preview_order again.');
    if (isAcknowledged(conf.highValueAckAt)) return;

    const updated = await tx.update(schema.orderConfirmations)
      .set({ highValueAckAt: Date.now() })
      .where(and(
        eq(schema.orderConfirmations.id, confirmationId),
        eq(schema.orderConfirmations.userId, userId),
        sql`(${schema.orderConfirmations.highValueAckAt} IS NULL OR ${schema.orderConfirmations.highValueAckAt} < 0)`,
        isNull(schema.orderConfirmations.consumedAt),
        gt(schema.orderConfirmations.expiresAt, Date.now()),
      ));
    if (updated.rowsAffected !== 1) {
      throw new AppError('CONFIRMATION_USED', 'This confirmation is no longer available.');
    }
  });
}

// ---------------------------------------------------------------------------
// place_order
// ---------------------------------------------------------------------------

/**
 * How the order is paid. Every method is a demo: nothing is charged and no card or UPI details
 * exist anywhere in the system. MCP and Genie orders default to Cash on Delivery (demo), whose
 * payment stays PAYMENT_DUE because the app never collects money.
 */
export interface PlacePayment {
  method: PaymentMethod;
  channel: PaymentChannel;
  /** Web checkout: client-generated key, stored with the payment so a retry returns the same order. */
  idempotencyKey?: string;
  /** Web checkout: the total the customer saw. Must equal the confirmed total, to the rupee. */
  expectedTotal?: number;
  /** Demo only: roll the whole placement back as if the payment had failed. */
  simulateFailure?: boolean;
}
const DEFAULT_PAYMENT: PlacePayment = { method: 'cod_demo', channel: 'mcp' };

export async function placeOrder(userId: string, input: { confirmationId: string; highValueConfirmed?: boolean; payment?: PlacePayment }) {
  const payment = input.payment ?? DEFAULT_PAYMENT;
  if (!input.confirmationId) throw new AppError('CONFIRMATION_REQUIRED', 'place_order requires the confirmation_id returned by preview_order.');
  const conf = await db.select().from(schema.orderConfirmations).where(eq(schema.orderConfirmations.id, input.confirmationId)).get();
  // Unknown and foreign confirmations get the same answer: no ownership oracle.
  if (!conf || conf.userId !== userId) throw new AppError('CONFIRMATION_INVALID', 'Confirmation ID is not valid. Call preview_order again.');
  if (conf.consumedAt !== null) {
    throw new AppError('CONFIRMATION_USED', 'This confirmation has already been used. No new order was created.', { order_id: conf.orderId });
  }
  if (conf.expiresAt <= Date.now()) throw new AppError('CONFIRMATION_EXPIRED', 'Confirmation has expired. Call preview_order again.');
  if (payment.expectedTotal !== undefined && payment.expectedTotal !== conf.total) {
    throw new AppError('PRICE_MISMATCH', `The amount on your screen (₹${payment.expectedTotal}) does not match the confirmed total (₹${conf.total}). Review the order again.`, { expected_total: payment.expectedTotal, confirmed_total: conf.total });
  }
  if (conf.highValue && !isAcknowledged(conf.highValueAckAt)) {
    // MCP clients own the conversation with the user. The flag counts only after this confirmation
    // was refused once (a negative high_value_ack_at), so the client must have asked again.
    const prompted = conf.highValueAckAt !== null && conf.highValueAckAt < 0;
    if (input.highValueConfirmed && prompted) {
      await acknowledgeHighValueOrder(userId, conf.id);
    } else {
      if (!prompted) {
        await db.update(schema.orderConfirmations)
          .set({ highValueAckAt: -Date.now() })
          .where(and(eq(schema.orderConfirmations.id, conf.id), isNull(schema.orderConfirmations.highValueAckAt)));
      }
      throw new AppError(
        'HIGH_VALUE_CONFIRMATION_REQUIRED',
        `This order is ₹${conf.total}, above ₹${env.HIGH_VALUE_THRESHOLD_INR}. Tell the user the total and ask them to confirm it once more; after that second yes, call place_order again with high_value_confirmed: true.`,
        { total: conf.total },
      );
    }
  }
  // Full revalidation against live data: availability, safety, budget, prices.
  const state = await loadCartState(userId);
  assertCartOrderable(state.view);
  const snapshot: Snapshot = snapshotOf(state);
  if (state.cart.id !== conf.cartId || state.cart.version !== conf.cartVersion || sha256(canonicalJson(snapshot)) !== conf.snapshotHash) {
    throw new AppError('CART_CHANGED', 'Your cart, prices or delivery details changed after the preview. Call preview_order again.');
  }

  const orderId = newId('ord');
  const now = Date.now();
  const v = state.view;
  const address = await selectedAddressFor(userId, v.delivery.address_id);
  const paymentStatus: PaymentStatus = payment.method === 'cod_demo' ? 'PAYMENT_DUE' : 'SIMULATED_SUCCESS';

  // Atomic section: consume confirmation + lock cart version + create order + clear cart.
  // libSQL write transactions are serialised, so two concurrent calls cannot both succeed.
  await db.transaction(async (tx) => {
    const consumed = await tx
      .update(schema.orderConfirmations)
      .set({ consumedAt: now, orderId })
      .where(
        and(
          eq(schema.orderConfirmations.id, conf.id),
          eq(schema.orderConfirmations.userId, userId),
          isNull(schema.orderConfirmations.consumedAt),
          gt(schema.orderConfirmations.expiresAt, now),
          conf.highValue ? sql`${schema.orderConfirmations.highValueAckAt} > 0` : undefined,
        ),
      );
    if (consumed.rowsAffected !== 1) {
      throw new AppError('CONFIRMATION_USED', 'This confirmation has already been used. No new order was created.');
    }
    const locked = await tx
      .update(schema.carts)
      .set({ version: sql`${schema.carts.version} + 1`, restaurantId: null, maxTotal: null, dietOverride: null, extraAllergensJson: '[]', updatedAt: now })
      .where(and(eq(schema.carts.id, conf.cartId), eq(schema.carts.userId, userId), eq(schema.carts.version, conf.cartVersion)));
    if (locked.rowsAffected !== 1) throw new AppError('CART_CHANGED', 'Your cart changed after the preview. Call preview_order again.');

    await tx.insert(schema.orders).values({
      id: orderId,
      userId,
      restaurantId: snapshot.restaurant_id as string,
      confirmationId: conf.id,
      status: 'PLACED',
      subtotal: v.subtotal,
      deliveryFee: v.delivery_fee,
      platformFee: v.platform_fee,
      taxAmount: v.tax,
      total: v.total,
      etaMinutes: v.eta?.etaMinutes ?? null,
      deliveryCity: v.delivery.city,
      deliveryAddress: v.delivery.address,
      deliveryAddressId: address?.id ?? null,
      addressLabel: address?.label ?? null,
      recipientName: address?.recipientName ?? null,
      recipientPhone: address?.phone ?? null,
      deliveryInstructions: address?.instructions ?? null,
      dietApplied: v.restrictions.diet,
      allergensAppliedJson: JSON.stringify(v.restrictions.allergens),
      createdAt: now,
      updatedAt: now,
    });
    await tx.insert(schema.orderItems).values(
      state.lines.map((l) => ({
        id: newId('oi'),
        orderId,
        dishId: l.dish.id,
        nameSnapshot: l.dish.name,
        unitPrice: l.dish.price,
        quantity: l.quantity,
        lineTotal: l.dish.price * l.quantity,
        vegType: l.dish.vegType,
        allergensJson: l.dish.allergensJson,
      })),
    );
    await tx.insert(schema.orderEvents).values({ id: newId('evt'), orderId, status: 'PLACED', actor: 'user', note: 'Order placed after explicit confirmation.', createdAt: now });
    await tx.delete(schema.cartItems).where(eq(schema.cartItems.cartId, conf.cartId));
    // The payment record is written in the same transaction as the order: both exist or neither.
    await tx.insert(schema.payments).values({
      id: newId('pay'),
      orderId,
      userId,
      method: payment.method,
      amountPaise: v.total_paise,
      currency: 'INR',
      status: paymentStatus,
      isSimulated: true,
      channel: payment.channel,
      idempotencyKey: payment.idempotencyKey ?? null,
      createdAt: now,
      updatedAt: now,
    });
    if (payment.simulateFailure && payment.method !== 'cod_demo') {
      // Thrown inside the transaction: the order, items, payment, cart clear and confirmation use all roll back.
      throw new AppError('PAYMENT_SIMULATED_FAILED', 'Demo payment failed (simulated). No order was placed and nothing was charged. Your cart is unchanged; you can try again.');
    }
  });

  logger.info('order.placed', { orderId, userId, total: v.total, payment: payment.method, channel: payment.channel });
  return getOrderForUser(userId, orderId);
}

// ---------------------------------------------------------------------------
// track_order / list / cancel
// ---------------------------------------------------------------------------

/**
 * Serverless hosts (Vercel) have no long-running process for the interval simulator in index.ts,
 * so orders are advanced on demand whenever they are read. transition() is compare-and-set, so this is race-safe.
 */
export const lazySimulator = env.SIMULATOR_ENABLED && Boolean(process.env.VERCEL);

export async function getOrderForUser(userId: string, orderId?: string) {
  if (lazySimulator && orderId) await advanceDueOrders(undefined, [orderId]);
  const order = orderId
    ? await db.select().from(schema.orders).where(and(eq(schema.orders.id, orderId), eq(schema.orders.userId, userId))).get()
    : await db.select().from(schema.orders).where(eq(schema.orders.userId, userId)).orderBy(desc(schema.orders.createdAt), desc(schema.orders.id)).limit(1).get();
  if (!order) throw new AppError('NOT_FOUND', orderId ? `Order ${orderId} not found.` : 'You have no orders yet.');
  const [items, events, restaurant, pay] = await Promise.all([
    db.select().from(schema.orderItems).where(eq(schema.orderItems.orderId, order.id)).orderBy(asc(schema.orderItems.dishId)).all(),
    db.select().from(schema.orderEvents).where(eq(schema.orderEvents.orderId, order.id)).orderBy(asc(schema.orderEvents.createdAt)).all(),
    db.select({ id: schema.restaurants.id, name: schema.restaurants.name, city: schema.restaurants.city, cuisine: schema.restaurants.cuisine })
      .from(schema.restaurants).where(eq(schema.restaurants.id, order.restaurantId)).get(),
    db.select().from(schema.payments).where(and(eq(schema.payments.orderId, order.id), eq(schema.payments.userId, userId))).get(),
  ]);
  return {
    order_id: order.id,
    status: order.status,
    restaurant,
    items: items.map((i) => ({
      dish_id: i.dishId,
      name: i.nameSnapshot,
      quantity: i.quantity,
      unit_price: i.unitPrice,
      line_total: i.lineTotal,
      veg_type: i.vegType,
      allergens: parseJsonArray(i.allergensJson),
    })),
    subtotal: order.subtotal,
    delivery_fee: order.deliveryFee,
    platform_fee: order.platformFee,
    tax: order.taxAmount,
    total: order.total,
    eta_minutes: order.etaMinutes,
    estimated_delivery_at: order.etaMinutes != null ? new Date(order.createdAt + order.etaMinutes * 60_000).toISOString() : null,
    delivery_city: order.deliveryCity,
    delivery_address: order.deliveryAddress,
    delivery_details: order.recipientName || order.deliveryInstructions || order.addressLabel
      ? { label: order.addressLabel, recipient_name: order.recipientName, phone: order.recipientPhone, instructions: order.deliveryInstructions }
      : null,
    /** Demo payment record; null for orders placed before payments were recorded. */
    payment: pay ? paymentJson(pay) : null,
    diet_applied: order.dietApplied,
    allergens_applied: parseJsonArray(order.allergensAppliedJson) ?? [],
    cancellable: CANCELLABLE.includes(order.status),
    placed_at: new Date(order.createdAt).toISOString(),
    events: events.map((e) => ({ status: e.status, at: new Date(e.createdAt).toISOString(), actor: e.actor, note: e.note })),
  };
}

export async function listOrders(userId: string, page = 1, pageSize = 20) {
  const size = Math.min(Math.max(pageSize, 1), 50);
  const rows = await db
    .select({
      id: schema.orders.id,
      status: schema.orders.status,
      total: schema.orders.total,
      createdAt: schema.orders.createdAt,
      restaurantId: schema.orders.restaurantId,
      restaurantName: schema.restaurants.name,
      paymentMethod: schema.payments.method,
      paymentStatus: schema.payments.status,
    })
    .from(schema.orders)
    .innerJoin(schema.restaurants, eq(schema.restaurants.id, schema.orders.restaurantId))
    .leftJoin(schema.payments, and(eq(schema.payments.orderId, schema.orders.id), eq(schema.payments.userId, userId)))
    .where(eq(schema.orders.userId, userId))
    .orderBy(desc(schema.orders.createdAt), desc(schema.orders.id))
    .limit(size + 1)
    .offset((Math.max(page, 1) - 1) * size)
    .all();
  const pageRows = rows.slice(0, size);
  // Dish names for the list, in one query for the whole page.
  const itemRows = pageRows.length
    ? await db.select({ orderId: schema.orderItems.orderId, name: schema.orderItems.nameSnapshot, quantity: schema.orderItems.quantity })
      .from(schema.orderItems).where(inArray(schema.orderItems.orderId, pageRows.map((r) => r.id))).all()
    : [];
  const itemsByOrder = new Map<string, Array<{ name: string; quantity: number }>>();
  for (const i of itemRows) itemsByOrder.set(i.orderId, [...(itemsByOrder.get(i.orderId) ?? []), { name: i.name, quantity: i.quantity }]);
  return {
    page,
    page_size: size,
    has_more: rows.length > size,
    orders: pageRows.map((r) => ({
      order_id: r.id,
      status: r.status,
      total: r.total,
      placed_at: new Date(r.createdAt).toISOString(),
      restaurant: { id: r.restaurantId, name: r.restaurantName },
      items: itemsByOrder.get(r.id) ?? [],
      payment: r.paymentMethod && r.paymentStatus ? { method: r.paymentMethod, status: r.paymentStatus } : null,
    })),
  };
}

/**
 * Moves an order to a new status if, and only if, it is still in `from`.
 * The conditional UPDATE plus the unique (order_id, status) index make every transition
 * exactly-once even with several simulator instances or a racing cancellation.
 */
async function transition(orderId: string, from: OrderStatus, to: OrderStatus, actor: 'user' | 'simulator', note: string, userId?: string): Promise<boolean> {
  if (!canTransition(from, to)) throw new AppError('ILLEGAL_TRANSITION', `Cannot move an order from ${from} to ${to}.`);
  const now = Date.now();
  return db.transaction(async (tx) => {
    const conds = [eq(schema.orders.id, orderId), eq(schema.orders.status, from)];
    if (userId) conds.push(eq(schema.orders.userId, userId));
    const res = await tx.update(schema.orders).set({ status: to, updatedAt: now }).where(and(...conds));
    if (res.rowsAffected !== 1) return false;
    if (to === 'CANCELLED') {
      // A cancelled order owes nothing: a simulated payment is marked refunded (simulation), a COD one cancelled.
      await tx.update(schema.payments).set({
        status: sql`CASE WHEN ${schema.payments.status} = 'SIMULATED_SUCCESS' THEN 'REFUNDED_SIMULATION' WHEN ${schema.payments.status} = 'PAYMENT_DUE' THEN 'CANCELLED' ELSE ${schema.payments.status} END`,
        updatedAt: now,
      }).where(eq(schema.payments.orderId, orderId));
    }
    await tx.insert(schema.orderEvents).values({ id: newId('evt'), orderId, status: to, actor, note, createdAt: now });
    return true;
  });
}

export async function cancelOrder(userId: string, orderId: string, reason?: string) {
  const order = await db.select().from(schema.orders).where(and(eq(schema.orders.id, orderId), eq(schema.orders.userId, userId))).get();
  if (!order) throw new AppError('NOT_FOUND', `Order ${orderId} not found.`);
  if (!CANCELLABLE.includes(order.status)) {
    throw new AppError('NOT_CANCELLABLE', `Order is ${order.status} and can no longer be cancelled (only PLACED or ACCEPTED orders can).`, { status: order.status });
  }
  const ok = await transition(order.id, order.status, 'CANCELLED', 'user', reason ? `Cancelled by user: ${reason.slice(0, 200)}` : 'Cancelled by user.', userId);
  if (!ok) {
    const fresh = await getOrderForUser(userId, orderId);
    throw new AppError('NOT_CANCELLABLE', `Order moved to ${fresh.status} and can no longer be cancelled.`, { status: fresh.status });
  }
  return getOrderForUser(userId, orderId);
}

/**
 * One simulator pass: advance every order whose current status is older than the step time.
 *
 * OUT_FOR_DELIVERY → DELIVERED waits for pickup + the order's own ride leg + the doorstep hand-over,
 * where the leg comes from tracking.service rideLegsFor: the same persisted facts and formula that
 * computeTracking uses (domain/rideTiming.ts), so DELIVERED is never written before the rider, as
 * every client sees it, has arrived and handed the order over.
 *
 * Tests may pass a fixed `legMs` (and then handover/pickup default to 0, as before). With no legMs and
 * the default step, the leg is per order (or DELIVERY_LEG_SECONDS when that demo override is set).
 */
export async function advanceDueOrders(
  stepMs = env.SIMULATOR_STEP_SECONDS * 1000,
  onlyOrderIds?: string[],
  legMs: number | undefined = stepMs === env.SIMULATOR_STEP_SECONDS * 1000 ? undefined : stepMs,
  // ...and then for the doorstep hand-over (domain/handover.ts): DELIVERED only once it is complete.
  handoverMs = legMs === undefined || legMs === (env.DELIVERY_LEG_SECONDS ?? -1) * 1000 ? env.HANDOVER_SECONDS * 1000 : 0,
  // ...and the restaurant pickup before the ride (domain/pickup.ts).
  pickupMs = legMs === undefined || legMs === (env.DELIVERY_LEG_SECONDS ?? -1) * 1000 ? env.PICKUP_SECONDS * 1000 : 0,
): Promise<number> {
  const nowMs = Date.now();
  const tracking = await import('./tracking.service.js'); // lazy: tracking.service imports this module
  const policy = tracking.envLegPolicy();
  // Shortest possible out-for-delivery window: a cheap SQL pre-filter; the exact per-order check follows.
  const outMinMs = pickupMs + (legMs ?? minLegMs(policy)) + handoverMs;
  const only = onlyOrderIds ? inArray(schema.orders.id, onlyOrderIds) : undefined;
  const [steps, out] = await Promise.all([
    db.select({ id: schema.orders.id, status: schema.orders.status }).from(schema.orders)
      .where(and(notInArray(schema.orders.status, [...TERMINAL, 'OUT_FOR_DELIVERY']), sql`${schema.orders.updatedAt} <= ${nowMs - stepMs}`, only))
      .orderBy(asc(schema.orders.updatedAt)).limit(100).all(),
    db.select({ id: schema.orders.id, status: schema.orders.status, restaurantId: schema.orders.restaurantId, updatedAt: schema.orders.updatedAt }).from(schema.orders)
      .where(and(eq(schema.orders.status, 'OUT_FOR_DELIVERY'), sql`${schema.orders.updatedAt} <= ${nowMs - outMinMs}`, only))
      .orderBy(asc(schema.orders.updatedAt)).limit(200).all(),
  ]);
  // orders.updatedAt of an OUT_FOR_DELIVERY order is its dispatch time (transition() writes both together).
  const legs = legMs === undefined ? await tracking.rideLegDetailsFor(out.map((o) => ({ id: o.id, restaurantId: o.restaurantId, dispatchedAtMs: o.updatedAt })), pickupMs) : null;
  // DELIVERED only through the delivery guard (domain/deliveryGuard.ts): the rider has covered the whole
  // route and the hand-over is complete. Elapsed time alone, an expired ETA or a missing leg never passes.
  const due = [
    ...steps,
    ...out.filter((o) => checkDelivery({
      orderId: o.id, status: o.status, dispatchedAtMs: o.updatedAt, pickupMs, handoverMs,
      legMs: legs ? (legs.get(o.id)?.ms ?? null) : legMs!, routeKm: legs ? (legs.get(o.id)?.km ?? null) : null,
    }, nowMs).ok),
  ];
  let advanced = 0;
  for (const o of due) {
    const next = NEXT_STATUS[o.status];
    if (!next) continue;
    try {
      if (await transition(o.id, o.status, next, 'simulator', `Simulated: ${next.toLowerCase().replace(/_/g, ' ')}.`)) {
        advanced++;
        // Route the order now, so its duration uses the real road distance (both modes: the demo
        // override is still held to a physically possible average speed over that distance).
        if (next === 'OUT_FOR_DELIVERY' && legMs === undefined) await tracking.prepareTracking(o.id);
      }
    } catch (e) {
      logger.warn('simulator.transition_failed', { orderId: o.id, error: String(e) });
    }
  }
  return advanced;
}

/**
 * The delivery guard for one order right now, from persisted facts only (status, the OUT_FOR_DELIVERY
 * event, the order's ride leg). Used by the admin status endpoint and pay-at-door, so nothing can
 * complete a delivery (or take payment at the door) on a different rule than the simulator.
 */
export async function deliveryCheckFor(orderId: string, nowMs = Date.now()): Promise<DeliveryCheck> {
  const order = await db.select({ status: schema.orders.status, restaurantId: schema.orders.restaurantId }).from(schema.orders).where(eq(schema.orders.id, orderId)).get();
  if (!order) throw new AppError('NOT_FOUND', 'Order not found.');
  const out = await db.select({ at: schema.orderEvents.createdAt }).from(schema.orderEvents)
    .where(and(eq(schema.orderEvents.orderId, orderId), eq(schema.orderEvents.status, 'OUT_FOR_DELIVERY'))).orderBy(desc(schema.orderEvents.createdAt)).get();
  const pickupMs = env.PICKUP_SECONDS * 1000;
  const tracking = await import('./tracking.service.js'); // lazy: tracking.service imports this module
  const leg = out ? (await tracking.rideLegDetailsFor([{ id: orderId, restaurantId: order.restaurantId, dispatchedAtMs: out.at }], pickupMs)).get(orderId) : undefined;
  return checkDelivery({
    orderId, status: order.status, dispatchedAtMs: out?.at ?? null, pickupMs, handoverMs: env.HANDOVER_SECONDS * 1000,
    legMs: leg?.ms ?? null, routeKm: leg?.km ?? null,
  }, nowMs);
}

export async function listEventsSince(userId: string, orderId: string, sinceMs: number) {
  const owned = await db.select({ id: schema.orders.id }).from(schema.orders).where(and(eq(schema.orders.id, orderId), eq(schema.orders.userId, userId))).get();
  if (!owned) throw new AppError('NOT_FOUND', `Order ${orderId} not found.`);
  return db.select().from(schema.orderEvents)
    .where(and(eq(schema.orderEvents.orderId, orderId), gt(schema.orderEvents.createdAt, sinceMs)))
    .orderBy(asc(schema.orderEvents.createdAt)).all();
}

/**
 * Deletes one of the user's finished orders (DELIVERED or CANCELLED) from their history, with its
 * items, status events and tracking row. Active orders cannot be deleted: cancel them first.
 * Other users' orders and unknown ids are NOT_FOUND alike.
 */
export async function deleteOrder(userId: string, orderId: string): Promise<{ deleted: true; order_id: string }> {
  const order = await db.select({ id: schema.orders.id, status: schema.orders.status }).from(schema.orders)
    .where(and(eq(schema.orders.id, orderId), eq(schema.orders.userId, userId))).get();
  if (!order) throw new AppError('NOT_FOUND', `Order ${orderId} not found.`);
  if (!TERMINAL.includes(order.status)) {
    throw new AppError('ORDER_ACTIVE', 'This order is still in progress. Cancel it or wait until it is delivered before deleting it.', { status: order.status });
  }
  // The tracking table may not exist yet if migration 0005 has not been applied.
  await db.delete(schema.deliveryTracking).where(eq(schema.deliveryTracking.orderId, order.id)).catch(() => undefined);
  await db.transaction(async (tx) => {
    await tx.delete(schema.payments).where(and(eq(schema.payments.orderId, order.id), eq(schema.payments.userId, userId)));
    await tx.delete(schema.orderEvents).where(eq(schema.orderEvents.orderId, order.id));
    await tx.delete(schema.orderItems).where(eq(schema.orderItems.orderId, order.id));
    await tx.delete(schema.orders).where(and(eq(schema.orders.id, order.id), eq(schema.orders.userId, userId)));
  });
  return { deleted: true, order_id: order.id };
}
