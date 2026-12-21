export const inr = (n: number | null | undefined) => (n == null ? '—' : `₹${n.toLocaleString('en-IN')}`);

export const DIET_LABEL: Record<string, string> = { veg: 'Vegetarian', nonveg: 'Non-vegetarian', jain: 'Jain', eggetarian: 'Eggetarian' };
export const ALLERGEN_LABEL: Record<string, string> = {
  gluten: 'Gluten', tree_nut: 'Tree nuts', peanut: 'Peanuts', soy: 'Soy', dairy: 'Dairy', egg: 'Egg', shellfish: 'Shellfish',
};
export const allergenLabel = (a: string) => ALLERGEN_LABEL[a] ?? a.replace(/_/g, ' ');
export const ALL_ALLERGENS = Object.keys(ALLERGEN_LABEL);
export const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
export const CUISINES = ['North Indian', 'South Indian', 'Biryani', 'Chinese', 'Street Food', 'Healthy', 'Desserts', 'Seafood'];

export const STATUS_LABEL: Record<string, string> = {
  PLACED: 'Order placed', ACCEPTED: 'Accepted by restaurant', PREPARING: 'Being prepared', OUT_FOR_DELIVERY: 'Out for delivery', DELIVERED: 'Delivered', CANCELLED: 'Cancelled',
};
export const STATUS_FLOW = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;

export const time = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
export const dateTime = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export const TOOL_LABEL: Record<string, string> = {
  search_restaurants: 'Searching restaurants', get_menu: 'Reading menu', add_to_cart: 'Updating cart', view_cart: 'Checking cart',
  preview_order: 'Preparing preview', place_order: 'Placing order', track_order: 'Tracking order', cancel_order: 'Cancelling order',
};
