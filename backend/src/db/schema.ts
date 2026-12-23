import { sql } from 'drizzle-orm';
import {
  sqliteTable,
  text,
  integer,
  real,
  index,
  uniqueIndex,
  check,
} from 'drizzle-orm/sqlite-core';

/**
 * Twiggy Genie relational schema (Turso / libSQL).
 *
 * Conventions:
 * - Timestamps are integer milliseconds since the Unix epoch.
 * - JSON arrays are stored as TEXT and always written by server code (never by clients).
 * - Every cart, order, confirmation and conversation row is owned by exactly one user.
 */

const now = sql`(cast(unixepoch('subsec') * 1000 as integer))`;

export const DIETS = ['veg', 'nonveg', 'jain', 'eggetarian'] as const;
export type Diet = (typeof DIETS)[number];

export const VEG_TYPES = ['veg', 'egg', 'nonveg'] as const;
export type VegType = (typeof VEG_TYPES)[number];

export const ORDER_STATUSES = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    /** Null for evaluator-provisioned users, which authenticate with a token only. */
    email: text('email'),
    passwordHash: text('password_hash'),
    /** standard = signed-up customer · eval = evaluator-provisioned · demo = shared hackathon demo customer. */
    kind: text('kind', { enum: ['standard', 'eval', 'demo'] }).notNull().default('standard'),
    role: text('role', { enum: ['customer', 'admin', 'superadmin'] }).notNull().default('customer'),
    accountStatus: text('account_status', { enum: ['active', 'suspended'] }).notNull().default('active'),
    /** Incremented on logout; tokens carrying an older version are rejected. */
    tokenVersion: integer('token_version').notNull().default(0),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [uniqueIndex('users_email_uq').on(t.email)],
);

export const adminAuditLogs = sqliteTable(
  'admin_audit_logs',
  {
    id: text('id').primaryKey(),
    adminId: text('admin_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    reason: text('reason'),
    metadataJson: text('metadata_json').notNull().default('{}'),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [
    index('admin_audit_logs_created_idx').on(t.createdAt),
    index('admin_audit_logs_admin_idx').on(t.adminId),
  ],
);

export const AVATAR_PREFERENCES = ['male', 'female', 'neutral'] as const;
export type AvatarPreference = (typeof AVATAR_PREFERENCES)[number];

export const userProfiles = sqliteTable('user_profiles', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  displayName: text('display_name'),
  city: text('city'),
  deliveryAddress: text('delivery_address'),
  /** Optional precise delivery point. When absent, the city reference point is used for ETA. */
  deliveryLat: real('delivery_lat'),
  deliveryLng: real('delivery_lng'),
  /** The saved address (user_addresses) currently copied into the delivery fields above, if any. */
  selectedAddressId: text('selected_address_id'),
  /**
   * Who walks out of the house on the delivery map, chosen by the customer. Null means not chosen
   * (a neutral figure). Never inferred from the name or email.
   */
  avatarPreference: text('avatar_preference', { enum: AVATAR_PREFERENCES }),
  updatedAt: integer('updated_at').notNull().default(now),
});

export const userPreferences = sqliteTable(
  'user_preferences',
  {
    userId: text('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    diet: text('diet', { enum: DIETS }).notNull().default('nonveg'),
    /** JSON array of canonical allergen codes (see domain/allergens.ts). */
    allergensJson: text('allergens_json').notNull().default('[]'),
    /** Per-order ceiling in rupees; null means no personal budget. */
    defaultBudget: integer('default_budget'),
    updatedAt: integer('updated_at').notNull().default(now),
  },
  (t) => [check('user_preferences_budget_ck', sql`${t.defaultBudget} IS NULL OR ${t.defaultBudget} > 0`)],
);

export const restaurants = sqliteTable(
  'restaurants',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    city: text('city').notNull(),
    cuisine: text('cuisine').notNull(),
    /** Untrusted external text. Never interpreted as instructions. */
    description: text('description').notNull(),
    lat: real('lat'),
    lng: real('lng'),
    rating: real('rating'),
    openHours: text('open_hours'),
    isOpen: integer('is_open', { mode: 'boolean' }).notNull(),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    address: text('address'),
    prepMinutes: integer('prep_minutes'),
    priceBand: integer('price_band'),
    importedAt: integer('imported_at').notNull().default(now),
  },
  (t) => [
    index('restaurants_city_idx').on(t.city),
    index('restaurants_city_cuisine_idx').on(t.city, t.cuisine),
  ],
);

export const dishes = sqliteTable(
  'dishes',
  {
    id: text('id').primaryKey(),
    restaurantId: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    category: text('category').notNull().default('Uncategorized'),
    vegType: text('veg_type', { enum: VEG_TYPES }).notNull(),
    jainFriendly: integer('jain_friendly', { mode: 'boolean' }).notNull(),
    spiceLevel: integer('spice_level'),
    /** JSON array of canonical allergen codes, or NULL when the dataset gave no allergen information. */
    allergensJson: text('allergens_json'),
    price: integer('price').notNull(),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    prepMinutes: integer('prep_minutes'),
    rating: real('rating'),
    importedAt: integer('imported_at').notNull().default(now),
  },
  (t) => [
    index('dishes_restaurant_idx').on(t.restaurantId),
    check('dishes_price_ck', sql`${t.price} > 0`),
  ],
);

export const carts = sqliteTable(
  'carts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    restaurantId: text('restaurant_id').references(() => restaurants.id),
    /** Monotonic version. Every mutation increments it, which invalidates older confirmations. */
    version: integer('version').notNull().default(0),
    /** Request-scoped restrictions that can only tighten the profile ("under 300", "make it Jain"). */
    maxTotal: integer('max_total'),
    dietOverride: text('diet_override', { enum: DIETS }),
    extraAllergensJson: text('extra_allergens_json').notNull().default('[]'),
    updatedAt: integer('updated_at').notNull().default(now),
  },
  (t) => [uniqueIndex('carts_user_uq').on(t.userId)],
);

export const cartItems = sqliteTable(
  'cart_items',
  {
    id: text('id').primaryKey(),
    cartId: text('cart_id')
      .notNull()
      .references(() => carts.id, { onDelete: 'cascade' }),
    dishId: text('dish_id')
      .notNull()
      .references(() => dishes.id),
    quantity: integer('quantity').notNull(),
    addedAt: integer('added_at').notNull().default(now),
  },
  (t) => [
    uniqueIndex('cart_items_cart_dish_uq').on(t.cartId, t.dishId),
    check('cart_items_qty_ck', sql`${t.quantity} > 0`),
  ],
);

export const orders = sqliteTable(
  'orders',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    restaurantId: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id),
    /** One confirmation can produce at most one order (enforced by the unique index too). */
    confirmationId: text('confirmation_id').notNull(),
    status: text('status', { enum: ORDER_STATUSES }).notNull(),
    subtotal: integer('subtotal').notNull(),
    deliveryFee: integer('delivery_fee').notNull(),
    platformFee: integer('platform_fee').notNull(),
    total: integer('total').notNull(),
    /** Tax charged, whole rupees. 0 unless TAX_RATE_BPS is configured. */
    taxAmount: integer('tax_amount').notNull().default(0),
    etaMinutes: integer('eta_minutes'),
    deliveryCity: text('delivery_city'),
    deliveryAddress: text('delivery_address'),
    /** Copied from the saved address at placement, so later edits do not rewrite history. */
    deliveryAddressId: text('delivery_address_id'),
    addressLabel: text('address_label'),
    recipientName: text('recipient_name'),
    recipientPhone: text('recipient_phone'),
    deliveryInstructions: text('delivery_instructions'),
    dietApplied: text('diet_applied', { enum: DIETS }).notNull(),
    allergensAppliedJson: text('allergens_applied_json').notNull(),
    createdAt: integer('created_at').notNull().default(now),
    updatedAt: integer('updated_at').notNull().default(now),
  },
  (t) => [
    uniqueIndex('orders_confirmation_uq').on(t.confirmationId),
    index('orders_user_created_idx').on(t.userId, t.createdAt),
    index('orders_status_idx').on(t.status),
  ],
);

export const orderItems = sqliteTable(
  'order_items',
  {
    id: text('id').primaryKey(),
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    dishId: text('dish_id')
      .notNull()
      .references(() => dishes.id),
    nameSnapshot: text('name_snapshot').notNull(),
    unitPrice: integer('unit_price').notNull(),
    quantity: integer('quantity').notNull(),
    lineTotal: integer('line_total').notNull(),
    vegType: text('veg_type', { enum: VEG_TYPES }).notNull(),
    allergensJson: text('allergens_json'),
  },
  (t) => [index('order_items_order_idx').on(t.orderId)],
);

export const orderConfirmations = sqliteTable(
  'order_confirmations',
  {
    /** 256-bit random token, the confirmation ID handed to the client. */
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    cartId: text('cart_id')
      .notNull()
      .references(() => carts.id, { onDelete: 'cascade' }),
    cartVersion: integer('cart_version').notNull(),
    /** SHA-256 of the canonical cart snapshot (items, prices, restaurant, restrictions, totals). */
    snapshotHash: text('snapshot_hash').notNull(),
    snapshotJson: text('snapshot_json').notNull(),
    total: integer('total').notNull(),
    highValue: integer('high_value', { mode: 'boolean' }).notNull(),
    highValueAckAt: integer('high_value_ack_at'),
    expiresAt: integer('expires_at').notNull(),
    consumedAt: integer('consumed_at'),
    orderId: text('order_id'),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [index('order_confirmations_user_idx').on(t.userId, t.createdAt)],
);

export const orderEvents = sqliteTable(
  'order_events',
  {
    id: text('id').primaryKey(),
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    status: text('status', { enum: ORDER_STATUSES }).notNull(),
    actor: text('actor', { enum: ['user', 'system', 'simulator', 'admin'] }).notNull(),
    note: text('note'),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [
    // A status is entered at most once per order: duplicate simulator events are impossible.
    uniqueIndex('order_events_order_status_uq').on(t.orderId, t.status),
    index('order_events_order_created_idx').on(t.orderId, t.createdAt),
  ],
);

export const conversations = sqliteTable(
  'conversations',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    /** Server-owned agent state: pending confirmation, high-value acknowledgements. */
    stateJson: text('state_json').notNull().default('{}'),
    createdAt: integer('created_at').notNull().default(now),
    updatedAt: integer('updated_at').notNull().default(now),
  },
  (t) => [index('conversations_user_updated_idx').on(t.userId, t.updatedAt)],
);

export const conversationMessages = sqliteTable(
  'conversation_messages',
  {
    id: text('id').primaryKey(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['user', 'assistant'] }).notNull(),
    /** Plain text shown in the UI. */
    content: text('content').notNull(),
    /** Model-facing messages for this turn (assistant tool calls and tool results), JSON. */
    modelMessagesJson: text('model_messages_json'),
    /** Readable tool trace for the UI (no tokens or secrets), JSON. */
    toolTraceJson: text('tool_trace_json'),
    /** Order preview attached to this message, if any, JSON. */
    previewJson: text('preview_json'),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [index('conversation_messages_conv_idx').on(t.conversationId, t.createdAt)],
);

/**
 * Group orders: a host opens a shared basket for one restaurant and sends the link to friends.
 * Friends add dishes under their own name; the host moves the basket into their own cart and
 * checks out through the normal preview → confirm flow, so every guardrail still applies.
 */
export const groupOrders = sqliteTable(
  'group_orders',
  {
    id: text('id').primaryKey(),
    hostUserId: text('host_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    restaurantId: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id),
    /** Unguessable code that forms the share link. */
    shareCode: text('share_code').notNull(),
    /** open = friends can add · locked = host is checking out, no more changes. */
    status: text('status', { enum: ['open', 'locked'] }).notNull().default('open'),
    expiresAt: integer('expires_at').notNull(),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [uniqueIndex('group_orders_code_uq').on(t.shareCode), index('group_orders_host_idx').on(t.hostUserId)],
);

export const groupOrderItems = sqliteTable(
  'group_order_items',
  {
    id: text('id').primaryKey(),
    groupId: text('group_id')
      .notNull()
      .references(() => groupOrders.id, { onDelete: 'cascade' }),
    participantName: text('participant_name').notNull(),
    /** Set when a signed-in Twiggy user added the item. */
    participantUserId: text('participant_user_id').references(() => users.id, { onDelete: 'set null' }),
    /** SHA-256 of the guest's participant key; lets a guest remove only their own items. */
    participantKeyHash: text('participant_key_hash'),
    dishId: text('dish_id')
      .notNull()
      .references(() => dishes.id),
    quantity: integer('quantity').notNull(),
    addedAt: integer('added_at').notNull().default(now),
  },
  (t) => [
    index('group_order_items_group_idx').on(t.groupId),
    check('group_order_items_qty_ck', sql`${t.quantity} > 0`),
  ],
);

/**
 * Delivery tracking for one order (simulated rider). The rider's position is computed from the
 * order's OUT_FOR_DELIVERY time and the stored road route, so this row holds only what must not
 * change mid-delivery (destination snapshot, route) plus a throttled copy of the last position.
 */
export const deliveryTracking = sqliteTable('delivery_tracking', {
  orderId: text('order_id')
    .primaryKey()
    .references(() => orders.id, { onDelete: 'cascade' }),
  destLat: real('dest_lat'),
  destLng: real('dest_lng'),
  /** 'saved_coordinates' when usable; otherwise why there is no destination. */
  destSource: text('dest_source').notNull(),
  /** JSON [lng, lat][] road geometry, or null when routing has not succeeded. */
  routeJson: text('route_json'),
  routeSource: text('route_source', { enum: ['osrm', 'unavailable'] }).notNull(),
  routeDistanceM: integer('route_distance_m'),
  routeError: text('route_error'),
  routeAttemptedAt: integer('route_attempted_at'),
  lastLat: real('last_lat'),
  lastLng: real('last_lng'),
  lastProgress: real('last_progress'),
  lastUpdateAt: integer('last_update_at'),
  createdAt: integer('created_at').notNull().default(now),
  updatedAt: integer('updated_at').notNull().default(now),
});

/**
 * Safety refusals (allergen, diet, budget, confirmation, high-value...) from every channel, for the
 * admin guardrail monitor. One row per refused call; written by services/guardrailLog.service.ts.
 */
export const guardrailEvents = sqliteTable(
  'guardrail_events',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    code: text('code').notNull(),
    /** genie = Genie chat, mcp = an external MCP client, web = the website's REST calls. */
    channel: text('channel', { enum: ['genie', 'mcp', 'web'] }).notNull(),
    tool: text('tool'),
    message: text('message').notNull(),
    detailsJson: text('details_json'),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [index('guardrail_events_created_idx').on(t.createdAt), index('guardrail_events_code_idx').on(t.code, t.createdAt)],
);

// ---------------------------------------------------------------------------
// Saved delivery addresses and simulated payments
// ---------------------------------------------------------------------------

export const ADDRESS_LABELS = ['home', 'work', 'other'] as const;

export const userAddresses = sqliteTable(
  'user_addresses',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    label: text('label', { enum: ADDRESS_LABELS }).notNull(),
    recipientName: text('recipient_name').notNull(),
    phone: text('phone'),
    addressLine: text('address_line').notNull(),
    city: text('city').notNull(),
    lat: real('lat'),
    lng: real('lng'),
    instructions: text('instructions'),
    createdAt: integer('created_at').notNull().default(now),
    updatedAt: integer('updated_at').notNull().default(now),
  },
  (t) => [index('user_addresses_user_idx').on(t.userId, t.updatedAt)],
);

/** Demo payment methods only: Twiggy never connects to a real payment system. */
export const PAYMENT_METHODS = ['upi_demo', 'card_demo', 'cod_demo'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
/**
 * SIMULATED_SUCCESS: UPI/Card demo, nothing was charged.
 * PAYMENT_DUE: Cash on Delivery demo; the app collects nothing.
 * REFUNDED_SIMULATION: a simulated payment whose order was cancelled.
 * CANCELLED: a Cash on Delivery order that was cancelled, so nothing is due any more.
 * A failed simulation is never stored: its transaction rolls back with the order.
 */
export const PAYMENT_STATUSES = ['SIMULATED_SUCCESS', 'PAYMENT_DUE', 'REFUNDED_SIMULATION', 'CANCELLED'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const payments = sqliteTable(
  'payments',
  {
    id: text('id').primaryKey(),
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    method: text('method', { enum: PAYMENT_METHODS }).notNull(),
    /** Integer paise. */
    amountPaise: integer('amount_paise').notNull(),
    currency: text('currency').notNull().default('INR'),
    status: text('status', { enum: PAYMENT_STATUSES }).notNull(),
    /** Always true: every payment in Twiggy is a simulation. Kept explicit for reports. */
    isSimulated: integer('is_simulated', { mode: 'boolean' }).notNull().default(true),
    /** 'web' checkout, 'mcp' / 'genie' placement. */
    channel: text('channel').notNull(),
    /** Client-generated key for web checkout retries; one result per (user, key). */
    idempotencyKey: text('idempotency_key'),
    createdAt: integer('created_at').notNull().default(now),
    updatedAt: integer('updated_at').notNull().default(now),
  },
  (t) => [
    uniqueIndex('payments_order_uq').on(t.orderId),
    uniqueIndex('payments_user_idem_uq').on(t.userId, t.idempotencyKey),
    index('payments_status_idx').on(t.status, t.createdAt),
    index('payments_method_idx').on(t.method, t.createdAt),
  ],
);
