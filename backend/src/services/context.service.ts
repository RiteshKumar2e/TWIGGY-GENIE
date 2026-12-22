import { eq } from 'drizzle-orm';
import { db, schema } from '../db/client.js';
import type { Diet } from '../db/schema.js';
import { env } from '../config/env.js';
import { parseJsonArray } from '../lib/ids.js';
import { resolvePolicy, type SafetyPolicy, type DishSafetyFacts } from '../domain/guardrails.js';
import { resolveDeliveryPoint, isWithinOpenHours, type DeliveryPoint } from '../domain/eta.js';
import { getProfile, type ProfileView } from './user.service.js';

export type RestaurantRow = typeof schema.restaurants.$inferSelect;
export type DishRow = typeof schema.dishes.$inferSelect;
export type CartRow = typeof schema.carts.$inferSelect;

export interface UserContext {
  profile: ProfileView;
  deliveryPoint: DeliveryPoint | null;
}

export async function loadUserContext(userId: string): Promise<UserContext> {
  const profile = await getProfile(userId);
  return { profile, deliveryPoint: resolveDeliveryPoint(profile) };
}

/** Effective policy = profile + (optional) cart-scoped and request-scoped tightening. */
export function policyFor(
  profile: ProfileView,
  cart?: Pick<CartRow, 'dietOverride' | 'extraAllergensJson' | 'maxTotal'> | null,
  request?: { diet?: Diet; avoidAllergens?: string[]; maxTotal?: number },
): SafetyPolicy {
  const cartPolicy = resolvePolicy(
    { diet: profile.diet, allergens: profile.allergens, defaultBudget: profile.defaultBudget },
    {
      dietOverride: cart?.dietOverride ?? null,
      extraAllergens: parseJsonArray(cart?.extraAllergensJson) ?? [],
      maxTotal: cart?.maxTotal ?? null,
    },
  );
  if (!request) return cartPolicy;
  return resolvePolicy(
    { diet: cartPolicy.diet, allergens: cartPolicy.allergens, defaultBudget: cartPolicy.budgetLimit },
    { dietOverride: request.diet ?? null, extraAllergens: request.avoidAllergens ?? [], maxTotal: request.maxTotal ?? null },
  );
}

export const dishFacts = (d: DishRow): DishSafetyFacts => ({
  id: d.id,
  name: d.name,
  vegType: d.vegType,
  jainFriendly: d.jainFriendly,
  allergens: parseJsonArray(d.allergensJson),
});

export interface Availability {
  open: boolean;
  reason?: string;
}

/**
 * The dataset's `is_open` flag is authoritative (README: "Restaurants with is_open: false
 * must not take orders"). A restaurant outside its IST opening hours (including overnight windows
 * such as 18:00-02:00) is closed too. This is always on: an env switch for it was left set to
 * false on the deployment once, and a dinner-only restaurant took orders at 2 pm.
 */
export function availability(r: Pick<RestaurantRow, 'isOpen' | 'isActive' | 'openHours' | 'name'>, at = new Date()): Availability {
  if (!r.isActive) return { open: false, reason: `${r.name} is currently unavailable.` };
  if (!r.isOpen) return { open: false, reason: `${r.name} is closed and is not accepting orders.` };
  if (isWithinOpenHours(r.openHours, at) === false) {
    return { open: false, reason: `${r.name} is outside its opening hours (${r.openHours} IST).` };
  }
  return { open: true };
}

export function deliverable(r: Pick<RestaurantRow, 'city' | 'name'>, profile: ProfileView): Availability {
  if (!profile.city) return { open: false, reason: 'Set a delivery city on your profile before ordering.' };
  if (r.city.toLowerCase() !== profile.city.toLowerCase()) {
    return { open: false, reason: `${r.name} is in ${r.city} and does not deliver to ${profile.city}.` };
  }
  return { open: true };
}

export async function getRestaurant(id: string): Promise<RestaurantRow | undefined> {
  return db.select().from(schema.restaurants).where(eq(schema.restaurants.id, id)).get();
}
