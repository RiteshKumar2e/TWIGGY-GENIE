import 'dotenv/config';
import { z } from 'zod';

/**
 * Environment configuration. Validated once at startup; the process refuses to
 * boot with an invalid configuration instead of failing later at request time.
 */
const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(8080),
  PUBLIC_BASE_URL: z.string().url().optional(),
  /** URL Genie uses to reach this server's own /mcp endpoint (loopback by default). */
  INTERNAL_MCP_URL: z.string().url().optional(),
  CORS_ORIGINS: z.string().default('http://localhost:5173,https://twiggy-genie-henna-eight.vercel.app'),
  TRUST_PROXY: z.coerce.number().int().min(0).default(1),
  /** Redirect plain-HTTP requests to HTTPS (behind a TLS-terminating proxy). Defaults on in production. */
  FORCE_HTTPS: z.enum(['true', 'false']).optional(),

  // Turso is the only supported database. Local files and in-memory DBs are rejected.
  DATABASE_URL: z
    .string()
    .min(1, 'DATABASE_URL is required')
    .refine((u) => /^(libsql|https|wss):\/\//.test(u), {
      message: 'DATABASE_URL must be a hosted Turso URL (libsql://, https:// or wss://). Local SQLite is not supported.',
    }),
  DATABASE_AUTH_TOKEN: z.string().min(1, 'DATABASE_AUTH_TOKEN is required'),

  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_TTL_SECONDS: z.coerce.number().int().positive().default(60 * 60 * 24 * 7),
  BCRYPT_ROUNDS: z.coerce.number().int().min(8).max(15).default(11),
  ADMIN_BOOTSTRAP_EMAIL: z.string().email().optional(),
  ADMIN_BOOTSTRAP_PASSWORD: z.string().min(12).max(128).optional(),
  /** Hackathon demo customer: one-click login on /login. Off unless explicitly enabled. */
  DEMO_LOGIN_ENABLED: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  DEMO_CUSTOMER_EMAIL: z.string().email().default('demo.customer@twiggy-genie.demo'),
  /** Optional: lets the demo account also sign in through the normal form. Never sent to the browser. */
  DEMO_CUSTOMER_PASSWORD: z.string().min(12).max(128).optional(),

  LLM_PROVIDER: z.enum(['groq', 'google']).default('groq'),
  LLM_MODEL: z.string().optional(),
  GROQ_API_KEY: z.string().optional(),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().optional(),
  AGENT_MAX_STEPS: z.coerce.number().int().min(2).max(30).default(12),

  // Commerce rules
  DELIVERY_FEE_INR: z.coerce.number().int().min(0).default(25),
  PLATFORM_FEE_INR: z.coerce.number().int().min(0).default(5),
  /** Tax on the item total in basis points (500 = 5%). 0 = no tax is charged. */
  TAX_RATE_BPS: z.coerce.number().int().min(0).max(5000).default(0),
  HIGH_VALUE_THRESHOLD_INR: z.coerce.number().int().positive().default(2000),
  CONFIRMATION_TTL_SECONDS: z.coerce.number().int().min(30).default(600),
  DELIVERY_SPEED_KMPH: z.coerce.number().positive().default(40),
  ROAD_DISTANCE_FACTOR: z.coerce.number().min(1).default(1.3),
  MAX_ITEM_QUANTITY: z.coerce.number().int().positive().default(20),

  // Order simulator
  SIMULATOR_ENABLED: bool.default(true),
  /**
   * Check each restaurant's IST opening hours. Off by default: restaurants take orders at any
   * time. Restaurants marked is_open: false in the dataset stay closed either way.
   */
  ENFORCE_OPEN_HOURS: bool.default(false),
  SIMULATOR_STEP_SECONDS: z.coerce.number().int().min(1).default(45),
  SIMULATOR_TICK_SECONDS: z.coerce.number().int().min(1).default(5),
  // Delivery tracking (simulated rider). The ride's duration comes from the order's road distance and
  // a realistic average urban speed (domain/rideTiming.ts), clamped to [MIN, MAX]. The rider's position
  // is a pure function of time along the road route, so it is the same on every instance.
  DELIVERY_RIDE_SPEED_KMPH: z.coerce.number().min(5).max(60).default(40),
  DELIVERY_LEG_MIN_SECONDS: z.coerce.number().int().min(10).max(3600).default(120),
  DELIVERY_LEG_MAX_SECONDS: z.coerce.number().int().min(10).max(7200).default(2700),
  // DEMO OVERRIDE: when set, every ride lasts exactly this long regardless of distance (the old
  // behaviour). Leave unset for realistic, distance-based rides.
  DELIVERY_LEG_SECONDS: z.coerce.number().int().min(10).max(3600).optional(),
  // Doorstep hand-over after the ride (the rider walks to the door, the customer comes out and takes
  // the order; see domain/handover.ts). The order becomes DELIVERED only when it ends. 0 = on arrival.
  HANDOVER_SECONDS: z.coerce.number().int().min(0).max(600).default(36),
  // Restaurant pickup at the start of OUT_FOR_DELIVERY (the rider walks in, collects the bag, loads
  // the box and gets on; see domain/pickup.ts). The ride starts when it ends. 0 = ride at once.
  PICKUP_SECONDS: z.coerce.number().int().min(0).max(600).default(30),
  // OSRM-compatible routing server. The public demo server is fine for light use; set your own for load.
  ROUTING_BASE_URL: z.string().url().default('https://router.project-osrm.org'),
  ROUTING_TIMEOUT_MS: z.coerce.number().int().min(500).max(20000).default(6000),
  // A saved delivery point further than this from the restaurant is treated as invalid for tracking.
  TRACKING_MAX_ROUTE_KM: z.coerce.number().positive().default(40),

  // Rate limits (per IP per minute unless stated)
  RATE_LIMIT_API_PER_MIN: z.coerce.number().int().positive().default(240),
  RATE_LIMIT_AUTH_PER_MIN: z.coerce.number().int().positive().default(20),
  RATE_LIMIT_EVAL_TOKEN_PER_MIN: z.coerce.number().int().positive().default(60),
  RATE_LIMIT_MCP_PER_MIN: z.coerce.number().int().positive().default(300),
  RATE_LIMIT_GENIE_PER_MIN: z.coerce.number().int().positive().default(30),

  /** Deadline for each request to Turso (ms); 0 = none. A hung request fails instead of blocking for minutes. */
  DB_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(0).max(600_000).default(15_000),

  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
}).refine((e) => e.DELIVERY_LEG_MIN_SECONDS <= e.DELIVERY_LEG_MAX_SECONDS, {
  message: 'DELIVERY_LEG_MIN_SECONDS must not exceed DELIVERY_LEG_MAX_SECONDS',
  path: ['DELIVERY_LEG_MIN_SECONDS'],
});

export type Env = z.infer<typeof EnvSchema>;

function loadEnv(): Env {
  // Empty values (KEY=) mean "not set", so optional settings fall back to their defaults.
  const raw = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined && v.trim() !== ''));
  const parsed = EnvSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    // Never print values: only names and reasons.
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return parsed.data;
}

export const env: Env = loadEnv();
export const isProd = env.NODE_ENV === 'production';

/** Whether restaurant opening hours limit ordering (ENFORCE_OPEN_HOURS, default false). */
export const openHoursEnforced = env.ENFORCE_OPEN_HOURS;
export const forceHttps = env.FORCE_HTTPS ? env.FORCE_HTTPS === 'true' : isProd;
