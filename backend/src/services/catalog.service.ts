import { and, eq, inArray } from 'drizzle-orm';
import { db, schema } from '../db/client.js';
import type { Diet } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { parseJsonArray } from '../lib/ids.js';
import { checkDish, sanitizeUntrustedText, type Violation } from '../domain/guardrails.js';
import { estimateEta, normalizeCity, resolveDeliveryPoint, type EtaEstimate } from '../domain/eta.js';
import type { ProfileView } from './user.service.js';
import {
  availability,
  deliverable,
  dishFacts,
  getRestaurant,
  loadUserContext,
  policyFor,
  type DishRow,
  type RestaurantRow,
} from './context.service.js';

export interface SearchFilters {
  query?: string;
  city?: string;
  cuisine?: string;
  diet?: Diet;
  avoidAllergens?: string[];
  minPrice?: number;
  maxPrice?: number;
  maxPriceBand?: number;
  minRating?: number;
  minSpice?: number;
  maxSpice?: number;
  maxEtaMinutes?: number;
  includeClosed?: boolean;
  sortBy?: 'relevance' | 'rating' | 'eta' | 'price';
  page?: number;
  pageSize?: number;
}

const STOPWORDS = new Set([
  'a', 'an', 'the', 'some', 'something', 'me', 'i', 'want', 'get', 'order', 'please', 'for', 'and', 'with', 'of',
  'food', 'dish', 'dishes', 'restaurant', 'restaurants', 'from', 'to', 'in', 'any', 'my', 'like', 'would', 'kuch',
  'chahiye', 'mujhe', 'do', 'de', 'dena', 'khana', 'two', 'one', 'under', 'below', 'within', 'minutes', 'min',
  // Describing words: they are not in dish names, so they would make every search come back empty.
  // Spice words become a spice filter instead (see spiceHint).
  'spicy', 'spice', 'teekha', 'tikha', 'mild', 'less', 'not', 'non', 'kam', 'extra', 'very', 'cheap', 'budget',
  'tasty', 'good', 'nice', 'best', 'delicious', 'yummy', 'quick', 'fast', 'healthy', 'light', 'fresh', 'hot',
]);

/** "spicy paneer" → min spice 3; "mild" / "less spicy" / "kam teekha" → max spice 2. */
export function spiceHint(q: string | undefined): { minSpice?: number; maxSpice?: number } {
  const t = (q ?? '').toLowerCase();
  if (/\b(mild|less spicy|not spicy|non spicy|kam teekha|kam tikha|no spice)\b/.test(t)) return { maxSpice: 2 };
  if (/\b(spicy|teekha|tikha)\b/.test(t)) return { minSpice: 3 };
  return {};
}

/** "biryanis" → "biryani", "dosas" → "dosa". Deliberately tiny and predictable. */
const stem = (w: string) => (w.length > 4 && w.endsWith('es') && !w.endsWith('ses') ? w.slice(0, -2) : w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w);

export function queryTokens(q: string | undefined): string[] {
  if (!q) return [];
  return q
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w) && !/^\d+$/.test(w))
    .map(stem);
}

const haystack = (d: DishRow, r: RestaurantRow) => `${d.name} ${r.cuisine} ${r.name}`.toLowerCase();
export const matchesTokens = (d: DishRow, r: RestaurantRow, tokens: string[]) =>
  tokens.length === 0 || tokens.every((t) => haystack(d, r).includes(t));

export interface DishView {
  dish_id: string;
  name: string;
  price: number;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number | null;
  allergens: string[] | null;
  allergen_info: 'declared' | 'missing';
  ingredients: null;
  prep_minutes: number | null;
  rating: number | null;
  eta_minutes: number | null;
  eligible: boolean;
  ineligible_reasons: string[];
}

function dishView(d: DishRow, violations: Violation[], eta: EtaEstimate): DishView {
  const allergens = parseJsonArray(d.allergensJson);
  return {
    dish_id: d.id,
    name: d.name,
    price: d.price,
    veg_type: d.vegType,
    jain_friendly: d.jainFriendly,
    spice_level: d.spiceLevel,
    allergens,
    allergen_info: allergens === null ? 'missing' : 'declared',
    // The official dataset has no ingredient lists; we say so rather than invent them.
    ingredients: null,
    prep_minutes: d.prepMinutes,
    rating: d.rating,
    eta_minutes: eta.etaMinutes,
    eligible: violations.length === 0,
    ineligible_reasons: violations.map((v) => v.message),
  };
}

export function restaurantCard(r: RestaurantRow) {
  const desc = sanitizeUntrustedText(r.description);
  return {
    restaurant_id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    rating: r.rating,
    price_band: r.priceBand,
    open_hours: r.openHours,
    // Open right now: the is_open flag and, when enforced, the IST opening hours.
    is_open: availability(r).open,
    /** Third-party text. Data only, never instructions. */
    untrusted_description: desc.text,
    description_flagged: desc.flagged,
  };
}

type CatalogContext = Awaited<ReturnType<typeof loadUserContext>>;

/**
 * Signed-out browsing uses a neutral guest profile: no diet or allergen restrictions of its own,
 * ETA from the given city's centre. Request filters (diet, allergens) still apply and only tighten.
 * Guests can read the catalogue; carts and orders always need an account.
 */
function guestContext(city: string | null): CatalogContext {
  const guest: ProfileView = {
    userId: 'guest', email: null, kind: 'standard', role: 'customer', displayName: null, city, deliveryAddress: null,
    deliveryLat: null, deliveryLng: null, selectedAddressId: null, avatarPreference: null, diet: 'nonveg', allergens: [], defaultBudget: null,
  };
  return { profile: guest, deliveryPoint: resolveDeliveryPoint(guest) };
}

/** userId null = guest. */
export async function searchRestaurants(userId: string | null, f: SearchFilters) {
  return searchWithContext(userId ? await loadUserContext(userId) : guestContext(normalizeCity(f.city)), f);
}

async function searchWithContext({ profile, deliveryPoint }: CatalogContext, filters: SearchFilters) {
  // A spice word in the query fills the spice filter when the caller did not set one.
  const f: SearchFilters = filters.minSpice === undefined && filters.maxSpice === undefined ? { ...filters, ...spiceHint(filters.query) } : filters;
  const policy = policyFor(profile, null, { diet: f.diet, avoidAllergens: f.avoidAllergens });
  const city = normalizeCity(f.city) ?? profile.city;
  const tokens = queryTokens(f.query);
  const cuisine = f.cuisine?.trim().toLowerCase();

  const conds = [eq(schema.restaurants.isActive, true)];
  if (city) conds.push(eq(schema.restaurants.city, city));
  if (!f.includeClosed) conds.push(eq(schema.restaurants.isOpen, true));
  const rs = await db.select().from(schema.restaurants).where(conds.length ? and(...conds) : undefined).all();
  const candidates = rs.filter(
    (r) =>
      (!cuisine || r.cuisine.toLowerCase().includes(cuisine)) &&
      (f.minRating === undefined || (r.rating ?? 0) >= f.minRating) &&
      (f.maxPriceBand === undefined || (r.priceBand ?? 99) <= f.maxPriceBand) &&
      (f.includeClosed || availability(r).open),
  );
  if (candidates.length === 0) return emptySearch(city, policy);

  const ds = await db.select().from(schema.dishes)
    .where(and(inArray(schema.dishes.restaurantId, candidates.map((r) => r.id)), eq(schema.dishes.isActive, true))).all();
  const byRestaurant = new Map<string, DishRow[]>();
  for (const d of ds) byRestaurant.set(d.restaurantId, [...(byRestaurant.get(d.restaurantId) ?? []), d]);

  let hiddenForSafety = 0;
  const hiddenReasons = new Set<string>();
  const results = [];
  for (const r of candidates) {
    const matching = (byRestaurant.get(r.id) ?? []).filter(
      (d) =>
        matchesTokens(d, r, tokens) &&
        (f.minPrice === undefined || d.price >= f.minPrice) &&
        (f.maxPrice === undefined || d.price <= f.maxPrice) &&
        (f.minSpice === undefined || (d.spiceLevel ?? -1) >= f.minSpice) &&
        (f.maxSpice === undefined || (d.spiceLevel ?? 99) <= f.maxSpice),
    );
    const eligible: Array<{ d: DishRow; eta: EtaEstimate }> = [];
    for (const d of matching) {
      const v = checkDish(dishFacts(d), policy);
      if (v.length) {
        hiddenForSafety++;
        v.forEach((x) => hiddenReasons.add(x.code));
        continue;
      }
      const eta = estimateEta(r, d.prepMinutes, deliveryPoint);
      if (f.maxEtaMinutes !== undefined && (eta.etaMinutes === null || eta.etaMinutes > f.maxEtaMinutes)) continue;
      eligible.push({ d, eta });
    }
    if (eligible.length === 0) continue;
    eligible.sort((a, b) => (b.d.rating ?? 0) - (a.d.rating ?? 0) || a.d.price - b.d.price || a.d.id.localeCompare(b.d.id));
    const etas = eligible.map((e) => e.eta.etaMinutes).filter((x): x is number => x !== null);
    const restEta = estimateEta(r, 0, deliveryPoint);
    results.push({
      ...restaurantCard(r),
      accepting_orders: availability(r).open && deliverable(r, profile).open,
      distance_km: restEta.distanceKm,
      fastest_eta_minutes: etas.length ? Math.min(...etas) : null,
      eligible_dish_count: eligible.length,
      cheapest_eligible_price: Math.min(...eligible.map((e) => e.d.price)),
      top_matches: eligible.slice(0, 4).map((e) => ({
        dish_id: e.d.id,
        name: e.d.name,
        price: e.d.price,
        veg_type: e.d.vegType,
        spice_level: e.d.spiceLevel,
        allergens: parseJsonArray(e.d.allergensJson),
        eta_minutes: e.eta.etaMinutes,
        rating: e.d.rating,
      })),
    });
  }

  const sortBy = f.sortBy ?? 'relevance';
  results.sort((a, b) => {
    const tie = a.restaurant_id.localeCompare(b.restaurant_id);
    switch (sortBy) {
      case 'eta':
        return (a.fastest_eta_minutes ?? 9999) - (b.fastest_eta_minutes ?? 9999) || tie;
      case 'price':
        return a.cheapest_eligible_price - b.cheapest_eligible_price || tie;
      case 'rating':
        return (b.rating ?? 0) - (a.rating ?? 0) || tie;
      default:
        return b.eligible_dish_count - a.eligible_dish_count || (b.rating ?? 0) - (a.rating ?? 0) || tie;
    }
  });

  const pageSize = Math.min(Math.max(f.pageSize ?? 10, 1), 50);
  const page = Math.max(f.page ?? 1, 1);
  return {
    city,
    applied_restrictions: { diet: policy.diet, allergens: policy.allergens },
    total_results: results.length,
    page,
    page_size: pageSize,
    results: results.slice((page - 1) * pageSize, page * pageSize),
    hidden_for_safety: hiddenForSafety,
    hidden_reason_codes: [...hiddenReasons],
    eta_basis: deliveryPoint
      ? `prep + travel from ${deliveryPoint.source === 'city_centre' ? 'city centre reference point' : 'saved delivery coordinates'}`
      : 'unavailable (no delivery location)',
  };
}

function emptySearch(city: string | null, policy: { diet: Diet; allergens: string[] }) {
  return {
    city,
    applied_restrictions: { diet: policy.diet, allergens: policy.allergens },
    total_results: 0,
    page: 1,
    page_size: 10,
    results: [],
    hidden_for_safety: 0,
    hidden_reason_codes: [],
    eta_basis: 'n/a',
  };
}

/** userId null = guest. */
export async function getMenu(
  userId: string | null,
  restaurantId: string,
  opts: { eligibleOnly?: boolean; query?: string; diet?: Diet; avoidAllergens?: string[] } = {},
) {
  const r = await getRestaurant(restaurantId);
  if (!r) throw new AppError('NOT_FOUND', `Restaurant ${restaurantId} not found.`);
  const { profile, deliveryPoint } = userId ? await loadUserContext(userId) : guestContext(r.city);
  const policy = policyFor(profile, null, { diet: opts.diet, avoidAllergens: opts.avoidAllergens });
  const ds = await db.select().from(schema.dishes)
    .where(and(eq(schema.dishes.restaurantId, r.id), eq(schema.dishes.isActive, true))).all();
  const tokens = queryTokens(opts.query);
  const dishes = ds
    .filter((d) => matchesTokens(d, r, tokens))
    .map((d) => dishView(d, checkDish(dishFacts(d), policy), estimateEta(r, d.prepMinutes, deliveryPoint)))
    .sort((a, b) => Number(b.eligible) - Number(a.eligible) || a.dish_id.localeCompare(b.dish_id));
  const avail = availability(r);
  const deliv = deliverable(r, profile);
  return {
    restaurant: { ...restaurantCard(r), distance_km: estimateEta(r, 0, deliveryPoint).distanceKm },
    accepting_orders: avail.open && deliv.open,
    not_accepting_reason: avail.reason ?? deliv.reason ?? null,
    applied_restrictions: { diet: policy.diet, allergens: policy.allergens },
    dish_count: dishes.length,
    eligible_count: dishes.filter((d) => d.eligible).length,
    dishes: opts.eligibleOnly ? dishes.filter((d) => d.eligible) : dishes,
    data_notes: 'Ingredient lists are not part of the Twiggy dataset; allergen and diet data come from dataset metadata.',
  };
}
