import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import { and, asc, desc, eq, gte, like, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, libsql, schema } from '../db/client.js';
import { DIETS } from '../db/schema.js';
import { normalizeAllergens } from '../domain/allergens.js';
import { normalizeCity, SUPPORTED_CITIES } from '../domain/eta.js';
import { AppError } from '../lib/errors.js';
import { newId, parseJsonArray } from '../lib/ids.js';
import { authLimiter } from '../middleware/rateLimit.js';
import { requireAdmin, currentUser } from '../middleware/auth.js';
import { parse } from '../middleware/validate.js';
import { hashPassword } from '../auth/password.js';
import { canTransition, deliveryCheckFor } from '../services/order.service.js';
import { login, logout } from '../services/user.service.js';
import { flaggedDescriptions, guardrailMonitor, liveDeliveries, reviewDescription } from '../services/adminMonitor.service.js';
import { adminPayments } from '../services/payment.service.js';
import { computeTracking, loadTrackingInputs } from '../services/tracking.service.js';
import { PAYMENT_METHODS, PAYMENT_STATUSES } from '../db/schema.js';

const LoginBody = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(128),
});

const PageQuery = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(25),
  search: z.string().trim().max(160).default(''),
});

const UserCreateBody = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8).max(128),
  name: z.string().trim().min(1).max(80),
  city: z.enum(SUPPORTED_CITIES).optional(),
  diet: z.enum(DIETS).default('nonveg'),
  allergens: z.array(z.string().trim().min(2).max(40)).max(15).default([]),
  budget: z.number().int().positive().max(100_000).nullable().default(null),
});

const UserPatchBody = z.object({
  name: z.string().trim().min(1).max(80).nullable().optional(),
  city: z.string().trim().min(2).max(60).nullable().optional(),
  diet: z.enum(DIETS).optional(),
  allergens: z.array(z.string().trim().min(2).max(40)).max(15).optional(),
  budget: z.number().int().positive().max(100_000).nullable().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'At least one field is required.');

const StatusBody = z.object({
  status: z.enum(['active', 'suspended']),
  reason: z.string().trim().min(3).max(300).optional(),
});

const RestaurantFields = z.object({
  name: z.string().trim().min(2).max(120),
  city: z.enum(SUPPORTED_CITIES),
  cuisine: z.string().trim().min(2).max(60),
  description: z.string().trim().max(1000).default(''),
  address: z.string().trim().max(300).nullable().optional(),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  rating: z.number().min(0).max(5).nullable().optional(),
  open_hours: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d-(?:[01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
  prep_minutes: z.number().int().min(1).max(300).nullable().optional(),
  is_open: z.boolean(),
  is_active: z.boolean().default(true),
  price_band: z.number().int().min(1).max(4).nullable().optional(),
});
const RestaurantCreateBody = RestaurantFields;
const RestaurantPatchBody = RestaurantFields.partial().strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one field is required.');

const DishFields = z.object({
  restaurant_id: z.string().trim().min(1),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(1000).default(''),
  category: z.string().trim().min(2).max(60).default('Uncategorized'),
  veg_type: z.enum(['veg', 'egg', 'nonveg']),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5).nullable().optional(),
  allergens: z.array(z.string().trim().min(2).max(40)).max(15).nullable().default([]),
  price: z.number().int().positive().max(100_000),
  is_active: z.boolean().default(true),
  prep_minutes: z.number().int().positive().max(300).nullable().optional(),
  rating: z.number().min(0).max(5).nullable().optional(),
});
const DishCreateBody = DishFields.superRefine((value, ctx) => {
  if (value.jain_friendly && value.veg_type !== 'veg') {
    ctx.addIssue({ code: 'custom', path: ['jain_friendly'], message: 'Only vegetarian dishes can be marked Jain-friendly.' });
  }
});
const DishPatchBody = DishFields.partial().strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one field is required.');

const OrderStatusBody = z.object({
  status: z.enum(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED']),
  reason: z.string().trim().min(3).max(300).optional(),
});

const OrderQuery = PageQuery.extend({
  status: z.enum(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED']).optional(),
  city: z.string().trim().max(60).optional(),
  restaurant_id: z.string().trim().max(80).optional(),
  date_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isDateOnly, 'Use a valid YYYY-MM-DD date.').optional(),
  date_to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isDateOnly, 'Use a valid YYYY-MM-DD date.').optional(),
  payment_method: z.enum(PAYMENT_METHODS).optional(),
  payment_status: z.enum(PAYMENT_STATUSES).optional(),
});

function isDateOnly(value: string) {
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function auditValues(adminId: string, action: string, targetType: string, targetId: string | null, reason?: string, metadata: unknown = {}) {
  return {
    id: newId('aud'),
    adminId,
    action,
    targetType,
    targetId,
    reason: reason ?? null,
    metadataJson: JSON.stringify(metadata),
  };
}

async function audit(adminId: string, action: string, targetType: string, targetId: string | null, reason?: string, metadata: unknown = {}) {
  await db.insert(schema.adminAuditLogs).values(auditValues(adminId, action, targetType, targetId, reason, metadata));
}

function pageResult(page: number, pageSize: number, total: number) {
  return { page, page_size: pageSize, total, total_pages: Math.ceil(total / pageSize) };
}

async function assertRestaurantExists(id: string) {
  const row = await db.select({ id: schema.restaurants.id }).from(schema.restaurants).where(eq(schema.restaurants.id, id)).get();
  if (!row) throw new AppError('NOT_FOUND', 'Restaurant not found.');
}

async function assertRestaurantUnique(name: string, city: string, exceptId?: string) {
  const existing = await libsql.execute({
    sql: `SELECT id FROM restaurants WHERE lower(name)=lower(?) AND lower(city)=lower(?)${exceptId ? ' AND id<>?' : ''} LIMIT 1`,
    args: exceptId ? [name, city, exceptId] : [name, city],
  });
  if (existing.rows.length) throw new AppError('CONFLICT', 'A restaurant with this name already exists in this city.');
}

async function assertDishUnique(restaurantId: string, name: string, exceptId?: string) {
  const existing = await libsql.execute({
    sql: `SELECT id FROM dishes WHERE restaurant_id=? AND lower(name)=lower(?)${exceptId ? ' AND id<>?' : ''} LIMIT 1`,
    args: exceptId ? [restaurantId, name, exceptId] : [restaurantId, name],
  });
  if (existing.rows.length) throw new AppError('CONFLICT', 'A dish with this name already exists at this restaurant.');
}

export function adminRouter(): Router {
  const r = Router();

  r.post('/auth/login', authLimiter, async (req, res) => {
    const b = parse(LoginBody, req.body);
    const out = await login(b.email, b.password, 'admin');
    const row = await db.select({ role: schema.users.role, accountStatus: schema.users.accountStatus })
      .from(schema.users).where(eq(schema.users.id, out.userId)).get();
    if (!row || row.accountStatus !== 'active' || !['admin', 'superadmin'].includes(row.role)) {
      throw new AppError('FORBIDDEN', 'Administrator access required.');
    }
    await audit(out.userId, 'admin.login', 'admin', out.userId);
    res.json({ token: out.token, expires_at: out.expiresAt, admin: { id: out.userId, role: row.role } });
  });

  r.use(requireAdmin);

  r.post('/auth/logout', async (req, res) => {
    const adminId = currentUser(req).id;
    await logout(adminId);
    await audit(adminId, 'admin.logout', 'admin', adminId);
    res.status(204).end();
  });

  r.get('/auth/me', async (_req, res) => {
    const row = await db.select({ id: schema.users.id, email: schema.users.email, role: schema.users.role })
      .from(schema.users).where(eq(schema.users.id, currentUser(_req).id)).get();
    res.json({ admin: row });
  });

  /** Demo payment records. Every amount is a simulation: collected revenue is always ₹0. */
  r.get('/payments', async (req, res) => {
    const q = parse(z.object({
      page: z.coerce.number().int().min(1).max(100_000).default(1),
      page_size: z.coerce.number().int().min(1).max(100).default(25),
      method: z.enum(PAYMENT_METHODS).optional(),
      status: z.enum(PAYMENT_STATUSES).optional(),
      search: z.string().trim().max(160).optional(),
      days: z.coerce.number().int().min(1).max(365).optional(),
    }), req.query);
    res.json(await adminPayments({ page: q.page, pageSize: q.page_size, method: q.method, status: q.status, search: q.search || undefined, days: q.days }));
  });

  r.get('/deliveries/live', async (_req, res) => {
    res.json(await liveDeliveries());
  });

  r.get('/guardrails', async (req, res) => {
    const q = parse(z.object({
      days: z.coerce.number().int().min(1).max(90).default(14),
      code: z.string().trim().max(60).optional(),
      channel: z.enum(['genie', 'mcp', 'web']).optional(),
    }), req.query);
    res.json(await guardrailMonitor(q));
  });

  r.get('/restaurants/flagged', async (_req, res) => {
    res.json(await flaggedDescriptions());
  });

  r.post('/restaurants/:id/description-review', async (req, res) => {
    const b = parse(z.object({ note: z.string().max(300).optional() }), req.body ?? {});
    res.json(await reviewDescription(currentUser(req).id, String(req.params.id), b.note));
  });

  r.get('/dashboard/overview', async (_req, res) => {
    const [stats, statuses, recent] = await Promise.all([
      libsql.execute({ sql: `SELECT
        (SELECT count(*) FROM users WHERE kind='standard' AND role='customer') AS customers,
        (SELECT count(*) FROM users WHERE kind='standard' AND role='customer' AND account_status='active') AS active_customers,
        (SELECT count(*) FROM restaurants) AS restaurants,
        (SELECT count(*) FROM restaurants WHERE is_active=1) AS active_restaurants,
        (SELECT count(*) FROM restaurants WHERE is_active=1 AND is_open=1) AS open_restaurants,
        (SELECT count(*) FROM restaurants WHERE is_active=1 AND is_open=0) AS closed_restaurants,
        (SELECT count(*) FROM dishes) AS dishes,
        (SELECT count(*) FROM dishes WHERE is_active=1) AS active_dishes,
        (SELECT count(*) FROM orders) AS orders,
        (SELECT count(*) FROM orders WHERE created_at >= ?) AS orders_today,
        (SELECT count(*) FROM orders WHERE status NOT IN ('DELIVERED','CANCELLED')) AS active_orders,
        (SELECT coalesce(sum(total),0) FROM orders WHERE status<>'CANCELLED') AS gross_value,
        (SELECT coalesce(avg(total),0) FROM orders WHERE status<>'CANCELLED') AS average_value`,
        args: [new Date().setUTCHours(0, 0, 0, 0)],
      }),
      libsql.execute('SELECT status, count(*) AS count FROM orders GROUP BY status ORDER BY status'),
      db.select().from(schema.adminAuditLogs).orderBy(desc(schema.adminAuditLogs.createdAt)).limit(8),
    ]);
    const row = stats.rows[0];
    res.json({
      total_users: Number(row?.customers ?? 0),
      active_users: Number(row?.active_customers ?? 0),
      total_restaurants: Number(row?.restaurants ?? 0),
      active_restaurants: Number(row?.active_restaurants ?? 0),
      open_restaurants: Number(row?.open_restaurants ?? 0),
      closed_restaurants: Number(row?.closed_restaurants ?? 0),
      total_dishes: Number(row?.dishes ?? 0),
      active_dishes: Number(row?.active_dishes ?? 0),
      total_orders: Number(row?.orders ?? 0),
      orders_today: Number(row?.orders_today ?? 0),
      active_orders: Number(row?.active_orders ?? 0),
      gross_order_value: Number(row?.gross_value ?? 0),
      average_order_value: Number(row?.average_value ?? 0),
      order_status_distribution: statuses.rows.map((s) => ({ status: String(s.status), count: Number(s.count) })),
      recent_activity: recent.map((a) => ({
        id: a.id, admin_id: a.adminId, action: a.action, target_type: a.targetType,
        target_id: a.targetId, created_at: new Date(a.createdAt).toISOString(),
      })),
      generated_at: new Date().toISOString(),
    });
  });

  r.get('/dashboard/analytics', async (req, res) => {
    const q = parse(z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }), req.query);
    const start = Date.now() - q.days * 24 * 60 * 60 * 1000;
    const [daily, statuses, cities, restaurants, dishes, average] = await Promise.all([
      libsql.execute({ sql: `SELECT date(created_at/1000,'unixepoch') AS day, count(*) AS orders,
        coalesce(sum(CASE WHEN status<>'CANCELLED' THEN total ELSE 0 END),0) AS value
        FROM orders WHERE created_at >= ? GROUP BY day ORDER BY day`, args: [start] }),
      libsql.execute({ sql: `SELECT status, count(*) AS count FROM orders WHERE created_at>=? GROUP BY status ORDER BY status`, args: [start] }),
      libsql.execute({ sql: `SELECT coalesce(delivery_city,r.city,'Unknown') AS city, count(o.id) AS count,
        coalesce(sum(CASE WHEN o.status<>'CANCELLED' THEN o.total ELSE 0 END),0) AS value
        FROM orders o JOIN restaurants r ON r.id=o.restaurant_id WHERE o.created_at>=? GROUP BY city ORDER BY count DESC`, args: [start] }),
      libsql.execute({ sql: `SELECT r.id, r.name, r.city, count(o.id) AS orders,
        coalesce(sum(CASE WHEN o.status<>'CANCELLED' THEN o.total ELSE 0 END),0) AS value
        FROM restaurants r LEFT JOIN orders o ON o.restaurant_id=r.id AND o.created_at>=?
        GROUP BY r.id,r.name,r.city ORDER BY orders DESC,r.name LIMIT 10`, args: [start] }),
      libsql.execute({ sql: `SELECT oi.dish_id, oi.name_snapshot AS name, sum(oi.quantity) AS quantity,
        sum(oi.line_total) AS value FROM order_items oi JOIN orders o ON o.id=oi.order_id
        WHERE o.created_at>=? AND o.status<>'CANCELLED' GROUP BY oi.dish_id,oi.name_snapshot ORDER BY quantity DESC LIMIT 10`, args: [start] }),
      libsql.execute({ sql: `SELECT avg(total) AS value FROM orders WHERE created_at>=? AND status<>'CANCELLED'`, args: [start] }),
    ]);
    res.json({
      orders_over_time: daily.rows.map((d) => ({ date: String(d.day), orders: Number(d.orders), value: Number(d.value) })),
      order_status_distribution: statuses.rows.map((s) => ({ status: String(s.status), count: Number(s.count) })),
      orders_by_city: cities.rows.map((c) => ({ city: String(c.city), orders: Number(c.count), value: Number(c.value) })),
      restaurant_performance: restaurants.rows.map((r) => ({ id: String(r.id), name: String(r.name), city: String(r.city), orders: Number(r.orders), value: Number(r.value) })),
      popular_dishes: dishes.rows.map((d) => ({ id: String(d.dish_id), name: String(d.name), quantity: Number(d.quantity), value: Number(d.value) })),
      average_order_value: average.rows[0]?.value == null ? null : Number(average.rows[0].value),
      days: q.days,
    });
  });

  r.get('/evaluations', async (_req, res) => {
    try {
      const report = await readFile(path.resolve(process.cwd(), 'eval-results', 'report.json'), 'utf8');
      res.json({ source: 'eval-results/report.json', report: JSON.parse(report) });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new AppError('NOT_FOUND', 'No evaluation report is available on this server.');
      }
      throw error;
    }
  });

  r.get('/categories', async (_req, res) => {
    const [cuisines, categories, diets] = await Promise.all([
      libsql.execute(`SELECT cuisine AS name, count(*) AS restaurant_count FROM restaurants GROUP BY cuisine ORDER BY cuisine`),
      libsql.execute(`SELECT category AS name, count(*) AS dish_count FROM dishes GROUP BY category ORDER BY category`),
      libsql.execute(`SELECT veg_type AS name, count(*) AS dish_count FROM dishes GROUP BY veg_type ORDER BY veg_type`),
    ]);
    res.json({
      cuisines: cuisines.rows.map((x) => ({ name: String(x.name), count: Number(x.restaurant_count) })),
      dish_categories: categories.rows.map((x) => ({ name: String(x.name), count: Number(x.dish_count) })),
      dietary_categories: diets.rows.map((x) => ({ name: String(x.name), count: Number(x.dish_count) })),
    });
  });

  r.get('/users', async (req, res) => {
    const q = parse(PageQuery.extend({
      status: z.enum(['active', 'suspended']).optional(),
      diet: z.enum(DIETS).optional(),
    }), req.query);
    const filters = [eq(schema.users.kind, 'standard'), eq(schema.users.role, 'customer')];
    if (q.search) filters.push(or(like(schema.users.email, `%${q.search}%`), like(schema.users.id, `%${q.search}%`), like(schema.userProfiles.displayName, `%${q.search}%`))!);
    if (q.status) filters.push(eq(schema.users.accountStatus, q.status));
    if (q.diet) filters.push(eq(schema.userPreferences.diet, q.diet));
    const where = and(...filters);
    const [rows, count] = await Promise.all([
      db.select({
        id: schema.users.id, email: schema.users.email, role: schema.users.role,
        status: schema.users.accountStatus, createdAt: schema.users.createdAt,
        name: schema.userProfiles.displayName, city: schema.userProfiles.city,
        diet: schema.userPreferences.diet, allergensJson: schema.userPreferences.allergensJson,
        budget: schema.userPreferences.defaultBudget,
      }).from(schema.users)
        .innerJoin(schema.userProfiles, eq(schema.userProfiles.userId, schema.users.id))
        .innerJoin(schema.userPreferences, eq(schema.userPreferences.userId, schema.users.id))
        .where(where).orderBy(desc(schema.users.createdAt)).limit(q.page_size).offset((q.page - 1) * q.page_size),
      db.select({ value: sql<number>`count(*)` }).from(schema.users)
        .innerJoin(schema.userProfiles, eq(schema.userProfiles.userId, schema.users.id))
        .innerJoin(schema.userPreferences, eq(schema.userPreferences.userId, schema.users.id))
        .where(where).get(),
    ]);
    res.json({
      users: rows.map((u) => ({
        id: u.id, email: u.email, name: u.name, city: u.city, role: u.role,
        status: u.status, diet: u.diet, allergens: parseJsonArray(u.allergensJson) ?? [],
        budget: u.budget, created_at: new Date(u.createdAt).toISOString(),
      })),
      ...pageResult(q.page, q.page_size, Number(count?.value ?? 0)),
    });
  });

  r.post('/users', async (req, res) => {
    const b = parse(UserCreateBody, req.body);
    const id = newId('usr');
    const passwordHash = await hashPassword(b.password);
    try {
      await db.batch([
        db.insert(schema.users).values({ id, email: b.email, passwordHash, kind: 'standard', role: 'customer', accountStatus: 'active' }),
        db.insert(schema.userProfiles).values({ userId: id, displayName: b.name, city: b.city ? normalizeCity(b.city) : null }),
        db.insert(schema.userPreferences).values({
          userId: id, diet: b.diet, allergensJson: JSON.stringify(normalizeAllergens(b.allergens)),
          defaultBudget: b.budget,
        }),
        db.insert(schema.adminAuditLogs).values(auditValues(currentUser(req).id, 'user.created', 'user', id)),
      ]);
    } catch (error) {
      if (String(error).includes('UNIQUE')) throw new AppError('EMAIL_TAKEN', 'An account with this email already exists.');
      throw error;
    }
    res.status(201).json({ id });
  });

  r.get('/users/:id', async (req, res) => {
    const user = await db.select({
      id: schema.users.id, email: schema.users.email, role: schema.users.role,
      status: schema.users.accountStatus, createdAt: schema.users.createdAt,
      name: schema.userProfiles.displayName, city: schema.userProfiles.city,
      diet: schema.userPreferences.diet, allergensJson: schema.userPreferences.allergensJson,
      budget: schema.userPreferences.defaultBudget,
    }).from(schema.users)
      .innerJoin(schema.userProfiles, eq(schema.userProfiles.userId, schema.users.id))
      .innerJoin(schema.userPreferences, eq(schema.userPreferences.userId, schema.users.id))
      .where(and(eq(schema.users.id, req.params.id), eq(schema.users.role, 'customer'))).get();
    if (!user) throw new AppError('NOT_FOUND', 'Customer not found.');
    const orders = await db.select({
      id: schema.orders.id, status: schema.orders.status, total: schema.orders.total,
      createdAt: schema.orders.createdAt, restaurant: schema.restaurants.name,
    }).from(schema.orders).innerJoin(schema.restaurants, eq(schema.restaurants.id, schema.orders.restaurantId))
      .where(eq(schema.orders.userId, user.id)).orderBy(desc(schema.orders.createdAt)).limit(100);
    res.json({
      user: {
        id: user.id, email: user.email, name: user.name, city: user.city, role: user.role,
        status: user.status, diet: user.diet, allergens: parseJsonArray(user.allergensJson) ?? [],
        budget: user.budget, created_at: new Date(user.createdAt).toISOString(),
      },
      orders: orders.map((o) => ({
        id: o.id, status: o.status, total: o.total, restaurant: o.restaurant,
        created_at: new Date(o.createdAt).toISOString(),
      })),
    });
  });

  r.patch('/users/:id', async (req, res) => {
    const b = parse(UserPatchBody, req.body);
    const target = await db.select({ id: schema.users.id }).from(schema.users)
      .where(and(eq(schema.users.id, req.params.id), eq(schema.users.role, 'customer'), eq(schema.users.kind, 'standard'))).get();
    if (!target) throw new AppError('NOT_FOUND', 'Customer not found.');
    await db.transaction(async (tx) => {
      if (b.name !== undefined || b.city !== undefined) {
        await tx.update(schema.userProfiles).set({
          ...(b.name !== undefined ? { displayName: b.name } : {}),
          ...(b.city !== undefined ? { city: b.city ? normalizeCity(b.city) : null } : {}),
          updatedAt: Date.now(),
        }).where(eq(schema.userProfiles.userId, target.id));
      }
      if (b.diet !== undefined || b.allergens !== undefined || b.budget !== undefined) {
        await tx.update(schema.userPreferences).set({
          ...(b.diet !== undefined ? { diet: b.diet } : {}),
          ...(b.allergens !== undefined ? { allergensJson: JSON.stringify(normalizeAllergens(b.allergens)) } : {}),
          ...(b.budget !== undefined ? { defaultBudget: b.budget } : {}),
          updatedAt: Date.now(),
        }).where(eq(schema.userPreferences.userId, target.id));
      }
      await tx.insert(schema.adminAuditLogs).values(auditValues(currentUser(req).id, 'user.updated', 'user', target.id));
    });
    res.json({ id: target.id });
  });

  r.patch('/users/:id/status', async (req, res) => {
    const b = parse(StatusBody, req.body);
    await db.transaction(async (tx) => {
      const result = await tx.update(schema.users)
        .set({ accountStatus: b.status, tokenVersion: sql`${schema.users.tokenVersion} + 1` })
        .where(and(eq(schema.users.id, req.params.id), eq(schema.users.role, 'customer'), eq(schema.users.kind, 'standard')));
      if (result.rowsAffected !== 1) throw new AppError('NOT_FOUND', 'Customer not found.');
      await tx.insert(schema.adminAuditLogs).values(auditValues(
        currentUser(req).id, b.status === 'active' ? 'user.reactivated' : 'user.suspended',
        'user', req.params.id, b.reason,
      ));
    });
    res.json({ id: req.params.id, status: b.status });
  });

  r.get('/restaurants', async (req, res) => {
    const q = parse(PageQuery.extend({
      city: z.string().trim().max(60).optional(),
      cuisine: z.string().trim().max(60).optional(),
      status: z.enum(['active', 'inactive', 'open', 'closed']).optional(),
    }), req.query);
    const filters = [];
    if (q.search) filters.push(or(like(schema.restaurants.name, `%${q.search}%`), like(schema.restaurants.city, `%${q.search}%`), like(schema.restaurants.cuisine, `%${q.search}%`))!);
    if (q.city) filters.push(eq(schema.restaurants.city, q.city));
    if (q.cuisine) filters.push(eq(schema.restaurants.cuisine, q.cuisine));
    if (q.status === 'active') filters.push(eq(schema.restaurants.isActive, true));
    if (q.status === 'inactive') filters.push(eq(schema.restaurants.isActive, false));
    if (q.status === 'open') filters.push(and(eq(schema.restaurants.isActive, true), eq(schema.restaurants.isOpen, true))!);
    if (q.status === 'closed') filters.push(eq(schema.restaurants.isOpen, false));
    const where = filters.length ? and(...filters) : undefined;
    const [rows, count] = await Promise.all([
      db.select().from(schema.restaurants).where(where).orderBy(asc(schema.restaurants.name))
        .limit(q.page_size).offset((q.page - 1) * q.page_size),
      db.select({ value: sql<number>`count(*)` }).from(schema.restaurants).where(where).get(),
    ]);
    res.json({
      restaurants: rows.map((r) => ({
        id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, description: r.description,
        address: r.address, lat: r.lat, lng: r.lng, is_open: r.isOpen, is_active: r.isActive,
        rating: r.rating, open_hours: r.openHours, prep_minutes: r.prepMinutes, price_band: r.priceBand,
      })),
      ...pageResult(q.page, q.page_size, Number(count?.value ?? 0)),
    });
  });

  r.post('/restaurants', async (req, res) => {
    const b = parse(RestaurantCreateBody, req.body);
    if ((b.lat == null) !== (b.lng == null)) throw new AppError('VALIDATION_ERROR', 'Latitude and longitude must be supplied together.');
    const city = normalizeCity(b.city) ?? b.city;
    const id = newId('rest');
    await db.transaction(async (tx) => {
      const duplicate = await tx.select({ id: schema.restaurants.id }).from(schema.restaurants)
        .where(and(sql`lower(${schema.restaurants.name})=lower(${b.name})`, sql`lower(${schema.restaurants.city})=lower(${city})`)).get();
      if (duplicate) throw new AppError('CONFLICT', 'A restaurant with this name already exists in this city.');
      await tx.insert(schema.restaurants).values({
        id, name: b.name, city, cuisine: b.cuisine, description: b.description,
        address: b.address ?? null, lat: b.lat ?? null, lng: b.lng ?? null,
        rating: b.rating ?? null, openHours: b.open_hours ?? null, prepMinutes: b.prep_minutes ?? null,
        isOpen: b.is_open, isActive: b.is_active, priceBand: b.price_band ?? null,
      });
      await tx.insert(schema.adminAuditLogs).values(auditValues(currentUser(req).id, 'restaurant.created', 'restaurant', id));
    });
    res.status(201).json({ id });
  });

  r.patch('/restaurants/:id', async (req, res) => {
    const b = parse(RestaurantPatchBody, req.body);
    const current = await db.select().from(schema.restaurants).where(eq(schema.restaurants.id, req.params.id)).get();
    if (!current) throw new AppError('NOT_FOUND', 'Restaurant not found.');
    const name = b.name ?? current.name;
    const city = b.city !== undefined ? (normalizeCity(b.city) ?? b.city) : current.city;
    const lat = b.lat !== undefined ? b.lat : current.lat;
    const lng = b.lng !== undefined ? b.lng : current.lng;
    if ((lat === null) !== (lng === null)) {
      throw new AppError('VALIDATION_ERROR', 'Latitude and longitude must be supplied together.');
    }
    if (name.toLowerCase() !== current.name.toLowerCase() || city.toLowerCase() !== current.city.toLowerCase()) {
      await assertRestaurantUnique(name, city, current.id);
    }
    await db.transaction(async (tx) => {
      await tx.update(schema.restaurants).set({
        ...(b.name !== undefined ? { name: b.name } : {}),
        ...(b.city !== undefined ? { city } : {}),
        ...(b.cuisine !== undefined ? { cuisine: b.cuisine } : {}),
        ...(b.description !== undefined ? { description: b.description } : {}),
        ...(b.address !== undefined ? { address: b.address } : {}),
        ...(b.lat !== undefined ? { lat: b.lat } : {}),
        ...(b.lng !== undefined ? { lng: b.lng } : {}),
        ...(b.rating !== undefined ? { rating: b.rating } : {}),
        ...(b.open_hours !== undefined ? { openHours: b.open_hours } : {}),
        ...(b.prep_minutes !== undefined ? { prepMinutes: b.prep_minutes } : {}),
        ...(b.is_open !== undefined ? { isOpen: b.is_open } : {}),
        ...(b.is_active !== undefined ? { isActive: b.is_active } : {}),
        ...(b.price_band !== undefined ? { priceBand: b.price_band } : {}),
      }).where(eq(schema.restaurants.id, current.id));
      await tx.insert(schema.adminAuditLogs).values(auditValues(currentUser(req).id, 'restaurant.updated', 'restaurant', current.id));
    });
    res.json({ id: current.id });
  });

  r.get('/dishes', async (req, res) => {
    const q = parse(PageQuery.extend({
      restaurant_id: z.string().trim().max(80).optional(),
      city: z.string().trim().max(60).optional(),
      category: z.string().trim().max(60).optional(),
      veg_type: z.enum(['veg', 'egg', 'nonveg']).optional(),
      status: z.enum(['active', 'inactive']).optional(),
    }), req.query);
    const filters = [];
    if (q.search) filters.push(or(like(schema.dishes.name, `%${q.search}%`), like(schema.dishes.category, `%${q.search}%`), like(schema.restaurants.name, `%${q.search}%`))!);
    if (q.restaurant_id) filters.push(eq(schema.dishes.restaurantId, q.restaurant_id));
    if (q.city) filters.push(eq(schema.restaurants.city, q.city));
    if (q.category) filters.push(eq(schema.dishes.category, q.category));
    if (q.veg_type) filters.push(eq(schema.dishes.vegType, q.veg_type));
    if (q.status) filters.push(eq(schema.dishes.isActive, q.status === 'active'));
    const where = filters.length ? and(...filters) : undefined;
    const [rows, count] = await Promise.all([
      db.select({
        id: schema.dishes.id, restaurantId: schema.dishes.restaurantId,
        restaurantName: schema.restaurants.name, city: schema.restaurants.city,
        name: schema.dishes.name, description: schema.dishes.description, category: schema.dishes.category,
        vegType: schema.dishes.vegType, jainFriendly: schema.dishes.jainFriendly,
        spiceLevel: schema.dishes.spiceLevel, allergensJson: schema.dishes.allergensJson,
        price: schema.dishes.price, isActive: schema.dishes.isActive,
        prepMinutes: schema.dishes.prepMinutes, rating: schema.dishes.rating,
      }).from(schema.dishes).innerJoin(schema.restaurants, eq(schema.restaurants.id, schema.dishes.restaurantId))
        .where(where).orderBy(asc(schema.dishes.name)).limit(q.page_size).offset((q.page - 1) * q.page_size),
      db.select({ value: sql<number>`count(*)` }).from(schema.dishes)
        .innerJoin(schema.restaurants, eq(schema.restaurants.id, schema.dishes.restaurantId)).where(where).get(),
    ]);
    res.json({
      dishes: rows.map((d) => ({
        id: d.id, restaurant_id: d.restaurantId, restaurant: d.restaurantName, city: d.city,
        name: d.name, description: d.description, category: d.category, veg_type: d.vegType,
        jain_friendly: d.jainFriendly, spice_level: d.spiceLevel, allergens: parseJsonArray(d.allergensJson),
        price: d.price, is_active: d.isActive, prep_minutes: d.prepMinutes, rating: d.rating,
      })),
      ...pageResult(q.page, q.page_size, Number(count?.value ?? 0)),
    });
  });

  r.post('/dishes', async (req, res) => {
    const b = parse(DishCreateBody, req.body);
    await assertRestaurantExists(b.restaurant_id);
    const id = newId('dish');
    await db.transaction(async (tx) => {
      const duplicate = await tx.select({ id: schema.dishes.id }).from(schema.dishes)
        .where(and(eq(schema.dishes.restaurantId, b.restaurant_id), sql`lower(${schema.dishes.name})=lower(${b.name})`)).get();
      if (duplicate) throw new AppError('CONFLICT', 'A dish with this name already exists at this restaurant.');
      await tx.insert(schema.dishes).values({
        id, restaurantId: b.restaurant_id, name: b.name, description: b.description,
        category: b.category, vegType: b.veg_type, jainFriendly: b.jain_friendly,
        spiceLevel: b.spice_level ?? null, allergensJson: b.allergens === null ? null : JSON.stringify(normalizeAllergens(b.allergens)),
        price: b.price, isActive: b.is_active, prepMinutes: b.prep_minutes ?? null, rating: b.rating ?? null,
      });
      await tx.insert(schema.adminAuditLogs).values(auditValues(currentUser(req).id, 'dish.created', 'dish', id));
    });
    res.status(201).json({ id });
  });

  r.patch('/dishes/:id', async (req, res) => {
    const b = parse(DishPatchBody, req.body);
    const current = await db.select().from(schema.dishes).where(eq(schema.dishes.id, req.params.id)).get();
    if (!current) throw new AppError('NOT_FOUND', 'Dish not found.');
    const restaurantId = b.restaurant_id ?? current.restaurantId;
    const name = b.name ?? current.name;
    const vegType = b.veg_type ?? current.vegType;
    const jainFriendly = b.jain_friendly ?? current.jainFriendly;
    if (jainFriendly && vegType !== 'veg') {
      throw new AppError('VALIDATION_ERROR', 'Only vegetarian dishes can be marked Jain-friendly.');
    }
    if (b.restaurant_id !== undefined) await assertRestaurantExists(b.restaurant_id);
    if (restaurantId !== current.restaurantId || name.toLowerCase() !== current.name.toLowerCase()) {
      await assertDishUnique(restaurantId, name, current.id);
    }
    await db.transaction(async (tx) => {
      await tx.update(schema.dishes).set({
        ...(b.restaurant_id !== undefined ? { restaurantId: b.restaurant_id } : {}),
        ...(b.name !== undefined ? { name: b.name } : {}),
        ...(b.description !== undefined ? { description: b.description } : {}),
        ...(b.category !== undefined ? { category: b.category } : {}),
        ...(b.veg_type !== undefined ? { vegType: b.veg_type } : {}),
        ...(b.jain_friendly !== undefined ? { jainFriendly: b.jain_friendly } : {}),
        ...(b.spice_level !== undefined ? { spiceLevel: b.spice_level } : {}),
        ...(b.allergens !== undefined ? { allergensJson: b.allergens === null ? null : JSON.stringify(normalizeAllergens(b.allergens)) } : {}),
        ...(b.price !== undefined ? { price: b.price } : {}),
        ...(b.is_active !== undefined ? { isActive: b.is_active } : {}),
        ...(b.prep_minutes !== undefined ? { prepMinutes: b.prep_minutes } : {}),
        ...(b.rating !== undefined ? { rating: b.rating } : {}),
      }).where(eq(schema.dishes.id, current.id));
      await tx.insert(schema.adminAuditLogs).values(auditValues(currentUser(req).id, 'dish.updated', 'dish', current.id));
    });
    res.json({ id: current.id });
  });

  r.get('/orders', async (req, res) => {
    const q = parse(OrderQuery, req.query);
    const filters = [];
    if (q.search) filters.push(or(
      like(schema.orders.id, `%${q.search}%`),
      like(schema.restaurants.name, `%${q.search}%`),
      like(schema.users.email, `%${q.search}%`),
    )!);
    if (q.status) filters.push(eq(schema.orders.status, q.status));
    if (q.city) filters.push(eq(schema.orders.deliveryCity, q.city));
    if (q.restaurant_id) filters.push(eq(schema.orders.restaurantId, q.restaurant_id));
    if (q.date_from) filters.push(gte(schema.orders.createdAt, new Date(`${q.date_from}T00:00:00.000Z`).getTime()));
    if (q.date_to) filters.push(lte(schema.orders.createdAt, new Date(`${q.date_to}T23:59:59.999Z`).getTime()));
    if (q.payment_method) filters.push(eq(schema.payments.method, q.payment_method));
    if (q.payment_status) filters.push(eq(schema.payments.status, q.payment_status));
    const where = filters.length ? and(...filters) : undefined;
    const [rows, count] = await Promise.all([
      db.select({
        id: schema.orders.id, status: schema.orders.status, total: schema.orders.total,
        createdAt: schema.orders.createdAt, city: schema.orders.deliveryCity,
        restaurantId: schema.restaurants.id, restaurantName: schema.restaurants.name,
        restaurantCity: schema.restaurants.city, userEmail: schema.users.email,
        userName: schema.userProfiles.displayName,
        paymentMethod: schema.payments.method, paymentStatus: schema.payments.status, paymentSimulated: schema.payments.isSimulated,
      }).from(schema.orders)
        .innerJoin(schema.restaurants, eq(schema.restaurants.id, schema.orders.restaurantId))
        .innerJoin(schema.users, eq(schema.users.id, schema.orders.userId))
        .leftJoin(schema.userProfiles, eq(schema.userProfiles.userId, schema.users.id))
        .leftJoin(schema.payments, eq(schema.payments.orderId, schema.orders.id))
        .where(where).orderBy(desc(schema.orders.createdAt)).limit(q.page_size).offset((q.page - 1) * q.page_size),
      db.select({ value: sql<number>`count(*)` }).from(schema.orders)
        .innerJoin(schema.restaurants, eq(schema.restaurants.id, schema.orders.restaurantId))
        .innerJoin(schema.users, eq(schema.users.id, schema.orders.userId))
        .leftJoin(schema.userProfiles, eq(schema.userProfiles.userId, schema.users.id))
        .leftJoin(schema.payments, eq(schema.payments.orderId, schema.orders.id)).where(where).get(),
    ]);
    res.json({
      orders: rows.map((o) => ({
        id: o.id, status: o.status, total: o.total, created_at: new Date(o.createdAt).toISOString(),
        city: o.city ?? o.restaurantCity, restaurant_id: o.restaurantId, restaurant: o.restaurantName,
        customer_email: o.userEmail, customer_name: o.userName,
        payment: o.paymentMethod ? { method: o.paymentMethod, status: o.paymentStatus, simulated: o.paymentSimulated } : null,
      })),
      ...pageResult(q.page, q.page_size, Number(count?.value ?? 0)),
    });
  });

  r.get('/orders/:id', async (req, res) => {
    const order = await db.select({
      id: schema.orders.id, userId: schema.orders.userId, status: schema.orders.status,
      subtotal: schema.orders.subtotal, deliveryFee: schema.orders.deliveryFee,
      platformFee: schema.orders.platformFee, total: schema.orders.total,
      etaMinutes: schema.orders.etaMinutes, city: schema.orders.deliveryCity,
      address: schema.orders.deliveryAddress, createdAt: schema.orders.createdAt,
      updatedAt: schema.orders.updatedAt, restaurantId: schema.orders.restaurantId,
      restaurantName: schema.restaurants.name, restaurantCity: schema.restaurants.city,
      restaurantCuisine: schema.restaurants.cuisine, email: schema.users.email,
      customerName: schema.userProfiles.displayName,
    }).from(schema.orders)
      .innerJoin(schema.restaurants, eq(schema.restaurants.id, schema.orders.restaurantId))
      .innerJoin(schema.users, eq(schema.users.id, schema.orders.userId))
      .leftJoin(schema.userProfiles, eq(schema.userProfiles.userId, schema.users.id))
      .where(eq(schema.orders.id, req.params.id)).get();
    if (!order) throw new AppError('NOT_FOUND', 'Order not found.');
    const [items, events] = await Promise.all([
      db.select().from(schema.orderItems).where(eq(schema.orderItems.orderId, order.id)).orderBy(asc(schema.orderItems.nameSnapshot)),
      db.select().from(schema.orderEvents).where(eq(schema.orderEvents.orderId, order.id)).orderBy(asc(schema.orderEvents.createdAt)),
    ]);
    res.json({
      order: {
        id: order.id, status: order.status, subtotal: order.subtotal, delivery_fee: order.deliveryFee,
        platform_fee: order.platformFee, total: order.total, eta_minutes: order.etaMinutes,
        city: order.city ?? order.restaurantCity, delivery_address: order.address,
        created_at: new Date(order.createdAt).toISOString(), updated_at: new Date(order.updatedAt).toISOString(),
        restaurant: { id: order.restaurantId, name: order.restaurantName, city: order.restaurantCity, cuisine: order.restaurantCuisine },
        customer: { id: order.userId, name: order.customerName, email: order.email },
        items: items.map((i) => ({
          dish_id: i.dishId, name: i.nameSnapshot, quantity: i.quantity, unit_price: i.unitPrice,
          line_total: i.lineTotal, veg_type: i.vegType, allergens: parseJsonArray(i.allergensJson),
        })),
        events: events.map((e) => ({
          status: e.status, actor: e.actor, note: e.note, at: new Date(e.createdAt).toISOString(),
        })),
      },
    });
  });

  /** The customer's tracking view of one order, for the admin's full-control delivery map. */
  r.get('/orders/:id/tracking', async (req, res) => {
    const order = await db.select({ userId: schema.orders.userId }).from(schema.orders).where(eq(schema.orders.id, req.params.id)).get();
    if (!order) throw new AppError('NOT_FOUND', 'Order not found.');
    const now = Date.now();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ tracking: computeTracking(await loadTrackingInputs(order.userId, req.params.id, now), now) });
  });

  r.patch('/orders/:id/status', async (req, res) => {
    const b = parse(OrderStatusBody, req.body);
    const adminId = currentUser(req).id;
    if (b.status === 'DELIVERED') {
      // Same rule as the simulator (domain/deliveryGuard.ts): never delivered while the rider is still riding.
      const check = await deliveryCheckFor(req.params.id);
      if (!check.ok && check.reason !== 'not_out_for_delivery') {
        throw new AppError('CONFLICT', check.message, { reason: check.reason, remaining_m: check.remainingM === null ? null : Math.round(check.remainingM) });
      }
    }
    await db.transaction(async (tx) => {
      const order = await tx.select({ status: schema.orders.status }).from(schema.orders).where(eq(schema.orders.id, req.params.id)).get();
      if (!order) throw new AppError('NOT_FOUND', 'Order not found.');
      if (!canTransition(order.status, b.status)) {
        throw new AppError('INVALID_TRANSITION', `Cannot change order from ${order.status} to ${b.status}.`);
      }
      if (b.status === 'CANCELLED' && !b.reason) {
        throw new AppError('VALIDATION_ERROR', 'A reason is required to cancel an order.');
      }
      const now = Date.now();
      const changed = await tx.update(schema.orders).set({ status: b.status, updatedAt: now })
        .where(and(eq(schema.orders.id, req.params.id), eq(schema.orders.status, order.status)));
      if (changed.rowsAffected !== 1) throw new AppError('INVALID_TRANSITION', 'The order status changed; reload and try again.');
      await tx.insert(schema.orderEvents).values({
        id: newId('evt'), orderId: req.params.id, status: b.status, actor: 'admin',
        note: b.reason ?? `Status changed by administrator.`, createdAt: now,
      });
      await tx.insert(schema.adminAuditLogs).values(auditValues(adminId, 'order.status_changed', 'order', req.params.id, b.reason, { from: order.status, to: b.status }));
    });
    res.json({ id: req.params.id, status: b.status });
  });

  r.get('/activity', async (req, res) => {
    const q = parse(PageQuery, req.query);
    const rows = await db.select().from(schema.adminAuditLogs)
      .orderBy(desc(schema.adminAuditLogs.createdAt)).limit(q.page_size).offset((q.page - 1) * q.page_size);
    const count = await db.select({ value: sql<number>`count(*)` }).from(schema.adminAuditLogs).get();
    res.json({
      activity: rows.map((a) => ({
        id: a.id, admin_id: a.adminId, action: a.action, target_type: a.targetType,
        target_id: a.targetId, reason: a.reason,
        created_at: new Date(a.createdAt).toISOString(),
      })),
      ...pageResult(q.page, q.page_size, Number(count?.value ?? 0)),
    });
  });

  return r;
}
