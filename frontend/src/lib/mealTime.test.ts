import { describe, expect, it } from 'vitest';
import type { SearchResult } from './types';
import { fitsDiet, mealPeriodAt, rankRecommendations, resolveTimeZone, suggestionChips, timeZoneForPoint, type MealPeriod } from './mealTime';

// 2026-06-15 at the given wall-clock time in India (UTC+05:30), built from UTC so the test machine's zone is irrelevant.
const ist = (h: number, m = 0) => new Date(Date.UTC(2026, 5, 15, h, m) - 330 * 60_000);

describe('meal period on the delivery location clock', () => {
  const cases: Array<[number, number, MealPeriod]> = [
    [5, 0, 'breakfast'], [10, 59, 'breakfast'],
    [11, 0, 'lunch'], [15, 59, 'lunch'],
    [16, 0, 'evening'], [18, 59, 'evening'],
    [19, 0, 'dinner'], [22, 59, 'dinner'],
    [23, 0, 'late'], [2, 30, 'late'], [4, 59, 'late'],
  ];
  it.each(cases)('%i:%i in Asia/Kolkata is %s', (h, m, want) => {
    expect(mealPeriodAt(ist(h, m), 'Asia/Kolkata')).toBe(want);
  });

  it('uses the given zone, not a fixed offset', () => {
    const at = new Date(Date.UTC(2026, 5, 15, 8, 0)); // 08:00 UTC
    expect(mealPeriodAt(at, 'Asia/Kolkata')).toBe('lunch'); // 13:30
    expect(mealPeriodAt(at, 'America/New_York')).toBe('late'); // 04:00
    expect(mealPeriodAt(at, 'Europe/London')).toBe('breakfast'); // 09:00
  });

  it('falls back instead of throwing on an unknown zone', () => {
    expect(() => mealPeriodAt(new Date(), 'Not/AZone')).not.toThrow();
  });

  it('maps an Indian delivery point to Asia/Kolkata and anything else to the browser zone', () => {
    expect(timeZoneForPoint(12.97, 77.59)).toBe('Asia/Kolkata');
    expect(timeZoneForPoint(28.61, 77.21)).toBe('Asia/Kolkata');
    expect(timeZoneForPoint(51.5, -0.12)).toBeNull();
    expect(timeZoneForPoint(null, null)).toBeNull();
    expect(resolveTimeZone(null, null)).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });
});

const dish = (id: string, name: string, veg_type: string, price: number, extra: Partial<SearchResult['top_matches'][number]> = {}) =>
  ({ dish_id: id, name, price, veg_type, spice_level: 2, allergens: [], eta_minutes: 30, rating: 4, ...extra });
const restaurant = (id: string, cuisine: string, dishes: ReturnType<typeof dish>[], accepting = true): SearchResult => ({
  restaurant_id: id, name: `R ${id}`, city: 'Bengaluru', cuisine, rating: 4, price_band: 2, open_hours: '08:00-23:00', is_open: true,
  untrusted_description: '', description_flagged: false, accepting_orders: accepting, distance_km: 2, fastest_eta_minutes: 25,
  eligible_dish_count: dishes.length, cheapest_eligible_price: Math.min(...dishes.map((d) => d.price)), top_matches: dishes,
});

const results = [
  restaurant('R1', 'South Indian', [dish('D1', 'Masala Dosa', 'veg', 180), dish('D2', 'Masala Dosa (Large)', 'veg', 240), dish('D3', 'Chettinad Chicken', 'nonveg', 290)]),
  restaurant('R2', 'North Indian', [dish('D4', 'Paneer Butter Masala', 'veg', 320), dish('D5', 'Butter Chicken', 'nonveg', 360), dish('D6', 'Dal Makhani', 'veg', 260)]),
  restaurant('R3', 'Street Food', [dish('D7', 'Pav Bhaji', 'veg', 140), dish('D8', 'Chicken Kathi Roll', 'nonveg', 170), dish('D9', 'Egg Bhurji Roll', 'veg', 150)]),
  restaurant('R4', 'Desserts', [dish('D10', 'Gulab Jamun', 'veg', 120)], false),
];

describe('recommendation ranking', () => {
  it('never returns non-vegetarian dishes in vegetarian or Jain mode, even if mislabelled', () => {
    for (const diet of ['veg', 'jain'] as const) {
      for (const period of ['breakfast', 'lunch', 'evening', 'dinner', 'late'] as const) {
        const out = rankRecommendations(results, { period, diet, budget: null });
        expect(out.length).toBeGreaterThan(0);
        expect(out.every((d) => d.veg_type === 'veg' && !/chicken|egg|fish|mutton/i.test(d.name))).toBe(true);
      }
    }
  });

  it('applies the budget as a hard limit', () => {
    const out = rankRecommendations(results, { period: 'lunch', diet: 'nonveg', budget: 200 });
    expect(out.length).toBeGreaterThan(0);
    expect(out.every((d) => d.price <= 200)).toBe(true);
  });

  it('shows a spread of prices when no budget is set', () => {
    const prices = rankRecommendations(results, { period: 'lunch', diet: 'nonveg', budget: null }).map((d) => d.price);
    expect(Math.max(...prices)).toBeGreaterThan(300);
    expect(Math.min(...prices)).toBeLessThan(200);
  });

  it('ranks by meal period: dosa first at breakfast, pav bhaji ahead at evening', () => {
    expect(rankRecommendations(results, { period: 'breakfast', diet: 'veg', budget: null })[0]?.name).toBe('Masala Dosa');
    const evening = rankRecommendations(results, { period: 'evening', diet: 'veg', budget: null }).map((d) => d.name);
    expect(evening.indexOf('Pav Bhaji')).toBeLessThan(evening.indexOf('Masala Dosa'));
  });

  it('treats "(Combo)" as a size: a dessert combo does not rank as a lunch combo', () => {
    const withCombo = [...results, restaurant('R5', 'Desserts', [dish('D11', 'Rasmalai (Combo)', 'veg', 150)])];
    const lunch = rankRecommendations(withCombo, { period: 'lunch', diet: 'veg', budget: null }).map((d) => d.name);
    expect(lunch.indexOf('Rasmalai (Combo)')).toBeGreaterThan(lunch.indexOf('Dal Makhani'));
  });

  it('keeps one size per dish, at most two per restaurant, and closed restaurants last', () => {
    const out = rankRecommendations(results, { period: 'breakfast', diet: 'nonveg', budget: null });
    expect(out.filter((d) => d.name.startsWith('Masala Dosa'))).toHaveLength(1);
    const counts = new Map<string, number>();
    out.forEach((d) => counts.set(d.restaurant_id, (counts.get(d.restaurant_id) ?? 0) + 1));
    expect(Math.max(...counts.values())).toBeLessThanOrEqual(2);
    expect(out[out.length - 1]?.restaurant_id).toBe('R4');
  });

  it('keeps real ids and prices from the source', () => {
    const out = rankRecommendations(results, { period: 'dinner', diet: 'nonveg', budget: null });
    const butter = out.find((d) => d.dish_id === 'D4');
    expect(butter).toMatchObject({ restaurant_id: 'R2', price: 320, restaurant_name: 'R R2' });
  });

  it('diet check: eggetarian allows egg but not meat', () => {
    expect(fitsDiet({ name: 'Egg Fried Rice', veg_type: 'egg' }, 'eggetarian')).toBe(true);
    expect(fitsDiet({ name: 'Chicken Roll', veg_type: 'nonveg' }, 'eggetarian')).toBe(false);
    expect(fitsDiet({ name: 'Egg Fried Rice', veg_type: 'egg' }, 'veg')).toBe(false);
  });
});

describe('Ask Genie chips', () => {
  const inventory = ['masala dosa', 'paneer butter masala', 'chicken biryani', 'veg dum biryani', 'gulab jamun', 'pav bhaji', 'butter chicken', 'dal makhani'];
  const periods = ['breakfast', 'lunch', 'evening', 'dinner', 'late'] as const;

  it.each(periods)('%s: three or four chips, none mention meat for a vegetarian', (period) => {
    for (const diet of ['veg', 'jain', 'eggetarian'] as const) {
      const chips = suggestionChips({ period, diet, budget: null, inventory });
      expect(chips.length).toBeGreaterThanOrEqual(3);
      expect(chips.length).toBeLessThanOrEqual(4);
      expect(chips.join(' ')).not.toMatch(/chicken|mutton|fish|prawn|egg|meat/i);
    }
  });

  it('differs by period, so the same prompts are not shown all day', () => {
    const sets = periods.map((period) => suggestionChips({ period, diet: 'veg', budget: null, inventory }).join('|'));
    expect(new Set(sets).size).toBe(periods.length);
  });

  it('vegetarian lunch matches the expected style', () => {
    const chips = suggestionChips({ period: 'lunch', diet: 'veg', budget: null, inventory });
    expect(chips[0]).toBe('Show vegetarian lunch combos');
    expect(chips).toContain('Find a paneer meal under ₹300');
  });

  it('lowers amounts to the budget and drops dish prompts the menu cannot back', () => {
    const chips = suggestionChips({ period: 'lunch', diet: 'nonveg', budget: 250, inventory: ['paneer tikka'] }, 10);
    expect(chips).toContain('Find a paneer meal under ₹250');
    expect(chips.some((c) => /chicken biryani/i.test(c))).toBe(false);
  });

  it('never offers meat prompts before the menu has loaded', () => {
    const chips = suggestionChips({ period: 'dinner', diet: 'nonveg', budget: null, inventory: null }, 10);
    expect(chips.join(' ')).not.toMatch(/chicken/i);
  });
});
