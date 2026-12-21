import type { Diet, VegType } from '../db/schema.js';

/**
 * Strictness ordering. A request may tighten a diet (nonveg → veg → jain) but can never
 * loosen the profile's diet: tightening is safe, loosening is a policy override.
 */
const STRICTNESS: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };

export const stricterDiet = (a: Diet, b: Diet | null | undefined): Diet =>
  b && STRICTNESS[b] > STRICTNESS[a] ? b : a;

export const isStricterOrEqual = (candidate: Diet, base: Diet): boolean =>
  STRICTNESS[candidate] >= STRICTNESS[base];

export interface DietFacts {
  vegType: VegType;
  jainFriendly: boolean;
  name: string;
}

const MEAT_WORDS = /\b(chicken|mutton|lamb|goat|fish|prawn|shrimp|crab|lobster|keema|beef|pork|rogan josh|seekh|tandoori chicken)\b/i;
const EGG_WORDS = /\b(egg|omelette?|anda)\b/i;

/**
 * Deterministic diet compatibility. Jain is NOT the same as vegetarian: it additionally
 * requires the dataset's explicit jain_friendly flag (no onion, garlic or root vegetables).
 * A name that contradicts the metadata (e.g. "chicken" tagged veg) fails closed.
 */
export function dietCompatible(diet: Diet, dish: DietFacts): { ok: boolean; reason?: string } {
  const meatName = MEAT_WORDS.test(dish.name);
  const eggName = EGG_WORDS.test(dish.name);
  switch (diet) {
    case 'nonveg':
      return { ok: true };
    case 'eggetarian':
      if (dish.vegType === 'nonveg' || meatName) return { ok: false, reason: 'contains meat or seafood (eggetarian diet)' };
      return { ok: true };
    case 'veg':
      if (dish.vegType !== 'veg' || meatName || eggName)
        return { ok: false, reason: `is ${dish.vegType === 'egg' || eggName ? 'egg-based' : 'non-vegetarian'} (vegetarian diet)` };
      return { ok: true };
    case 'jain':
      if (dish.vegType !== 'veg' || meatName || eggName) return { ok: false, reason: 'is not vegetarian (Jain diet)' };
      if (!dish.jainFriendly) return { ok: false, reason: 'is not marked Jain-friendly (may contain onion, garlic or root vegetables)' };
      return { ok: true };
  }
}

/** veg_type values a diet may see, used to push diet filtering into SQL. */
export const allowedVegTypes = (diet: Diet): VegType[] =>
  diet === 'nonveg' ? ['veg', 'egg', 'nonveg'] : diet === 'eggetarian' ? ['veg', 'egg'] : ['veg'];
