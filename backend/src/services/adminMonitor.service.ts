/**
 * Read models for three admin pages: live deliveries, the guardrail monitor and the review of
 * restaurant descriptions that contain instruction-like text. Nothing here changes customer data.
 */
import { createHash } from 'node:crypto';
import { and, desc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import { db, schema } from '../db/client.js';
import { injectionReport } from '../domain/guardrails.js';
import { simplifyRoute, type LngLat } from '../domain/route.js';
import { AppError } from '../lib/errors.js';
import { newId } from '../lib/ids.js';
import { logger } from '../lib/logger.js';
import { advanceDueOrders, lazySimulator } from './order.service.js';
import { computeTracking, loadTrackingInputs } from './tracking.service.js';

const ACTIVE = ['ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY'] as const;

/* ------------------------------------------------------------------------------------------ */
/* Live deliveries                                                                              */
/* ------------------------------------------------------------------------------------------ */

export async function liveDeliveries() {
  const rows = await db
    .select({ id: schema.orders.id, userId: schema.orders.userId, status: schema.orders.status, total: schema.orders.total, createdAt: schema.orders.createdAt, city: schema.orders.deliveryCity })
    .from(schema.orders)
    .where(inArray(schema.orders.status, [...ACTIVE, 'PLACED']))
    .orderBy(desc(schema.orders.createdAt))
    .limit(60)
    .all();
  // Vercel has no background simulator: bring these orders up to date first, like a customer read would.
  if (lazySimulator && rows.length) await advanceDueOrders(undefined, rows.map((r) => r.id));

  const users = rows.length
    ? await db.select({ id: schema.users.id, email: schema.users.email, name: schema.userProfiles.displayName }).from(schema.users)
      .leftJoin(schema.userProfiles, eq(schema.userProfiles.userId, schema.users.id))
      .where(inArray(schema.users.id, [...new Set(rows.map((r) => r.userId))])).all()
    : [];
  const userById = new Map(users.map((u) => [u.id, u]));

  const now = Date.now();
  const out = [];
  for (const r of rows) {
    try {
      const view = computeTracking(await loadTrackingInputs(r.userId, r.id, now), now);
      if (view.status === 'DELIVERED' || view.status === 'CANCELLED') continue;
      const u = userById.get(r.userId);
      out.push({
        order_id: r.id,
        status: view.status,
        state: view.state,
        total: r.total,
        placed_at: new Date(r.createdAt).toISOString(),
        city: r.city,
        customer: { name: u?.name ?? null, email: u?.email ?? null },
        restaurant: view.restaurant,
        destination: view.destination,
        approximate_destination: view.needs_location && view.destination !== null,
        route: view.route ? { distance_km: view.route.distance_km, coordinates: simplifyRoute(view.route.coordinates as LngLat[], 150) } : null,
        rider: view.rider,
        remaining_distance_km: view.remaining_distance_km,
        eta_minutes: view.eta_minutes,
        dispatched_at: view.dispatched_at,
        leg_seconds: view.leg_seconds,
        notice: view.notice,
        computed_at: view.computed_at,
      });
    } catch (e) {
      logger.warn('admin.live_delivery_skipped', { orderId: r.id, error: String(e).slice(0, 200) });
    }
  }
  const order = { OUT_FOR_DELIVERY: 0, PREPARING: 1, ACCEPTED: 2, PLACED: 3 } as Record<string, number>;
  out.sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9));
  return {
    generated_at: new Date(now).toISOString(),
    mode: 'simulated' as const,
    counts: {
      on_the_road: out.filter((o) => o.status === 'OUT_FOR_DELIVERY').length,
      preparing: out.filter((o) => o.status === 'PREPARING' || o.status === 'ACCEPTED').length,
      placed: out.filter((o) => o.status === 'PLACED').length,
    },
    deliveries: out,
  };
}

/* ------------------------------------------------------------------------------------------ */
/* Guardrail monitor                                                                            */
/* ------------------------------------------------------------------------------------------ */

export async function guardrailMonitor(opts: { days: number; code?: string; channel?: string }) {
  const since = Date.now() - opts.days * 86_400_000;

  // Order confirmations exist since day one, so these figures work before migration 0006 too.
  const c = schema.orderConfirmations;
  const [previews, placed, expiredUnused, highValue, highValueRefused] = await Promise.all([
    db.select({ n: sql<number>`count(*)` }).from(c).where(gte(c.createdAt, since)).get(),
    db.select({ n: sql<number>`count(*)` }).from(c).where(and(gte(c.createdAt, since), sql`${c.consumedAt} IS NOT NULL`)).get(),
    db.select({ n: sql<number>`count(*)` }).from(c).where(and(gte(c.createdAt, since), isNull(c.consumedAt), lt(c.expiresAt, Date.now()))).get(),
    db.select({ n: sql<number>`count(*)` }).from(c).where(and(gte(c.createdAt, since), eq(c.highValue, true))).get(),
    // A refused high-value check-in is stored as a negative acknowledgement time.
    db.select({ n: sql<number>`count(*)` }).from(c).where(and(gte(c.createdAt, since), lt(c.highValueAckAt, 0))).get(),
  ]);
  const confirmations = {
    previews_issued: previews?.n ?? 0,
    orders_placed: placed?.n ?? 0,
    expired_unused: expiredUnused?.n ?? 0,
    high_value_previews: highValue?.n ?? 0,
    high_value_refused_by_customer: highValueRefused?.n ?? 0,
  };

  const g = schema.guardrailEvents;
  try {
    const where = and(gte(g.createdAt, since), opts.code ? eq(g.code, opts.code) : undefined, opts.channel ? eq(g.channel, opts.channel as 'genie' | 'mcp' | 'web') : undefined);
    const [byCode, byChannel, byDay, recent] = await Promise.all([
      db.select({ code: g.code, n: sql<number>`count(*)` }).from(g).where(gte(g.createdAt, since)).groupBy(g.code).all(),
      db.select({ channel: g.channel, n: sql<number>`count(*)` }).from(g).where(gte(g.createdAt, since)).groupBy(g.channel).all(),
      db.select({ day: sql<string>`strftime('%Y-%m-%d', ${g.createdAt} / 1000, 'unixepoch', '+330 minutes')`, n: sql<number>`count(*)` })
        .from(g).where(where).groupBy(sql`1`).orderBy(sql`1`).all(),
      db.select({ id: g.id, code: g.code, channel: g.channel, tool: g.tool, message: g.message, details: g.detailsJson, at: g.createdAt, email: schema.users.email })
        .from(g).leftJoin(schema.users, eq(schema.users.id, g.userId)).where(where).orderBy(desc(g.createdAt)).limit(100).all(),
    ]);
    return {
      available: true as const,
      days: opts.days,
      total: byCode.reduce((s, x) => s + x.n, 0),
      by_code: byCode.sort((a, b) => b.n - a.n).map((x) => ({ code: x.code, count: x.n })),
      by_channel: byChannel.map((x) => ({ channel: x.channel, count: x.n })),
      by_day: byDay.map((x) => ({ day: x.day, count: x.n })),
      recent: recent.map((x) => ({
        id: x.id, code: x.code, channel: x.channel, tool: x.tool, message: x.message, at: new Date(x.at).toISOString(), customer_email: x.email,
        details: x.details ? safeJson(x.details) : null,
      })),
      confirmations,
    };
  } catch (e) {
    logger.warn('admin.guardrail_monitor_unavailable', { error: String(e).slice(0, 200) });
    return { available: false as const, days: opts.days, reason: 'Refusal log not set up yet: run npm run db:migrate (0006_guardrail_events).', confirmations };
  }
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

/* ------------------------------------------------------------------------------------------ */
/* Flagged restaurant descriptions                                                              */
/* ------------------------------------------------------------------------------------------ */

const REVIEW_ACTION = 'restaurant.description_reviewed';
const hashText = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

export async function flaggedDescriptions() {
  const rows = await db.select({ id: schema.restaurants.id, name: schema.restaurants.name, city: schema.restaurants.city, cuisine: schema.restaurants.cuisine, description: schema.restaurants.description, isActive: schema.restaurants.isActive })
    .from(schema.restaurants).all();
  const flagged = rows.map((r) => ({ r, report: injectionReport(r.description) })).filter((x) => x.report.flagged);

  const reviews = flagged.length
    ? await db.select({ targetId: schema.adminAuditLogs.targetId, reason: schema.adminAuditLogs.reason, meta: schema.adminAuditLogs.metadataJson, at: schema.adminAuditLogs.createdAt, email: schema.users.email })
      .from(schema.adminAuditLogs).leftJoin(schema.users, eq(schema.users.id, schema.adminAuditLogs.adminId))
      .where(and(eq(schema.adminAuditLogs.action, REVIEW_ACTION), inArray(schema.adminAuditLogs.targetId, flagged.map((x) => x.r.id))))
      .orderBy(desc(schema.adminAuditLogs.createdAt)).all()
    : [];
  const latest = new Map<string, (typeof reviews)[number]>();
  for (const v of reviews) if (v.targetId && !latest.has(v.targetId)) latest.set(v.targetId, v);

  const items = flagged.map(({ r, report }) => {
    const v = latest.get(r.id);
    const reviewedHash = v ? (safeJson(v.meta) as { description_hash?: string } | null)?.description_hash : undefined;
    const changed = Boolean(v && reviewedHash && reviewedHash !== hashText(r.description));
    return {
      restaurant_id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      active: r.isActive,
      original: r.description,
      removed: report.removed,
      shown_to_model: report.shown_to_model,
      review: v ? { by: v.email, at: new Date(v.at).toISOString(), note: v.reason, changed_since: changed } : null,
    };
  });
  items.sort((a, b) => Number(Boolean(a.review && !a.review.changed_since)) - Number(Boolean(b.review && !b.review.changed_since)) || a.name.localeCompare(b.name));
  return {
    scanned: rows.length,
    flagged: items.length,
    reviewed: items.filter((i) => i.review && !i.review.changed_since).length,
    items,
  };
}

export async function reviewDescription(adminId: string, restaurantId: string, note: string | undefined) {
  const r = await db.select({ id: schema.restaurants.id, description: schema.restaurants.description }).from(schema.restaurants).where(eq(schema.restaurants.id, restaurantId)).get();
  if (!r) throw new AppError('NOT_FOUND', 'Restaurant not found.');
  if (!injectionReport(r.description).flagged) throw new AppError('VALIDATION_ERROR', 'This description has nothing flagged to review.');
  await db.insert(schema.adminAuditLogs).values({
    id: newId('aud'),
    adminId,
    action: REVIEW_ACTION,
    targetType: 'restaurant',
    targetId: r.id,
    reason: note?.trim().slice(0, 300) || null,
    metadataJson: JSON.stringify({ description_hash: hashText(r.description) }),
    createdAt: Date.now(),
  });
  return { restaurant_id: r.id, reviewed: true };
}
