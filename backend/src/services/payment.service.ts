/**
 * Simulated payments. Twiggy never connects to a payment system and never sees card numbers,
 * UPI PINs or bank details: a payment row only records which demo method the customer chose and
 * what the order total was. UPI and Card demos are SIMULATED_SUCCESS, Cash on Delivery demos are
 * PAYMENT_DUE, and no simulated amount is ever counted as collected revenue.
 */
import { and, desc, eq, gte, like, or, sql } from 'drizzle-orm';
import { db, schema } from '../db/client.js';
import type { PaymentMethod, PaymentStatus } from '../db/schema.js';
import { env } from '../config/env.js';
import { AppError, isAppError } from '../lib/errors.js';
import { getOrderForUser, placeOrder } from './order.service.js';

export type PaymentChannel = 'web' | 'mcp' | 'genie';

export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  upi_demo: 'UPI (demo)',
  card_demo: 'Card (demo)',
  cod_demo: 'Cash on Delivery (demo)',
};

export const PAYMENT_STATUS_MESSAGE: Record<PaymentStatus, string> = {
  SIMULATED_SUCCESS: 'Payment simulated successfully. No real money was charged.',
  PAYMENT_DUE: 'Cash on Delivery selected. Payment is due on delivery; no payment was collected by the app.',
  REFUNDED_SIMULATION: 'Order cancelled. The simulated payment was marked refunded; no real money moved.',
  CANCELLED: 'Order cancelled. Nothing is due.',
};

type PaymentRow = typeof schema.payments.$inferSelect;

export const paymentJson = (p: PaymentRow) => ({
  payment_id: p.id,
  method: p.method,
  method_label: PAYMENT_METHOD_LABEL[p.method],
  status: p.status,
  status_message: PAYMENT_STATUS_MESSAGE[p.status],
  amount_paise: p.amountPaise,
  amount: p.amountPaise / 100,
  currency: p.currency,
  simulated: p.isSimulated,
  channel: p.channel,
  created_at: new Date(p.createdAt).toISOString(),
  updated_at: new Date(p.updatedAt).toISOString(),
});

export interface CheckoutInput {
  confirmationId: string;
  method: PaymentMethod;
  expectedTotal: number;
  idempotencyKey: string;
  highValueConfirmed?: boolean;
  simulateFailure?: boolean;
}

async function byIdempotencyKey(userId: string, key: string) {
  return db.select().from(schema.payments)
    .where(and(eq(schema.payments.userId, userId), eq(schema.payments.idempotencyKey, key))).get();
}

/**
 * Web checkout: places the order through the same placeOrder used by MCP (confirmation, expiry,
 * replay, cart snapshot, live revalidation, one transaction) and records the chosen demo payment.
 * Retrying with the same idempotency key returns the first result instead of a second order.
 */
export async function checkout(userId: string, input: CheckoutInput) {
  const earlier = await byIdempotencyKey(userId, input.idempotencyKey);
  if (earlier) return { replayed: true, order: await getOrderForUser(userId, earlier.orderId) };
  try {
    const order = await placeOrder(userId, {
      confirmationId: input.confirmationId,
      highValueConfirmed: input.highValueConfirmed,
      payment: {
        method: input.method,
        channel: 'web',
        idempotencyKey: input.idempotencyKey,
        expectedTotal: input.expectedTotal,
        simulateFailure: input.simulateFailure,
      },
    });
    return { replayed: false, order };
  } catch (e) {
    // A concurrent request with the same key may have won the race: answer with its order.
    if (isAppError(e) && e.code === 'CONFIRMATION_USED') {
      const winner = await byIdempotencyKey(userId, input.idempotencyKey);
      if (winner) return { replayed: true, order: await getOrderForUser(userId, winner.orderId) };
    }
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

export interface AdminPaymentQuery {
  page: number;
  pageSize: number;
  method?: PaymentMethod;
  status?: PaymentStatus;
  search?: string;
  days?: number;
}

export async function adminPayments(q: AdminPaymentQuery) {
  const p = schema.payments;
  const filters = [
    q.method ? eq(p.method, q.method) : undefined,
    q.status ? eq(p.status, q.status) : undefined,
    q.days ? gte(p.createdAt, Date.now() - q.days * 86_400_000) : undefined,
    q.search ? or(like(p.orderId, `%${q.search}%`), like(schema.users.email, `%${q.search}%`)) : undefined,
  ].filter(Boolean);
  const where = filters.length ? and(...filters) : undefined;
  const [rows, count, byMethod, byStatus] = await Promise.all([
    db.select({ pay: p, email: schema.users.email, name: schema.userProfiles.displayName, orderStatus: schema.orders.status, restaurant: schema.restaurants.name })
      .from(p)
      .innerJoin(schema.users, eq(schema.users.id, p.userId))
      .leftJoin(schema.userProfiles, eq(schema.userProfiles.userId, p.userId))
      .innerJoin(schema.orders, eq(schema.orders.id, p.orderId))
      .innerJoin(schema.restaurants, eq(schema.restaurants.id, schema.orders.restaurantId))
      .where(where).orderBy(desc(p.createdAt)).limit(q.pageSize).offset((q.page - 1) * q.pageSize).all(),
    db.select({ n: sql<number>`count(*)` }).from(p).innerJoin(schema.users, eq(schema.users.id, p.userId)).where(where).get(),
    db.select({ method: p.method, n: sql<number>`count(*)`, paise: sql<number>`coalesce(sum(${p.amountPaise}),0)` }).from(p).groupBy(p.method).all(),
    db.select({ status: p.status, n: sql<number>`count(*)`, paise: sql<number>`coalesce(sum(${p.amountPaise}),0)` }).from(p).groupBy(p.status).all(),
  ]);
  const total = Number(count?.n ?? 0);
  const sumStatus = (s: PaymentStatus) => Number(byStatus.find((x) => x.status === s)?.paise ?? 0);
  return {
    payments: rows.map((r) => ({
      ...paymentJson(r.pay),
      order_id: r.pay.orderId,
      order_status: r.orderStatus,
      restaurant: r.restaurant,
      customer_email: r.email,
      customer_name: r.name,
    })),
    page: q.page,
    page_size: q.pageSize,
    total,
    total_pages: Math.max(1, Math.ceil(total / q.pageSize)),
    summary: {
      // Every payment is a simulation, so collected revenue is always zero.
      collected_revenue_paise: 0,
      simulated_success_paise: sumStatus('SIMULATED_SUCCESS'),
      cod_due_paise: sumStatus('PAYMENT_DUE'),
      refunded_simulation_paise: sumStatus('REFUNDED_SIMULATION'),
      by_method: byMethod.map((x) => ({ method: x.method, label: PAYMENT_METHOD_LABEL[x.method], count: Number(x.n), amount_paise: Number(x.paise) })),
      by_status: byStatus.map((x) => ({ status: x.status, count: Number(x.n), amount_paise: Number(x.paise) })),
      note: 'All payments are demo simulations. No money was charged or collected; amounts are order values, not revenue.',
    },
  };
}

/** Payment record for one order, admin view. */
export async function paymentForOrder(orderId: string) {
  const row = await db.select().from(schema.payments).where(eq(schema.payments.orderId, orderId)).get();
  if (!row) throw new AppError('NOT_FOUND', 'No payment record for this order.');
  return paymentJson(row);
}

/**
 * Cash on Delivery, settled at the door (demo). When the rider arrives the customer sees a demo
 * QR that pays itself; this marks the COD payment as simulated success. Allowed on the
 * customer's own order once the rider is at the door (or delivered), while payment is due. Repeating it is harmless: an
 * already-settled payment is returned as is. No real money moves.
 */
export async function payOnDelivery(userId: string, orderId: string) {
  const order = await db.select({ status: schema.orders.status, restaurantId: schema.orders.restaurantId }).from(schema.orders)
    .where(and(eq(schema.orders.id, orderId), eq(schema.orders.userId, userId))).get();
  if (!order) throw new AppError('NOT_FOUND', 'Order not found.');
  const row = await db.select().from(schema.payments).where(eq(schema.payments.orderId, orderId)).get();
  if (!row) throw new AppError('NOT_FOUND', 'No payment record for this order.');
  if (row.method !== 'cod_demo') throw new AppError('CONFLICT', 'Only Cash on Delivery orders are paid at the door.');
  if (row.status === 'SIMULATED_SUCCESS') return { payment: paymentJson(row), replayed: true };
  if (order.status !== 'DELIVERED') {
    // Also open while the rider is at the door (the hand-over before DELIVERED; domain/handover.ts).
    const out = order.status === 'OUT_FOR_DELIVERY'
      ? await db.select({ at: schema.orderEvents.createdAt }).from(schema.orderEvents)
        .where(and(eq(schema.orderEvents.orderId, orderId), eq(schema.orderEvents.status, 'OUT_FOR_DELIVERY'))).orderBy(desc(schema.orderEvents.createdAt)).get()
      : undefined;
    // Same per-order ride leg as tracking and the simulator (domain/rideTiming.ts).
    let arrived = false;
    if (out !== undefined) {
      const { rideLegsFor } = await import('./tracking.service.js'); // lazy: avoids an import cycle via order.service
      const leg = (await rideLegsFor([{ id: orderId, restaurantId: order.restaurantId, dispatchedAtMs: out.at }])).get(orderId)!;
      arrived = Date.now() >= out.at + env.PICKUP_SECONDS * 1000 + leg;
    }
    if (!arrived) throw new AppError('CONFLICT', 'Payment at the door opens once the rider reaches your door.');
  }
  if (row.status !== 'PAYMENT_DUE') throw new AppError('CONFLICT', 'Nothing is due on this order.');
  const now = Date.now();
  await db.update(schema.payments).set({ status: 'SIMULATED_SUCCESS', updatedAt: now })
    .where(and(eq(schema.payments.id, row.id), eq(schema.payments.status, 'PAYMENT_DUE')));
  const fresh = await db.select().from(schema.payments).where(eq(schema.payments.id, row.id)).get();
  return { payment: paymentJson(fresh!), replayed: false };
}
