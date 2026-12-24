export type AvatarPreference = 'male' | 'female' | 'neutral';
export type Diet = 'veg' | 'nonveg' | 'jain' | 'eggetarian';
export type OrderStatus = 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';

export interface Profile {
  user_id: string;
  email: string | null;
  kind: 'standard' | 'eval' | 'demo';
  role?: 'customer' | 'admin' | 'superadmin';
  name: string | null;
  /** Who comes out of the house on the delivery map; chosen by the customer, never guessed. */
  avatar_preference?: AvatarPreference | null;
  city: string | null;
  delivery_address: string | null;
  delivery_lat: number | null;
  delivery_lng: number | null;
  diet: Diet;
  allergens: string[];
  budget: number | null;
}

export interface RestaurantCard {
  restaurant_id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: number | null;
  price_band: number | null;
  open_hours: string | null;
  is_open: boolean;
  untrusted_description: string;
  description_flagged: boolean;
}

export interface DishMatch {
  dish_id: string;
  name: string;
  price: number;
  veg_type: string;
  spice_level: number | null;
  allergens: string[] | null;
  eta_minutes: number | null;
  rating: number | null;
}

export interface SearchResult extends RestaurantCard {
  accepting_orders: boolean;
  distance_km: number | null;
  fastest_eta_minutes: number | null;
  eligible_dish_count: number;
  cheapest_eligible_price: number;
  top_matches: DishMatch[];
}

export interface SearchResponse {
  city: string | null;
  applied_restrictions: { diet: Diet; allergens: string[] };
  total_results: number;
  page: number;
  page_size: number;
  results: SearchResult[];
  hidden_for_safety: number;
  eta_basis: string;
}

export interface MenuDish {
  dish_id: string;
  name: string;
  price: number;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number | null;
  allergens: string[] | null;
  allergen_info: 'declared' | 'missing';
  prep_minutes: number | null;
  rating: number | null;
  eta_minutes: number | null;
  eligible: boolean;
  ineligible_reasons: string[];
}

export interface MenuResponse {
  restaurant: RestaurantCard & { distance_km: number | null };
  accepting_orders: boolean;
  not_accepting_reason: string | null;
  applied_restrictions: { diet: Diet; allergens: string[] };
  dish_count: number;
  eligible_count: number;
  dishes: MenuDish[];
  data_notes: string;
}

export interface CartLine {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number | null;
  allergens: string[] | null;
  ok: boolean;
  issues: string[];
}

export interface Cart {
  cart_id: string;
  version: number;
  restaurant: RestaurantCard | null;
  items: CartLine[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  platform_fee: number;
  /** Whole rupees; 0 unless the server is configured to charge tax. */
  tax?: number;
  tax_rate_percent?: number;
  total: number;
  total_paise?: number;
  /** Server-computed charges with plain explanations, in display order. */
  price_lines?: PriceLine[];
  eta: { etaMinutes: number | null; prepMinutes: number | null; travelMinutes: number | null; distanceKm: number | null; basis: string; note?: string } | null;
  restrictions: { diet: Diet; allergens: string[]; budget_limit: number | null; budget_source: string | null };
  high_value: boolean;
  valid: boolean;
  issues: Array<{ code: string; message: string; dish_id?: string }>;
  delivery: { city: string | null; address: string | null; point: string | null; address_id?: string | null };
}

export interface PriceLine {
  code: 'ITEMS' | 'DELIVERY_FEE' | 'PLATFORM_FEE' | 'TAX';
  label: string;
  amount: number;
  explanation: string;
}

export type PaymentMethod = 'upi_demo' | 'card_demo' | 'cod_demo';
export type PaymentStatus = 'SIMULATED_SUCCESS' | 'PAYMENT_DUE' | 'REFUNDED_SIMULATION' | 'CANCELLED';

export interface Payment {
  payment_id: string;
  method: PaymentMethod;
  method_label: string;
  status: PaymentStatus;
  status_message: string;
  amount_paise: number;
  amount: number;
  currency: string;
  simulated: boolean;
  channel: string;
  created_at: string;
  updated_at: string;
}

export type AddressLabel = 'home' | 'work' | 'other';

export interface SavedAddress {
  address_id: string;
  label: AddressLabel;
  recipient_name: string;
  phone: string | null;
  address_line: string;
  city: string;
  lat: number | null;
  lng: number | null;
  pinned: boolean;
  instructions: string | null;
  selected: boolean;
  updated_at: string;
}

export interface AddressBook {
  addresses: SavedAddress[];
  selected_address_id: string | null;
  profile_address: { city: string | null; address_line: string | null; recipient_name: string | null } | null;
}

export interface CheckoutResult {
  replayed: boolean;
  order: Order;
}

export interface PreviewResponse {
  confirmation_id: string;
  expires_at: string;
  expires_in_seconds: number;
  requires_high_value_ack: boolean;
  high_value_threshold: number;
  preview: Cart;
}

export interface OrderEvent {
  status: OrderStatus;
  at: string;
  actor: string;
  note: string | null;
}

export interface Order {
  order_id: string;
  status: OrderStatus;
  restaurant: { id: string; name: string; city: string; cuisine: string } | null;
  items: Array<{ dish_id: string; name: string; quantity: number; unit_price: number; line_total: number; veg_type: string; allergens: string[] | null }>;
  subtotal: number;
  delivery_fee: number;
  platform_fee: number;
  tax?: number;
  total: number;
  eta_minutes: number | null;
  estimated_delivery_at: string | null;
  delivery_city: string | null;
  delivery_address: string | null;
  delivery_details?: { label: AddressLabel | null; recipient_name: string | null; phone: string | null; instructions: string | null } | null;
  /** Demo payment record; null for orders placed before payments were recorded. */
  payment?: Payment | null;
  diet_applied: Diet;
  allergens_applied: string[];
  cancellable: boolean;
  placed_at: string;
  events: OrderEvent[];
}

export interface OrderSummary {
  order_id: string;
  status: OrderStatus;
  total: number;
  placed_at: string;
  restaurant: { id: string; name: string };
  items?: Array<{ name: string; quantity: number }>;
  payment?: { method: PaymentMethod; status: PaymentStatus } | null;
}

export interface ReorderResult {
  order_id: string;
  restaurant: { id: string; name: string } | null;
  added: Array<{ dish_id: string; name: string; quantity: number; unit_price: number }>;
  price_changed: Array<{ dish_id: string; name: string; old_price: number; new_price: number }>;
  skipped: Array<{ dish_id: string; name: string; code: string; reason: string }>;
  cart: Cart;
}

export interface ToolTrace {
  id: string;
  name: string;
  status: 'running' | 'completed' | 'failed' | 'blocked' | 'awaiting_confirmation';
  input?: string;
  output?: string;
  ms?: number;
}

export interface GenieMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  tool_trace: ToolTrace[];
  preview: (Cart & { requires_high_value_ack?: boolean; expires_at?: string }) | null;
  created_at: string;
}

export interface Conversation {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface Insights {
  order_count: number;
  favourite_cuisines: Array<{ cuisine: string; orders: number }>;
  favourite_dishes: Array<{ dish_id: string; name: string; restaurant_id: string; restaurant_name: string | null; times_ordered: number; price: number }>;
  average_order_value: number | null;
}

export interface GroupItem {
  item_id: string;
  participant_name: string;
  dish_id: string;
  dish_name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  price: number;
  quantity: number;
  line_total: number;
  mine: boolean;
  removable: boolean;
}

export interface GroupOrder {
  code: string;
  status: 'open' | 'locked' | 'expired';
  expires_at: string;
  host_name: string;
  is_host: boolean;
  restaurant: RestaurantCard;
  accepting_orders: boolean;
  not_accepting_reason: string | null;
  items: GroupItem[];
  people: Array<{ name: string; item_count: number; subtotal: number }>;
  subtotal: number;
  estimated_total: number;
  rules: string;
}

export interface GroupMenu {
  restaurant: RestaurantCard;
  accepting_orders: boolean;
  not_accepting_reason: string | null;
  dishes: Array<{ dish_id: string; name: string; price: number; veg_type: 'veg' | 'egg' | 'nonveg'; spice_level: number | null; rating: number | null; eta_minutes: number | null }>;
}

export interface GenieSuggestions {
  local_time: string;
  moment: string;
  weather: { city: string; temperature_c: number; kind: 'rain' | 'hot' | 'cold' | 'pleasant'; summary: string } | null;
  suggestions: string[];
}

/** at_restaurant (pickup) → in_transit → arriving (last 150 m) → at_door (doorstep hand-over) → delivered. */
export type TrackingState = 'awaiting_dispatch' | 'at_restaurant' | 'in_transit' | 'arriving' | 'at_door' | 'delivered' | 'cancelled' | 'unavailable';

export type HandoverPhase = 'parking' | 'walking_to_door' | 'door_opening' | 'customer_coming_out' | 'handing_over' | 'customer_going_in' | 'door_closing' | 'rider_leaving' | 'complete';

export type PickupPhase = 'parking' | 'walking_in' | 'collecting' | 'walking_out' | 'loading_box' | 'mounting' | 'complete';

/** Restaurant pickup on the server clock (backend domain/pickup.ts). The ride starts at ends_at. */
export interface Pickup {
  started_at: string;
  ends_at: string;
  seconds: number;
  phase: PickupPhase;
}

/** Doorstep hand-over on the server clock (backend domain/handover.ts). */
export interface Handover {
  arrived_at: string;
  ends_at: string;
  seconds: number;
  phase: HandoverPhase;
}

/** Server-computed delivery tracking. `mode` is always 'simulated': this is not rider GPS. */
export interface Tracking {
  order_id: string;
  status: OrderStatus;
  state: TrackingState;
  mode: 'simulated';
  restaurant: { name: string; lat: number; lng: number } | null;
  destination: { lat: number; lng: number } | null;
  route: { source: 'osrm'; distance_km: number; coordinates: Array<[number, number]> } | null;
  notice: string | null;
  needs_location: boolean;
  rider: { lat: number; lng: number; bearing: number; progress: number } | null;
  remaining_distance_km: number | null;
  eta_minutes: number | null;
  dispatched_at: string | null;
  /** When the ride starts (dispatch + pickup). Older servers omit it: the ride then starts at dispatch. */
  ride_starts_at?: string | null;
  leg_seconds: number;
  estimated_arrival_at: string | null;
  delivered_at: string | null;
  handover?: Handover | null;
  pickup?: Pickup | null;
  computed_at: string;
  /** Monotonic per order (server time in ms of the computation; also the SSE event id). Older servers omit it. */
  seq?: number;
  /** True for the simulated rider. A future real GPS feed would send false (rider = last GPS fix). Older servers omit it. */
  simulated?: boolean;
  /** Stable id of the route geometry; changes only when the route changes. Null without a route. */
  route_version?: string | null;
  /** How leg_seconds was obtained: road distance ÷ speed, an estimate, or the fixed demo override. */
  leg_basis?: 'distance' | 'estimate' | 'fixed';
}
