/**
 * Compacts tool results before they reach the model: fewer tokens, and only the fields the
 * agent needs. Untrusted restaurant text is kept in a clearly labelled field.
 */
type Json = Record<string, unknown>;
const arr = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);
const clip = (v: unknown, n = 160) => (typeof v === 'string' && v.length > n ? `${v.slice(0, n)}…` : v);

// Caps keep a turn well inside the provider's tokens-per-minute limit.
const MAX_SEARCH_RESULTS = 6;
const MAX_MATCHES_PER_RESTAURANT = 3;
const MAX_MENU_DISHES = 30;
const MAX_INELIGIBLE_LISTED = 8;

export function compactForModel(tool: string, data: unknown): unknown {
  if (!data || typeof data !== 'object') return data;
  const d = data as Json;
  if (d.ok === false) return d;
  switch (tool) {
    case 'search_restaurants':
      return {
        city: d.city,
        applied_restrictions: d.applied_restrictions,
        total_results: d.total_results,
        hidden_for_safety: d.hidden_for_safety,
        hidden_reason_codes: d.hidden_reason_codes,
        results: arr(d.results).slice(0, MAX_SEARCH_RESULTS).map((r) => ({
          restaurant_id: r.restaurant_id,
          name: r.name,
          cuisine: r.cuisine,
          rating: r.rating,
          accepting_orders: r.accepting_orders,
          fastest_eta_minutes: r.fastest_eta_minutes,
          untrusted_description: clip(r.untrusted_description),
          top_matches: arr(r.top_matches).slice(0, MAX_MATCHES_PER_RESTAURANT).map((m) => ({
            dish_id: m.dish_id, name: m.name, price: m.price, veg: m.veg_type, spice: m.spice_level, allergens: m.allergens, eta: m.eta_minutes,
          })),
        })),
      };
    case 'get_menu':
      return {
        restaurant: { id: (d.restaurant as Json)?.restaurant_id, name: (d.restaurant as Json)?.name, untrusted_description: clip((d.restaurant as Json)?.untrusted_description) },
        accepting_orders: d.accepting_orders,
        not_accepting_reason: d.not_accepting_reason,
        applied_restrictions: d.applied_restrictions,
        // Only dishes the user can order get full detail; the rest are named with the reason.
        dishes: arr(d.dishes).filter((x) => x.eligible).slice(0, MAX_MENU_DISHES).map((x) => ({
          id: x.dish_id, name: x.name, price: x.price, veg: x.veg_type, jain: x.jain_friendly, spice: x.spice_level,
          allergens: x.allergens, eta: x.eta_minutes, rating: x.rating,
        })),
        not_for_this_user: arr(d.dishes).filter((x) => !x.eligible).slice(0, MAX_INELIGIBLE_LISTED).map((x) => ({ name: x.name, why_not: x.ineligible_reasons })),
        not_for_this_user_count: arr(d.dishes).filter((x) => !x.eligible).length,
      };
    case 'add_to_cart':
      return { action: d.action, dish_id: d.dish_id, dish_name: d.dish_name, quantity_in_cart: d.quantity_in_cart, warnings: d.warnings, cart: compactCart(d.cart) };
    case 'view_cart':
      return compactCart(d);
    case 'preview_order':
      return {
        confirmation_id: d.confirmation_id,
        requires_high_value_ack: d.requires_high_value_ack,
        expires_in_seconds: d.expires_in_seconds,
        preview: compactCart(d.preview),
        note: 'The preview card is shown to the user automatically. Summarise it and ask the user to confirm.',
      };
    default:
      return d;
  }
}

function compactCart(c: unknown) {
  if (!c || typeof c !== 'object') return c;
  const v = c as Json;
  return {
    restaurant: v.restaurant ? { id: (v.restaurant as Json).restaurant_id, name: (v.restaurant as Json).name } : null,
    items: arr(v.items).map((i) => ({ dish_id: i.dish_id, name: i.name, qty: i.quantity, unit_price: i.unit_price, line_total: i.line_total, ok: i.ok, issues: i.issues })),
    subtotal: v.subtotal, delivery_fee: v.delivery_fee, platform_fee: v.platform_fee, total: v.total,
    eta_minutes: (v.eta as Json | null)?.etaMinutes ?? null,
    restrictions: v.restrictions, valid: v.valid, issues: v.issues, high_value: v.high_value,
  };
}

/** One-line, human-readable summaries for the tool trace (no ids that matter, no secrets). */
export function summarizeInput(tool: string, args: Json): string {
  const parts = Object.entries(args)
    .filter(([k, v]) => v !== undefined && k !== 'confirmation_id')
    .map(([k, v]) => `${k}=${Array.isArray(v) ? v.join('|') : String(v)}`);
  if (tool === 'place_order') parts.unshift('confirmation=••••');
  return parts.join(', ').slice(0, 160);
}

export function summarizeOutput(tool: string, data: unknown): string {
  const d = (data ?? {}) as Json;
  if (d.ok === false) return `${(d.error as Json)?.code}: ${String((d.error as Json)?.message ?? '').slice(0, 140)}`;
  switch (tool) {
    case 'search_restaurants':
      return `${d.total_results} restaurant(s)${d.hidden_for_safety ? `, ${d.hidden_for_safety} unsafe dish(es) hidden` : ''}`;
    case 'get_menu':
      return `${(d.restaurant as Json)?.name}: ${d.eligible_count}/${d.dish_count} dishes eligible`;
    case 'add_to_cart':
      return `${d.action} ${d.dish_name} (qty ${d.quantity_in_cart}); cart ₹${(d.cart as Json)?.total}`;
    case 'view_cart':
      return `${arr(d.items).length} line(s), total ₹${d.total}${d.valid ? '' : ' (has issues)'}`;
    case 'preview_order':
      return `Preview ₹${(d.preview as Json)?.total}; awaiting confirmation${d.requires_high_value_ack ? ' (high value)' : ''}`;
    case 'place_order':
      return `Order ${d.order_id}: ${d.status}; payment ${(d.payment as Json)?.method ?? 'none'} ${(d.payment as Json)?.status ?? ''}`.trim();
    case 'track_order':
    case 'cancel_order':
      return `Order ${d.order_id}: ${d.status}`;
    default:
      return 'done';
  }
}
