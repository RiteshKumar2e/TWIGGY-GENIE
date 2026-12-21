import { Router } from 'express';
import { z } from 'zod';
import { and, desc, eq, gte, like, or, sql } from 'drizzle-orm';
import { db, libsql, schema } from '../db/client.js';
import { requireAdmin, currentUser } from '../middleware/auth.js';
import { parse } from '../middleware/validate.js';
import { login, logout, getProfile } from '../services/user.service.js';
import { newId, parseJsonArray } from '../lib/ids.js';
import { AppError } from '../lib/errors.js';

const LoginBody = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(128),
});

const StatusBody = z.object({
  status: z.enum(['active', 'suspended']),
  reason: z.string().trim().min(3).max(300).optional(),
});

const RestaurantBody = z.object({
  name: z.string().trim().min(2).max(120),
  city: z.string().trim().min(2).max(60),
  cuisine: z.string().trim().min(2).max(60),
  description: z.string().trim().max(1000).default(''),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  rating: z.number().min(0).max(5).nullable().optional(),
  open_hours: z.string().trim().max(200).nullable().optional(),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4).nullable().optional(),
});

const DishBody = z.object({
  restaurant_id: z.string().trim().min(1),
  name: z.string().trim().min(2).max(120),
  veg_type: z.enum(['veg', 'egg', 'nonveg']),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5).nullable().optional(),
  allergens: z.array(z.string().trim().min(2).max(40)).max(15).nullable().optional(),
  price: z.number().int().positive().max(100000),
  prep_minutes: z.number().int().positive().max(300).nullable().optional(),
  rating: z.number().min(0).max(5).nullable().optional(),
});

async function audit(adminId: string, action: string, targetType: string, targetId: string | null, reason?: string, metadata: unknown = {}) {
  await db.insert(schema.adminAuditLogs).values({
    id: newId('aud'),
    adminId,
    action,
    targetType,
    targetId,
    reason,
    metadataJson: JSON.stringify(metadata),
  });
}

export function adminRouter(): Router {
  const r = Router();

  r.post('/auth/login', async (req, res) => {
    const b = parse(LoginBody, req.body);
    const out = await login(b.email, b.password);
    const row = await db.select({ role: schema.users.role, accountStatus: schema.users.accountStatus })
      .from(schema.users).where(eq(schema.users.id, out.userId)).get();
    if (!row || row.accountStatus !== 'active' || !['admin', 'superadmin'].includes(row.role)) {
      throw new AppError('FORBIDDEN', 'Administrator access required.');
    }
    res.json({ token: out.token, expires_at: out.expiresAt, admin: { id: out.userId, role: row.role } });
  });

  r.use(requireAdmin);

  r.post('/auth/logout', async (req, res) => {
    await logout(currentUser(req).id);
    res.status(204).end();
  });

  r.get('/auth/me', async (req, res) => {
    const row = await db.select({ id: schema.users.id, email: schema.users.email, role: schema.users.role })
      .from(schema.users).where(eq(schema.users.id, currentUser(req).id)).get();
    res.json({ admin: row });
  });

  r.get('/dashboard/overview', async (_req, res) => {
    const now = Date.now();
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayStart = today.getTime();
    const result = await libsql.execute({
      sql: `SELECT
        (SELECT count(*) FROM users WHERE kind='standard') AS customers,
        (SELECT count(*) FROM restaurants) AS restaurants,
        (SELECT count(*) FROM dishes) AS dishes,
        (SELECT count(*) FROM orders) AS orders,
        (SELECT count(*) FROM orders WHERE created_at >= ?) AS orders_today,
        (SELECT count(*) FROM orders WHERE status NOT IN ('DELIVERED','CANCELLED')) AS active_orders,
        (SELECT count(*) FROM orders WHERE status='DELIVERED') AS delivered_orders,
        (SELECT count(*) FROM orders WHERE status='CANCELLED') AS cancelled_orders,
        (SELECT coalesce(sum(total),0) FROM orders) AS gross_value,
        (SELECT coalesce(avg(total),0) FROM orders) AS average_value`,
      args: [todayStart],
    });
    const row = result.rows[0];
    res.json({
      total_customers: Number(row?.customers ?? 0),
      total_restaurants: Number(row?.restaurants ?? 0),
      total_dishes: Number(row?.dishes ?? 0),
      total_orders: Number(row?.orders ?? 0),
      orders_today: Number(row?.orders_today ?? 0),
      active_orders: Number(row?.active_orders ?? 0),
      delivered_orders: Number(row?.delivered_orders ?? 0),
      cancelled_orders: Number(row?.cancelled_orders ?? 0),
      gross_order_value: Number(row?.gross_value ?? 0),
      average_order_value: Number(row?.average_value ?? 0),
      generated_at: new Date(now).toISOString(),
    });
  });

  r.get('/dashboard/analytics', async (req, res) => {
    const days = Math.min(365, Math.max(1, Number(req.query.days ?? 30)));
    const start = Date.now() - days * 24 * 60 * 60 * 1000;
    const daily = await libsql.execute({
      sql: `SELECT date(created_at/1000,'unixepoch') AS day, count(*) AS orders, coalesce(sum(total),0) AS value
            FROM orders WHERE created_at >= ? GROUP BY day ORDER BY day`,
      args: [start],
    });
    const statuses = await libsql.execute(`SELECT status, count(*) AS count FROM orders GROUP BY status`);
    const restaurants = await libsql.execute(`SELECT r.name, count(o.id) AS count
      FROM restaurants r LEFT JOIN orders o ON o.restaurant_id=r.id GROUP BY r.id, r.name ORDER BY count DESC LIMIT 10`);
    res.json({
      orders_over_time: daily.rows.map((r) => ({ date: r.day, orders: Number(r.orders), value: Number(r.value) })),
      order_status_distribution: statuses.rows.map((r) => ({ status: r.status, count: Number(r.count) })),
      restaurant_order_distribution: restaurants.rows.map((r) => ({ name: r.name, count: Number(r.count) })),
    });
  });

  r.get('/users', async (req, res) => {
    const page = Number(req.query.page ?? 1);
    const pageSize = Math.min(50, Math.max(1, Number(req.query.page_size ?? 20)));
    const search = String(req.query.search ?? '').trim();
    const conditions = [eq(schema.users.kind, 'standard')];
    if (search) conditions.push(or(like(schema.users.email, `%${search}%`), like(schema.users.id, `%${search}%`))!);
    const rows = await db.select({
      id: schema.users.id, email: schema.users.email, role: schema.users.role, accountStatus: schema.users.accountStatus,
      createdAt: schema.users.createdAt, name: schema.userProfiles.displayName, diet: schema.userPreferences.diet,
    }).from(schema.users)
      .innerJoin(schema.userProfiles, eq(schema.userProfiles.userId, schema.users.id))
      .innerJoin(schema.userPreferences, eq(schema.userPreferences.userId, schema.users.id))
      .where(and(...conditions)).orderBy(desc(schema.users.createdAt)).limit(pageSize).offset((page - 1) * pageSize);
    res.json({ users: rows.map((r) => ({ id: r.id, email: r.email, name: r.name, role: r.role, status: r.accountStatus, diet: r.diet, created_at: new Date(r.createdAt).toISOString() })), page, page_size: pageSize });
  });

  r.patch('/users/:id/status', async (req, res) => {
    const b = parse(StatusBody, req.body);
    await db.update(schema.users).set({ accountStatus: b.status, tokenVersion: sql`${schema.users.tokenVersion} + 1` })
      .where(eq(schema.users.id, req.params.id));
    await audit(currentUser(req).id, b.status === 'active' ? 'user.reactivated' : 'user.suspended', 'user', req.params.id, b.reason);
    res.json({ id: req.params.id, status: b.status });
  });

  r.get('/restaurants', async (req, res) => {
    const search = String(req.query.search ?? '').trim();
    const query = db.select().from(schema.restaurants).orderBy(schema.restaurants.name);
    const rows = search ? await query.where(like(schema.restaurants.name, `%${search}%`)).limit(100) : await query.limit(100);
    res.json({ restaurants: rows.map((r) => ({ id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, is_open: r.isOpen, rating: r.rating, price_band: r.priceBand })) });
  });

  r.post('/restaurants', async (req, res) => {
    const b = parse(RestaurantBody, req.body);
    const id = newId('rest');
    await db.insert(schema.restaurants).values({ id, name: b.name, city: b.city, cuisine: b.cuisine, description: b.description, lat: b.lat, lng: b.lng, rating: b.rating, openHours: b.open_hours, isOpen: b.is_open, priceBand: b.price_band });
    await audit(currentUser(req).id, 'restaurant.created', 'restaurant', id);
    res.status(201).json({ id });
  });

  r.patch('/restaurants/:id', async (req, res) => {
    const b = parse(RestaurantBody.partial(), req.body);
    await db.update(schema.restaurants).set({
      ...(b.name !== undefined ? { name: b.name } : {}),
      ...(b.city !== undefined ? { city: b.city } : {}),
      ...(b.cuisine !== undefined ? { cuisine: b.cuisine } : {}),
      ...(b.description !== undefined ? { description: b.description } : {}),
      ...(b.lat !== undefined ? { lat: b.lat } : {}),
      ...(b.lng !== undefined ? { lng: b.lng } : {}),
      ...(b.rating !== undefined ? { rating: b.rating } : {}),
      ...(b.open_hours !== undefined ? { openHours: b.open_hours } : {}),
      ...(b.is_open !== undefined ? { isOpen: b.is_open } : {}),
      ...(b.price_band !== undefined ? { priceBand: b.price_band } : {}),
    }).where(eq(schema.restaurants.id, req.params.id));
    await audit(currentUser(req).id, 'restaurant.updated', 'restaurant', req.params.id);
    res.json({ id: req.params.id });
  });

  r.get('/dishes', async (req, res) => {
    const search = String(req.query.search ?? '').trim();
    let query = db.select().from(schema.dishes).orderBy(schema.dishes.name).limit(100);
    const rows = search ? await db.select().from(schema.dishes).where(like(schema.dishes.name, `%${search}%`)).orderBy(schema.dishes.name).limit(100) : await query;
    res.json({ dishes: rows.map((d) => ({ id: d.id, restaurant_id: d.restaurantId, name: d.name, veg_type: d.vegType, price: d.price, jain_friendly: d.jainFriendly, allergens: parseJsonArray(d.allergensJson ?? '[]') })) });
  });

  r.post('/dishes', async (req, res) => {
    const b = parse(DishBody, req.body);
    const restaurant = await db.select({ id: schema.restaurants.id }).from(schema.restaurants).where(eq(schema.restaurants.id, b.restaurant_id)).get();
    if (!restaurant) throw new AppError('NOT_FOUND', 'Restaurant not found.');
    const id = newId('dish');
    await db.insert(schema.dishes).values({ id, restaurantId: b.restaurant_id, name: b.name, vegType: b.veg_type, jainFriendly: b.jain_friendly, spiceLevel: b.spice_level, allergensJson: b.allergens == null ? null : JSON.stringify(b.allergens), price: b.price, prepMinutes: b.prep_minutes, rating: b.rating });
    await audit(currentUser(req).id, 'dish.created', 'dish', id);
    res.status(201).json({ id });
  });

  r.patch('/dishes/:id', async (req, res) => {
    const b = parse(DishBody.partial(), req.body);
    await db.update(schema.dishes).set({
      ...(b.restaurant_id !== undefined ? { restaurantId: b.restaurant_id } : {}),
      ...(b.name !== undefined ? { name: b.name } : {}),
      ...(b.veg_type !== undefined ? { vegType: b.veg_type } : {}),
      ...(b.jain_friendly !== undefined ? { jainFriendly: b.jain_friendly } : {}),
      ...(b.spice_level !== undefined ? { spiceLevel: b.spice_level } : {}),
      ...(b.allergens !== undefined ? { allergensJson: b.allergens == null ? null : JSON.stringify(b.allergens) } : {}),
      ...(b.price !== undefined ? { price: b.price } : {}),
      ...(b.prep_minutes !== undefined ? { prepMinutes: b.prep_minutes } : {}),
      ...(b.rating !== undefined ? { rating: b.rating } : {}),
    }).where(eq(schema.dishes.id, req.params.id));
    await audit(currentUser(req).id, 'dish.updated', 'dish', req.params.id);
    res.json({ id: req.params.id });
  });

  r.get('/orders', async (req, res) => {
    const page = Math.max(1, Number(req.query.page ?? 1));
    const pageSize = Math.min(50, Math.max(1, Number(req.query.page_size ?? 20)));
    const rows = await db.select({
      id: schema.orders.id, status: schema.orders.status, total: schema.orders.total, createdAt: schema.orders.createdAt,
      restaurantName: schema.restaurants.name, userEmail: schema.users.email,
    }).from(schema.orders)
      .innerJoin(schema.restaurants, eq(schema.restaurants.id, schema.orders.restaurantId))
      .innerJoin(schema.users, eq(schema.users.id, schema.orders.userId))
      .orderBy(desc(schema.orders.createdAt)).limit(pageSize).offset((page - 1) * pageSize);
    res.json({ orders: rows.map((o) => ({ id: o.id, status: o.status, total: o.total, created_at: new Date(o.createdAt).toISOString(), restaurant: o.restaurantName, customer_email: o.userEmail })) });
  });

  r.patch('/orders/:id/status', async (req, res) => {
    const b = parse(z.object({ status: z.enum(['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED']), reason: z.string().trim().min(3).max(300).optional() }), req.body);
    const order = await db.select({ status: schema.orders.status }).from(schema.orders).where(eq(schema.orders.id, req.params.id)).get();
    if (!order) throw new AppError('NOT_FOUND', 'Order not found.');
    const allowed: Record<string, string[]> = {
      PLACED: ['ACCEPTED', 'CANCELLED'],
      ACCEPTED: ['PREPARING', 'CANCELLED'],
      PREPARING: ['OUT_FOR_DELIVERY', 'CANCELLED'],
      OUT_FOR_DELIVERY: ['DELIVERED'],
      DELIVERED: [],
      CANCELLED: [],
    };
    if (!allowed[order.status]?.includes(b.status)) throw new AppError('INVALID_TRANSITION', `Cannot change order from ${order.status} to ${b.status}.`);
    if (b.status === 'CANCELLED' && !b.reason) throw new AppError('VALIDATION_ERROR', 'A reason is required to cancel an order.');
    await db.update(schema.orders).set({ status: b.status, updatedAt: Date.now() }).where(eq(schema.orders.id, req.params.id));
    await db.insert(schema.orderEvents).values({ id: newId('evt'), orderId: req.params.id, status: b.status, actor: 'system', note: b.reason ?? `Status changed by administrator` });
    await audit(currentUser(req).id, 'order.status_changed', 'order', req.params.id, b.reason, { from: order.status, to: b.status });
    res.json({ id: req.params.id, status: b.status });
  });

  r.get('/activity', async (req, res) => {
    const rows = await db.select().from(schema.adminAuditLogs).orderBy(desc(schema.adminAuditLogs.createdAt)).limit(100);
    res.json({ activity: rows.map((r) => ({ id: r.id, admin_id: r.adminId, action: r.action, target_type: r.targetType, target_id: r.targetId, reason: r.reason, created_at: new Date(r.createdAt).toISOString() })) });
  });

  return r;
}
