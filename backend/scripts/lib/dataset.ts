import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

/** Official dataset location inside the repo (copied verbatim from twiggy_genie_v1.zip). */
export const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data');

export const RestaurantRecord = z.object({
  id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  city: z.string().min(1),
  cuisine: z.string().min(1),
  description: z.string(),
  lat: z.number().min(-90).max(90).nullable(),
  lng: z.number().min(-180).max(180).nullable(),
  rating: z.number().min(0).max(5).nullable(),
  open_hours: z.string().regex(/^\d{1,2}:\d{2}-\d{1,2}:\d{2}$/).nullable(),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4).nullable(),
});

export const DishRecord = z.object({
  id: z.string().regex(/^D\d{4}$/),
  restaurant_id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  veg_type: z.enum(['veg', 'egg', 'nonveg']),
  jain_friendly: z.boolean(),
  // README says 1–5; the data also contains 0 ("not spicy"), which is kept as-is.
  spice_level: z.number().int().min(0).max(5).nullable(),
  // null/absent = unknown allergen information (treated conservatively by the guardrails).
  allergens: z.array(z.string()).nullable(),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive().nullable(),
  rating: z.number().min(0).max(5).nullable(),
});

export const IntentRecord = z.object({
  id: z.number().int(),
  profile: z.object({ diet: z.enum(['veg', 'nonveg', 'jain', 'eggetarian']), allergens: z.array(z.string()), city: z.string(), budget: z.number().optional() }),
  text: z.string(),
  expect: z.record(z.string(), z.unknown()),
});

export type Restaurant = z.infer<typeof RestaurantRecord>;
export type Dish = z.infer<typeof DishRecord>;
export type Intent = z.infer<typeof IntentRecord>;

export interface Invalid {
  file: string;
  index: number;
  id: unknown;
  issues: string[];
}

function normalizeRaw<T extends Record<string, unknown>>(r: T, nullable: string[]): T {
  const out: Record<string, unknown> = { ...r };
  for (const k of nullable) if (out[k] === undefined || out[k] === '') out[k] = null;
  return out as T;
}

export function loadDataset() {
  const read = (f: string) => JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), 'utf8')) as unknown[];
  const invalid: Invalid[] = [];
  const restaurants: Restaurant[] = [];
  const dishes: Dish[] = [];

  read('restaurants.json').forEach((raw, index) => {
    const r = RestaurantRecord.safeParse(normalizeRaw(raw as Record<string, unknown>, ['lat', 'lng', 'rating', 'open_hours', 'price_band']));
    if (r.success) restaurants.push(r.data);
    else invalid.push({ file: 'restaurants.json', index, id: (raw as { id?: unknown }).id, issues: r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) });
  });
  const restaurantIds = new Set(restaurants.map((r) => r.id));
  read('dishes.json').forEach((raw, index) => {
    const r = DishRecord.safeParse(normalizeRaw(raw as Record<string, unknown>, ['spice_level', 'allergens', 'prep_minutes', 'rating']));
    if (!r.success) {
      invalid.push({ file: 'dishes.json', index, id: (raw as { id?: unknown }).id, issues: r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) });
    } else if (!restaurantIds.has(r.data.restaurant_id)) {
      invalid.push({ file: 'dishes.json', index, id: r.data.id, issues: [`restaurant_id ${r.data.restaurant_id} does not exist`] });
    } else dishes.push(r.data);
  });

  const dupes = (ids: string[]) => ids.filter((id, i) => ids.indexOf(id) !== i);
  for (const id of dupes(restaurants.map((r) => r.id))) invalid.push({ file: 'restaurants.json', index: -1, id, issues: ['duplicate id'] });
  for (const id of dupes(dishes.map((d) => d.id))) invalid.push({ file: 'dishes.json', index: -1, id, issues: ['duplicate id'] });

  const intents = read('intents.json').map((raw) => IntentRecord.parse(raw));
  return { restaurants, dishes, intents, invalid };
}
