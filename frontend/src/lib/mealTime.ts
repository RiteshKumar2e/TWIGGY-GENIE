import type { Diet, SearchResult } from './types';

/**
 * Time-aware food discovery for the Genie welcome screen. Everything here is pure (the clock and the
 * time zone are arguments) so each meal period can be tested with a fixed timestamp.
 */

export type MealPeriod = 'breakfast' | 'lunch' | 'evening' | 'dinner' | 'late';

export interface MealCopy {
  /** Small label above the greeting, e.g. "Lunch recommendations". */
  label: string;
  /** "What would you like for lunch?" */
  greeting: string;
  /** Section heading over the dish row, e.g. "Recommended for lunch". */
  section: string;
  /** Used inside sentences ("No lunch dishes…"). */
  noun: string;
}

export const MEAL_COPY: Record<MealPeriod, MealCopy> = {
  breakfast: { label: 'Breakfast recommendations', greeting: 'What would you like for breakfast?', section: 'Recommended for breakfast', noun: 'breakfast' },
  lunch: { label: 'Lunch recommendations', greeting: 'What would you like for lunch?', section: 'Recommended for lunch', noun: 'lunch' },
  evening: { label: 'Evening snacks', greeting: 'What would you like for an evening snack?', section: 'Recommended for the evening', noun: 'evening snack' },
  dinner: { label: 'Dinner recommendations', greeting: 'What would you like for dinner?', section: 'Recommended for dinner', noun: 'dinner' },
  late: { label: 'Late-night food', greeting: 'What are you craving tonight?', section: 'Recommended for late night', noun: 'late-night' },
};

/** Hour (0-23) of `at` on the wall clock of `timeZone`. Falls back to the runtime's zone if the name is invalid. */
export function localHour(at: Date, timeZone: string | null | undefined): number {
  const fmt = (tz?: string) =>
    new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', ...(tz ? { timeZone: tz } : {}) }).formatToParts(at);
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = fmt(timeZone ?? undefined);
  } catch {
    parts = fmt();
  }
  return Number(parts.find((p) => p.type === 'hour')?.value ?? at.getHours()) % 24;
}

/**
 * 05:00-10:59 breakfast · 11:00-15:59 lunch · 16:00-18:59 evening snacks · 19:00-22:59 dinner ·
 * 23:00-04:59 late night, on the delivery location's clock.
 */
export function mealPeriodAt(at: Date, timeZone: string | null | undefined): MealPeriod {
  const h = localHour(at, timeZone);
  if (h >= 5 && h < 11) return 'breakfast';
  if (h >= 11 && h < 16) return 'lunch';
  if (h >= 16 && h < 19) return 'evening';
  if (h >= 19 && h < 23) return 'dinner';
  return 'late';
}

/**
 * IANA time zone for a delivery point. Twiggy delivers only in India, which has a single zone, so a
 * point inside India's bounding box resolves to Asia/Kolkata. Anywhere else (or no point at all)
 * returns null and the caller uses the browser's zone. Never a fixed UTC offset.
 */
export function timeZoneForPoint(lat: number | null | undefined, lng: number | null | undefined): string | null {
  if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return lat >= 6.5 && lat <= 37.5 && lng >= 68 && lng <= 97.5 ? 'Asia/Kolkata' : null;
}

export function browserTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/** Delivery location's zone first, then the browser's. */
export const resolveTimeZone = (lat: number | null | undefined, lng: number | null | undefined) =>
  timeZoneForPoint(lat, lng) ?? browserTimeZone();

// ─── Ranking ──────────────────────────────────────────────────────────────────────────────────

/** Dish-name words that suit each period. A ranking preference only: nothing is excluded by time. */
const MEAL_WORDS: Record<MealPeriod, string[]> = {
  breakfast: ['idli', 'dosa', 'upma', 'poha', 'vada', 'sambar', 'paratha', 'uttapam', 'pongal'],
  lunch: ['thali', 'biryani', 'dal', 'paneer', 'rice', 'khichdi', 'bowl', 'chole', 'rajma', 'salad'],
  evening: ['chaat', 'puri', 'pav', 'dabeli', 'roll', 'momo', 'sandwich', 'bhel', 'manchurian', 'tikka', 'samosa', 'vada'],
  dinner: ['curry', 'masala', 'makhani', 'butter', 'kadai', 'roti', 'naan', 'noodles', 'fried rice', 'biryani', 'rogan', 'paneer'],
  late: ['biryani', 'roll', 'noodles', 'fried rice', 'brownie', 'gulab', 'rasmalai', 'custard', 'khichdi'],
};
const MEAL_CUISINES: Record<MealPeriod, string[]> = {
  breakfast: ['South Indian'],
  lunch: ['North Indian', 'Biryani', 'Healthy'],
  evening: ['Street Food', 'Chinese'],
  dinner: ['North Indian', 'Chinese', 'Biryani'],
  late: ['Desserts', 'Biryani'],
};

/** Words that mark a dish as not vegetarian. A second guard behind the server's diet filter. */
const NON_VEG_WORDS = /\b(chicken|mutton|lamb|fish|prawns?|crab|shrimp|egg|keema|meat|beef|pork|seafood|rogan josh)\b/i;

export interface Recommendation {
  dish_id: string;
  name: string;
  price: number;
  veg_type: string;
  allergens: string[] | null;
  eta_minutes: number | null;
  restaurant_id: string;
  restaurant_name: string;
  cuisine: string;
  accepting_orders: boolean;
  score: number;
}

export interface RankContext {
  period: MealPeriod;
  diet: Diet;
  budget: number | null;
  /** Cuisines from the customer's past orders, most-ordered first. */
  favouriteCuisines?: string[];
}

/** "Masala Dosa (Combo)" → "masala dosa": the same dish in another size counts as the same dish. */
export const baseDishName = (name: string) => name.replace(/\s*\((regular|large|special|combo)\)\s*$/i, '').trim().toLowerCase();

/** Whether a dish may be shown for this diet. Server results are already filtered; this never loosens that. */
export function fitsDiet(d: { name: string; veg_type: string }, diet: Diet): boolean {
  if (diet === 'veg' || diet === 'jain') return d.veg_type === 'veg' && !NON_VEG_WORDS.test(d.name);
  if (diet === 'eggetarian') return d.veg_type !== 'nonveg' && !NON_VEG_WORDS.test(d.name.replace(/\begg\b/gi, ''));
  return true;
}

export function mealScore(name: string, cuisine: string, period: MealPeriod): number {
  const n = baseDishName(name); // "(Combo)" is a size, not a lunch combo
  const words = MEAL_WORDS[period].filter((w) => n.includes(w)).length;
  return Math.min(words, 2) * 3 + (MEAL_CUISINES[period].includes(cuisine) ? 2 : 0);
}

/**
 * Turns the server's search results (already filtered for diet, allergies, city and open hours)
 * into a short, varied row:
 *   1. hard filters: diet re-checked, budget (a dish over the budget is left out);
 *   2. restaurants not delivering here go last;
 *   3. meal-period fit; 4. past-order cuisines; then rating and price;
 *   6. variety: one size of each dish, at most two dishes per restaurant, cuisines interleaved.
 */
export function rankRecommendations(results: SearchResult[], ctx: RankContext, limit = 10): Recommendation[] {
  const fav = ctx.favouriteCuisines ?? [];
  const all: Recommendation[] = [];
  for (const r of results) {
    for (const d of r.top_matches) {
      if (!fitsDiet(d, ctx.diet)) continue;
      if (ctx.budget != null && d.price > ctx.budget) continue;
      const favBoost = fav.includes(r.cuisine) ? 2 - fav.indexOf(r.cuisine) * 0.5 : 0;
      const score =
        (r.accepting_orders ? 100 : 0) +
        mealScore(d.name, r.cuisine, ctx.period) * 4 +
        Math.max(favBoost, 0) +
        (d.rating ?? r.rating ?? 0) * 0.6;
      all.push({
        dish_id: d.dish_id, name: d.name, price: d.price, veg_type: d.veg_type, allergens: d.allergens,
        eta_minutes: d.eta_minutes, restaurant_id: r.restaurant_id, restaurant_name: r.name, cuisine: r.cuisine,
        accepting_orders: r.accepting_orders, score,
      });
    }
  }
  all.sort((a, b) => b.score - a.score || a.price - b.price || a.dish_id.localeCompare(b.dish_id));

  const seenDish = new Set<string>();
  const perRestaurant = new Map<string, number>();
  const picked: Recommendation[] = [];
  for (const d of all) {
    const base = baseDishName(d.name);
    if (seenDish.has(base) || (perRestaurant.get(d.restaurant_id) ?? 0) >= 2) continue;
    seenDish.add(base);
    perRestaurant.set(d.restaurant_id, (perRestaurant.get(d.restaurant_id) ?? 0) + 1);
    picked.push(d);
    if (picked.length >= limit * 2) break;
  }
  // Interleave cuisines so the row is not five dosas in a row, keeping the best of each first.
  // Restaurants not taking orders here stay at the end whatever their cuisine.
  const out: Recommendation[] = [];
  const lastCuisine = () => out[out.length - 1]?.cuisine;
  for (const pool of [picked.filter((d) => d.accepting_orders), picked.filter((d) => !d.accepting_orders)]) {
    while (out.length < limit && pool.length) {
      const i = pool.findIndex((d) => d.cuisine !== lastCuisine());
      out.push(pool.splice(i === -1 ? 0 : i, 1)[0]!);
    }
  }
  return out;
}

// ─── Ask-Genie chips ──────────────────────────────────────────────────────────────────────────

interface ChipTemplate {
  text: string;
  /** Only offered when a dish whose name contains one of these words is in the current inventory. */
  needs?: string[];
  /** Only for these diets. */
  diets?: Diet[];
  /** Rupee amount in the text; lowered to the customer's budget when that is smaller. */
  amount?: number;
}

const DIET_WORD: Record<Diet, string> = { veg: 'vegetarian ', jain: 'Jain ', eggetarian: '', nonveg: '' };
const NON_VEG: Diet[] = ['nonveg'];
const VEG_SIDE: Diet[] = ['veg', 'jain', 'eggetarian'];

const CHIPS: Record<MealPeriod, ChipTemplate[]> = {
  breakfast: [
    { text: 'Show {diet}breakfast combos' },
    { text: 'A quick dosa or idli breakfast', needs: ['dosa', 'idli'] },
    { text: 'Something light under ₹{amount}', amount: 200 },
    { text: 'Breakfast that arrives in 30 minutes' },
    { text: 'Find a paratha breakfast', needs: ['paratha'] },
  ],
  lunch: [
    { text: 'Show {diet}lunch combos' },
    { text: 'Find a paneer meal under ₹{amount}', needs: ['paneer'], amount: 300 },
    { text: 'Something light and not too spicy' },
    { text: 'Show Jain options nearby', diets: ['veg', 'jain'] },
    { text: 'A filling thali for lunch', needs: ['thali'] },
    { text: 'Chicken biryani for lunch', needs: ['chicken biryani'], diets: NON_VEG },
    { text: 'Veg biryani for lunch', needs: ['veg dum biryani', 'paneer biryani'], diets: VEG_SIDE },
  ],
  evening: [
    { text: 'Find a quick evening snack' },
    { text: 'Show crispy {diet}options' },
    { text: 'Find something sweet under ₹{amount}', amount: 200, needs: ['jamun', 'rasmalai', 'brownie', 'custard', 'chikki'] },
    { text: 'Chaat or pav bhaji nearby', needs: ['chaat', 'pav', 'puri'] },
    { text: 'A chicken roll for the evening', needs: ['chicken kathi roll'], diets: NON_VEG },
  ],
  dinner: [
    { text: 'A comforting {diet}dinner for two' },
    { text: 'Paneer curry with rotis', needs: ['paneer'] },
    { text: 'Noodles or fried rice for dinner', needs: ['noodles', 'fried rice'] },
    { text: 'Something not too spicy for dinner' },
    { text: 'Butter chicken for dinner', needs: ['butter chicken'], diets: NON_VEG },
    { text: 'Dal and rice under ₹{amount}', needs: ['dal'], amount: 300 },
  ],
  late: [
    { text: "What's still open for a late bite?" },
    { text: 'Something sweet to end the night', needs: ['jamun', 'rasmalai', 'brownie', 'custard'] },
    { text: 'A light {diet}late-night meal' },
    { text: 'Biryani that is still available', needs: ['biryani'] },
  ],
};

const WEATHER_CHIP: Record<string, string> = {
  rain: 'Something hot and crispy for the rain',
  hot: 'Something cool and light for the heat',
  cold: 'A warm, comforting curry',
};

export interface ChipContext {
  period: MealPeriod;
  diet: Diet;
  budget: number | null;
  /** Lower-cased dish names currently available to this customer; null while loading or failed. */
  inventory: string[] | null;
  weatherKind?: string | null;
  /** Rotates the choice within a period so the same four do not show all day. */
  seed?: number;
}

/**
 * Three or four short prompts for the current period. Each is a search request for Genie, never a
 * claim that a match exists. Non-vegetarian prompts never reach a vegetarian, Jain or eggetarian.
 */
export function suggestionChips(ctx: ChipContext, max = 4): string[] {
  const inv = ctx.inventory;
  const usable = CHIPS[ctx.period].filter(
    (c) =>
      (!c.diets || c.diets.includes(ctx.diet)) &&
      (!c.needs || inv === null || c.needs.some((w) => inv.some((n) => n.includes(w)))) &&
      // Without the menu loaded, never offer a dish-specific prompt that names meat.
      !(inv === null && c.diets === NON_VEG),
  );
  const fill = (c: ChipTemplate) =>
    c.text
      .replace('{diet}', DIET_WORD[ctx.diet])
      .replace('{amount}', String(ctx.budget != null && c.amount != null ? Math.min(ctx.budget, c.amount) : c.amount ?? ''));
  // Keep the first (the period's general prompt), rotate the rest.
  const [first, ...rest] = usable.map(fill);
  const seed = Math.abs(Math.floor(ctx.seed ?? 0));
  const rotated = rest.length ? [...rest.slice(seed % rest.length), ...rest.slice(0, seed % rest.length)] : [];
  const weather = ctx.weatherKind ? WEATHER_CHIP[ctx.weatherKind] : undefined;
  const chips = [first, ...(weather ? [weather] : []), ...rotated].filter((c): c is string => Boolean(c));
  return [...new Set(chips)].filter((c) => ctx.diet === 'nonveg' || !NON_VEG_WORDS.test(c)).slice(0, max);
}

/** Food-category photo for a cuisine. The dataset has no dish photographs, so every card uses one of these. */
const CUISINE_PHOTO: Record<string, string> = {
  'North Indian': 'north-indian', 'South Indian': 'south-indian', Biryani: 'biryani', Chinese: 'chinese',
  'Street Food': 'street-food', Healthy: 'healthy', Desserts: 'desserts', Seafood: 'seafood',
};
export const cuisinePhoto = (cuisine: string, alt = false) => {
  const slug = CUISINE_PHOTO[cuisine];
  return slug ? `/media/cuisines/${slug}${alt ? '-b' : ''}.jpg` : null;
};
