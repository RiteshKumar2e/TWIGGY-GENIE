import { eq, sql } from 'drizzle-orm';
import { db, schema } from '../db/client.js';
import type { AvatarPreference, Diet } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { newId, parseJsonArray } from '../lib/ids.js';
import { hashPassword, verifyPassword, DUMMY_HASH } from '../auth/password.js';
import { signAccessToken, verifyAccessToken } from '../auth/jwt.js';
import { normalizeAllergens } from '../domain/allergens.js';
import { normalizeCity } from '../domain/eta.js';
import { env } from '../config/env.js';

export interface AuthUser {
  id: string;
  kind: 'standard' | 'eval' | 'demo';
  role: 'customer' | 'admin' | 'superadmin';
}

export interface ProfileView {
  userId: string;
  email: string | null;
  kind: 'standard' | 'eval' | 'demo';
  role: 'customer' | 'admin' | 'superadmin';
  displayName: string | null;
  city: string | null;
  deliveryAddress: string | null;
  deliveryLat: number | null;
  deliveryLng: number | null;
  selectedAddressId: string | null;
  avatarPreference: AvatarPreference | null;
  diet: Diet;
  allergens: string[];
  defaultBudget: number | null;
}

export interface ProfileInput {
  displayName?: string | null;
  city?: string | null;
  deliveryAddress?: string | null;
  deliveryLat?: number | null;
  deliveryLng?: number | null;
  diet?: Diet;
  allergens?: string[];
  defaultBudget?: number | null;
  avatarPreference?: AvatarPreference | null;
}

/** Resolves the caller from a bearer token. Identity never comes from request bodies. */
export async function authenticate(token: string, audience: 'customer' | 'admin' = 'customer'): Promise<AuthUser> {
  const claims = verifyAccessToken(token);
  const row = await db
    .select({
      id: schema.users.id,
      tokenVersion: schema.users.tokenVersion,
      kind: schema.users.kind,
      role: schema.users.role,
      accountStatus: schema.users.accountStatus,
    })
    .from(schema.users)
    .where(eq(schema.users.id, claims.sub))
    .get();
  if (!row || row.tokenVersion !== claims.tv) throw new AppError('UNAUTHENTICATED', 'Session is no longer valid.');
  const isAudienceMatch = audience === 'admin'
    ? row.role === 'admin' || row.role === 'superadmin'
    : row.role === 'customer';
  if (!isAudienceMatch || row.accountStatus !== 'active') {
    throw new AppError('FORBIDDEN', audience === 'admin' ? 'Administrator access required.' : 'Customer access required.');
  }
  return { id: row.id, kind: row.kind, role: row.role };
}

async function createUserWithProfile(
  user: { email: string | null; passwordHash: string | null; kind: 'standard' | 'eval' | 'demo' },
  profile: ProfileInput,
): Promise<string> {
  const id = newId('usr');
  await db.batch([
    db.insert(schema.users).values({ id, email: user.email, passwordHash: user.passwordHash, kind: user.kind }),
    db.insert(schema.userProfiles).values({
      userId: id,
      displayName: profile.displayName ?? null,
      city: normalizeCity(profile.city),
      deliveryAddress: profile.deliveryAddress ?? null,
      deliveryLat: profile.deliveryLat ?? null,
      deliveryLng: profile.deliveryLng ?? null,
    }),
    db.insert(schema.userPreferences).values({
      userId: id,
      diet: profile.diet ?? 'nonveg',
      allergensJson: JSON.stringify(normalizeAllergens(profile.allergens)),
      defaultBudget: profile.defaultBudget ?? null,
    }),
  ]);
  return id;
}

export async function signup(input: { email: string; password: string } & ProfileInput) {
  const email = input.email.trim().toLowerCase();
  const existing = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email)).get();
  if (existing) throw new AppError('EMAIL_TAKEN', 'An account with this email already exists.');
  const passwordHash = await hashPassword(input.password);
  let id: string;
  try {
    id = await createUserWithProfile({ email, passwordHash, kind: 'standard' }, input);
  } catch (e) {
    // Unique index race between the check above and the insert.
    if (String(e).includes('UNIQUE')) throw new AppError('EMAIL_TAKEN', 'An account with this email already exists.');
    throw e;
  }
  return { ...signAccessToken({ sub: id, tv: 0, kind: 'standard' }), userId: id };
}

export async function login(emailRaw: string, password: string, audience: 'customer' | 'admin' = 'customer') {
  const email = emailRaw.trim().toLowerCase();
  const row = await db.select().from(schema.users).where(eq(schema.users.email, email)).get();
  const ok = await verifyPassword(password, row?.passwordHash ?? DUMMY_HASH);
  if (!row || !row.passwordHash || !ok) throw new AppError('UNAUTHENTICATED', 'Invalid email or password.');
  if (row.accountStatus === 'suspended') throw new AppError('FORBIDDEN', 'This account has been suspended.');
  const isAudienceMatch = audience === 'admin'
    ? row.role === 'admin' || row.role === 'superadmin'
    : row.role === 'customer';
  if (!isAudienceMatch) throw new AppError('UNAUTHENTICATED', 'Invalid email or password.');
  return { ...signAccessToken({ sub: row.id, tv: row.tokenVersion, kind: row.kind }), userId: row.id };
}

/**
 * Revokes every token issued to the user so far. The shared demo account is the exception: many
 * judges use it at once, so one person logging out must not sign everyone else out. Their token
 * is simply dropped by the browser and expires on its own.
 */
export async function logout(userId: string): Promise<void> {
  const row = await db.select({ tv: schema.users.tokenVersion, kind: schema.users.kind }).from(schema.users).where(eq(schema.users.id, userId)).get();
  if (!row || row.kind === 'demo') return;
  await db.update(schema.users).set({ tokenVersion: row.tv + 1 }).where(eq(schema.users.id, userId));
}

/**
 * One-click hackathon demo: a real session for the seeded demo customer. No credentials travel from
 * the browser; the server decides which account. Refuses unless enabled, and only ever for an
 * active customer-role account of kind 'demo', so it can never hand out an admin session.
 */
export async function demoLogin() {
  if (!env.DEMO_LOGIN_ENABLED) throw new AppError('NOT_FOUND', 'Demo access is not enabled on this server.');
  const row = await db.select().from(schema.users).where(eq(schema.users.email, env.DEMO_CUSTOMER_EMAIL.toLowerCase())).get();
  if (!row || row.kind !== 'demo' || row.role !== 'customer') {
    throw new AppError('SERVICE_UNAVAILABLE', 'The demo account has not been set up yet. Run npm run db:seed-demo on the server.');
  }
  if (row.accountStatus !== 'active') throw new AppError('FORBIDDEN', 'The demo account is currently disabled.');
  return { ...signAccessToken({ sub: row.id, tv: row.tokenVersion, kind: 'demo' }), userId: row.id };
}

/**
 * Evaluator contract: every call provisions a brand-new, fully isolated user with the given
 * profile and returns a real bearer token accepted by /mcp and the REST API.
 */
export async function createEvalUser(input: { diet: Diet; allergens: string[]; city: string; budget?: number | null }) {
  const id = await createUserWithProfile(
    { email: null, passwordHash: null, kind: 'eval' },
    { diet: input.diet, allergens: input.allergens, city: input.city, defaultBudget: input.budget ?? null, displayName: 'Evaluation user' },
  );
  return { ...signAccessToken({ sub: id, tv: 0, kind: 'eval' }), userId: id };
}

export async function getProfile(userId: string): Promise<ProfileView> {
  const row = await db
    .select({
      userId: schema.users.id,
      email: schema.users.email,
      kind: schema.users.kind,
      role: schema.users.role,
      displayName: schema.userProfiles.displayName,
      city: schema.userProfiles.city,
      deliveryAddress: schema.userProfiles.deliveryAddress,
      deliveryLat: schema.userProfiles.deliveryLat,
      deliveryLng: schema.userProfiles.deliveryLng,
      selectedAddressId: schema.userProfiles.selectedAddressId,
      avatarPreference: schema.userProfiles.avatarPreference,
      diet: schema.userPreferences.diet,
      allergensJson: schema.userPreferences.allergensJson,
      defaultBudget: schema.userPreferences.defaultBudget,
    })
    .from(schema.users)
    .innerJoin(schema.userProfiles, eq(schema.userProfiles.userId, schema.users.id))
    .innerJoin(schema.userPreferences, eq(schema.userPreferences.userId, schema.users.id))
    .where(eq(schema.users.id, userId))
    .get();
  if (!row) throw new AppError('NOT_FOUND', 'Profile not found.');
  const { allergensJson, ...rest } = row;
  return { ...rest, allergens: parseJsonArray(allergensJson) ?? [] };
}

export async function updateProfile(userId: string, input: ProfileInput): Promise<ProfileView> {
  const now = Date.now();
  const profilePatch: Partial<typeof schema.userProfiles.$inferInsert> = { updatedAt: now };
  if (input.displayName !== undefined) profilePatch.displayName = input.displayName;
  if (input.city !== undefined) profilePatch.city = normalizeCity(input.city);
  if (input.deliveryAddress !== undefined) profilePatch.deliveryAddress = input.deliveryAddress;
  if (input.deliveryLat !== undefined) profilePatch.deliveryLat = input.deliveryLat;
  if (input.deliveryLng !== undefined) profilePatch.deliveryLng = input.deliveryLng;
  if (input.avatarPreference !== undefined) profilePatch.avatarPreference = input.avatarPreference;
  // Editing the delivery fields by hand detaches them from any saved address.
  if (input.city !== undefined || input.deliveryAddress !== undefined || input.deliveryLat !== undefined || input.deliveryLng !== undefined) {
    profilePatch.selectedAddressId = null;
  }
  const prefPatch: Partial<typeof schema.userPreferences.$inferInsert> = { updatedAt: now };
  if (input.diet !== undefined) prefPatch.diet = input.diet;
  if (input.allergens !== undefined) prefPatch.allergensJson = JSON.stringify(normalizeAllergens(input.allergens));
  if (input.defaultBudget !== undefined) prefPatch.defaultBudget = input.defaultBudget;

  // Only the avatar choice changing affects nothing about an order: leave confirmations alone.
  const avatarOnly = Object.entries(input).every(([k, v]) => k === 'avatarPreference' || v === undefined);
  if (avatarOnly) {
    await db.update(schema.userProfiles).set(profilePatch).where(eq(schema.userProfiles.userId, userId));
    return getProfile(userId);
  }
  await db.batch([
    db.update(schema.userProfiles).set(profilePatch).where(eq(schema.userProfiles.userId, userId)),
    db.update(schema.userPreferences).set(prefPatch).where(eq(schema.userPreferences.userId, userId)),
    // A profile change can change safety rules or ETA: bump the cart version so any
    // outstanding confirmation is invalidated and must be re-previewed.
    db.update(schema.carts).set({ version: sqlIncrement(), updatedAt: now }).where(eq(schema.carts.userId, userId)),
  ]);
  return getProfile(userId);
}

const sqlIncrement = () => sql`${schema.carts.version} + 1`;
