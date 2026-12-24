/**
 * Delivery tracking (simulated rider).
 *
 * Source of truth: the order's real OUT_FOR_DELIVERY event time, the order's ride duration (from its
 * road distance and a realistic urban speed, or a fixed demo override; domain/rideTiming.ts) and a
 * road route from an OSRM-compatible server. The rider's position is a pure function of those and
 * the clock (see computeTracking), so every server instance, every reconnect and every test sees the
 * same position for the same moment. Nothing is random and the browser never decides where the rider is.
 *
 * This is a simulation, not GPS; every response says so in `mode`.
 */
import { and, eq, inArray, isNull, lt, or } from 'drizzle-orm';
import { db, schema } from '../db/client.js';
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { CITY_REFERENCE_POINTS, haversineKm, validCoord } from '../domain/eta.js';
import { handoverPhase, type HandoverPhase } from '../domain/handover.js';
import { pickupPhase, type PickupPhase } from '../domain/pickup.js';
import { rideLeg, routeVersion, type LegBasis, type LegPolicy, type LegRow, type RideLeg } from '../domain/rideTiming.js';
import { cumulativeKm, distanceAtProgress, legProgress, timeProfile, parseOsrmRoute, pointAlong, type LngLat, type RiderFix } from '../domain/route.js';
import type { OrderStatus } from '../db/schema.js';
import { getOrderForUser } from './order.service.js';

/**
 * at_restaurant (the pickup, domain/pickup.ts) → in_transit → arriving (last 150 m) → at_door (the doorstep hand-over, domain/handover.ts) → delivered.
 */
export type TrackingState = 'awaiting_dispatch' | 'at_restaurant' | 'in_transit' | 'arriving' | 'at_door' | 'delivered' | 'cancelled' | 'unavailable';

/** The doorstep hand-over, on the server clock. Present from arrival on, including after delivery. */
export interface HandoverView {
  arrived_at: string;
  /** When the order becomes (or became) DELIVERED. */
  ends_at: string;
  seconds: number;
  phase: HandoverPhase;
}

/** The restaurant pickup, on the server clock. Present from dispatch on. */
export interface PickupView {
  started_at: string;
  /** When the ride starts. */
  ends_at: string;
  seconds: number;
  phase: PickupPhase;
}

export interface TrackingView {
  order_id: string;
  status: OrderStatus;
  state: TrackingState;
  mode: 'simulated';
  restaurant: { name: string; lat: number; lng: number } | null;
  destination: { lat: number; lng: number } | null;
  route: { source: 'osrm'; distance_km: number; coordinates: LngLat[] } | null;
  /** Why there is no map route or no rider, in words a customer can act on. */
  notice: string | null;
  /** True when the customer can fix the problem by saving a delivery location. */
  needs_location: boolean;
  rider: (RiderFix & { progress: number }) | null;
  remaining_distance_km: number | null;
  eta_minutes: number | null;
  dispatched_at: string | null;
  /** When the ride itself starts: dispatch plus the restaurant pickup. Progress counts from here. */
  ride_starts_at: string | null;
  /** Length of the simulated ride. With dispatched_at, clients can run the same progress formula between pushes. */
  leg_seconds: number;
  estimated_arrival_at: string | null;
  delivered_at: string | null;
  handover: HandoverView | null;
  pickup: PickupView | null;
  computed_at: string;
  /**
   * Monotonic per order: the server time (ms) this view was computed at. Every instance shares the
   * wall clock, so no counter has to survive serverless instances; a stream additionally keeps its
   * own ids strictly increasing (and above a reconnecting client's Last-Event-ID).
   */
  seq: number;
  /** True: the rider is simulated from the clock. A future real GPS feed sets false (rider = last GPS fix). */
  simulated: boolean;
  /** Stable id of the route geometry (changes only if the route itself changes); null without a route. */
  route_version: string | null;
  /** How leg_seconds was obtained: 'distance' (road route ÷ speed), 'estimate' (straight-line or typical), 'fixed' (demo override). */
  leg_basis: LegBasis;
}

/** Everything computeTracking needs; loaded once and reused between stream ticks. */
export interface TrackingInputs {
  orderId: string;
  status: OrderStatus;
  dispatchedAtMs: number | null;
  deliveredAtMs: number | null;
  restaurant: { name: string; lat: number; lng: number } | null;
  destination: { lat: number; lng: number } | null;
  destProblem: string | null;
  /** Shown alongside a working map, e.g. when the drop point is only the city centre. */
  destNote?: string | null;
  needsLocation: boolean;
  route: LngLat[] | null;
  routeKm: number | null;
  routeProblem: string | null;
  legMs: number;
  /** How legMs was obtained (default 'fixed', for callers that pass a legMs of their own). */
  legBasis?: LegBasis;
  /** Doorstep hand-over length after arrival (HANDOVER_SECONDS). */
  handoverMs?: number;
  /** Restaurant pickup length before the ride (PICKUP_SECONDS). */
  pickupMs?: number;
}

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

// Route timing is pure per route; streams recompute every 2 s, so keep it per route array.
const timingCache = new WeakMap<LngLat[], { cum: number[]; profile: number[]; version: string }>();
function routeTiming(route: LngLat[]) {
  let v = timingCache.get(route);
  if (!v) {
    const cum = cumulativeKm(route);
    v = { cum, profile: timeProfile(route, cum), version: routeVersion(route) };
    timingCache.set(route, v);
  }
  return v;
}

/** Pure: the tracking view for `inputs` at `nowMs`. */
export function computeTracking(i: TrackingInputs, nowMs: number): TrackingView {
  const pickupMs = i.pickupMs ?? 0;
  const rideStartMs = i.dispatchedAtMs !== null ? i.dispatchedAtMs + pickupMs : null;
  const pickup: PickupView | null = i.dispatchedAtMs !== null && rideStartMs !== null
    ? { started_at: new Date(i.dispatchedAtMs).toISOString(), ends_at: new Date(rideStartMs).toISOString(), seconds: Math.round(pickupMs / 1000), phase: pickupPhase(nowMs - i.dispatchedAtMs, pickupMs) }
    : null;
  const base: TrackingView = {
    order_id: i.orderId,
    status: i.status,
    state: 'awaiting_dispatch',
    mode: 'simulated',
    restaurant: i.restaurant,
    destination: i.destination,
    route: i.route && i.routeKm ? { source: 'osrm', distance_km: round(i.routeKm), coordinates: i.route } : null,
    notice: i.destProblem ?? i.routeProblem ?? i.destNote ?? null,
    needs_location: i.needsLocation,
    rider: null,
    remaining_distance_km: null,
    eta_minutes: null,
    dispatched_at: i.dispatchedAtMs ? new Date(i.dispatchedAtMs).toISOString() : null,
    ride_starts_at: rideStartMs !== null ? new Date(rideStartMs).toISOString() : null,
    leg_seconds: Math.round(i.legMs / 1000),
    estimated_arrival_at: rideStartMs !== null ? new Date(rideStartMs + i.legMs).toISOString() : null,
    delivered_at: i.deliveredAtMs ? new Date(i.deliveredAtMs).toISOString() : null,
    handover: null,
    pickup,
    computed_at: new Date(nowMs).toISOString(),
    seq: nowMs,
    simulated: true,
    route_version: i.route && i.route.length > 0 ? routeTiming(i.route).version : null,
    leg_basis: i.legBasis ?? 'fixed',
  };

  if (i.status === 'CANCELLED') return { ...base, state: 'cancelled', estimated_arrival_at: null, notice: null };
  const handoverMs = i.handoverMs ?? 0;
  const arrivedAtMs = rideStartMs !== null ? rideStartMs + i.legMs : null;
  if (i.status === 'DELIVERED') {
    const end = i.route?.at(-1);
    return {
      ...base,
      state: 'delivered',
      // Delivered is final: never a hand-over that starts after it (timing settings changed mid-delivery).
      handover: arrivedAtMs !== null && i.deliveredAtMs !== null
        ? { arrived_at: new Date(Math.min(arrivedAtMs, i.deliveredAtMs)).toISOString(), ends_at: new Date(Math.max(arrivedAtMs, i.deliveredAtMs)).toISOString(), seconds: Math.round(handoverMs / 1000), phase: 'complete' }
        : null,
      rider: end ? { lng: end[0], lat: end[1], bearing: 0, progress: 1 } : null,
      remaining_distance_km: base.route ? 0 : null,
      eta_minutes: 0,
      notice: null,
    };
  }
  if (!i.restaurant || !i.destination) return { ...base, state: 'unavailable', route: null };
  // No movement before dispatch: the rider exists only from the real OUT_FOR_DELIVERY event.
  if (i.status !== 'OUT_FOR_DELIVERY' || i.dispatchedAtMs === null) return base;

  // At the restaurant first: the rider collects the order, then the ride's clock starts.
  if (rideStartMs !== null && nowMs < rideStartMs) {
    const start = i.route?.[0];
    return {
      ...base,
      state: 'at_restaurant',
      rider: start ? { lng: start[0], lat: start[1], bearing: 0, progress: 0 } : null,
      // The same measure as the ride below (the length of the geometry the rider follows), not the
      // router's own distance: otherwise the figure grows by a few metres the moment the ride starts.
      remaining_distance_km: i.route && i.routeKm ? round(routeTiming(i.route).cum.at(-1)!) : i.routeKm ? round(i.routeKm) : null,
      eta_minutes: Math.ceil((rideStartMs - nowMs + i.legMs) / 60_000),
    };
  }
  const progress = legProgress(rideStartMs!, i.legMs, nowMs);
  const eta = Math.max(0, Math.ceil(((1 - progress) * i.legMs) / 60_000));
  // At the door from arrival until the simulator marks the order DELIVERED (after the hand-over).
  const handover: HandoverView | null = progress >= 1 && arrivedAtMs !== null
    ? { arrived_at: new Date(arrivedAtMs).toISOString(), ends_at: new Date(arrivedAtMs + handoverMs).toISOString(), seconds: Math.round(handoverMs / 1000), phase: handoverPhase(nowMs - arrivedAtMs, handoverMs) }
    : null;
  let state: TrackingState = progress >= 1 ? 'at_door' : 'in_transit';
  if (!i.route || !i.routeKm) {
    if (state === 'in_transit' && progress >= 0.92) state = 'arriving';
    // Status and ETA are still real; without road geometry the map shows no rider rather than a guess.
    return { ...base, state, handover, eta_minutes: eta };
  }
  const { cum, profile } = routeTiming(i.route);
  const total = cum.at(-1)!;
  const travelled = distanceAtProgress(cum, profile, progress);
  const fix = pointAlong(i.route, cum, travelled);
  if (state === 'in_transit' && total - travelled <= 0.15) state = 'arriving';
  return {
    ...base,
    state,
    handover,
    rider: { lat: round(fix.lat, 6), lng: round(fix.lng, 6), bearing: Math.round(fix.bearing), progress: round(progress, 4) },
    remaining_distance_km: round(Math.max(0, total - travelled)),
    eta_minutes: eta,
  };
}

/** Every event carries the `seq` of the view it came from (same value as the SSE `id:`). */
export type TrackingEvent = (
  | { type: 'DELIVERY_STARTED'; order_id: string; dispatched_at: string | null; estimated_arrival_at: string | null; timestamp: string }
  | { type: 'PICKUP_UPDATED'; order_id: string; phase: PickupPhase; started_at: string; ends_at: string; timestamp: string }
  | { type: 'RIDER_LOCATION_UPDATED'; order_id: string; latitude: number; longitude: number; bearing: number; progress: number; remaining_distance_km: number | null; eta_minutes: number | null; timestamp: string }
  | { type: 'ETA_UPDATED'; order_id: string; eta_minutes: number | null; estimated_arrival_at: string | null; timestamp: string }
  | { type: 'RIDER_AT_DOOR'; order_id: string; arrived_at: string; timestamp: string }
  | { type: 'HANDOVER_UPDATED'; order_id: string; phase: HandoverPhase; arrived_at: string; ends_at: string; timestamp: string }
  | { type: 'DELIVERY_COMPLETED'; order_id: string; delivered_at: string | null; timestamp: string }
  | { type: 'DELIVERY_CANCELLED'; order_id: string; timestamp: string }
) & { seq?: number };

const moving = (s: TrackingState | undefined) => s === 'in_transit' || s === 'arriving';

/** Pure: the events implied by moving from `prev` to `next`. Repeating the same state emits nothing new. */
export function trackingEvents(prev: TrackingView | null, next: TrackingView): TrackingEvent[] {
  const ts = next.computed_at;
  const out: TrackingEvent[] = [];
  if (next.state === 'at_restaurant' && next.pickup && prev?.pickup?.phase !== next.pickup.phase) {
    out.push({ type: 'PICKUP_UPDATED', order_id: next.order_id, phase: next.pickup.phase, started_at: next.pickup.started_at, ends_at: next.pickup.ends_at, timestamp: ts });
  }
  if (moving(next.state) && !moving(prev?.state)) {
    out.push({ type: 'DELIVERY_STARTED', order_id: next.order_id, dispatched_at: next.dispatched_at, estimated_arrival_at: next.estimated_arrival_at, timestamp: ts });
  }
  if (moving(next.state) && next.rider && (prev?.rider?.progress ?? -1) !== next.rider.progress) {
    out.push({
      type: 'RIDER_LOCATION_UPDATED', order_id: next.order_id, latitude: next.rider.lat, longitude: next.rider.lng, bearing: next.rider.bearing,
      progress: next.rider.progress, remaining_distance_km: next.remaining_distance_km, eta_minutes: next.eta_minutes, timestamp: ts,
    });
  }
  if (moving(next.state) && prev?.eta_minutes !== next.eta_minutes) {
    out.push({ type: 'ETA_UPDATED', order_id: next.order_id, eta_minutes: next.eta_minutes, estimated_arrival_at: next.estimated_arrival_at, timestamp: ts });
  }
  if (next.state === 'at_door' && next.handover) {
    if (prev?.state !== 'at_door') out.push({ type: 'RIDER_AT_DOOR', order_id: next.order_id, arrived_at: next.handover.arrived_at, timestamp: ts });
    if (prev?.handover?.phase !== next.handover.phase) {
      out.push({ type: 'HANDOVER_UPDATED', order_id: next.order_id, phase: next.handover.phase, arrived_at: next.handover.arrived_at, ends_at: next.handover.ends_at, timestamp: ts });
    }
  }
  if (next.state === 'delivered' && prev?.state !== 'delivered') out.push({ type: 'DELIVERY_COMPLETED', order_id: next.order_id, delivered_at: next.delivered_at, timestamp: ts });
  if (next.state === 'cancelled' && prev?.state !== 'cancelled') out.push({ type: 'DELIVERY_CANCELLED', order_id: next.order_id, timestamp: ts });
  for (const e of out) e.seq = next.seq;
  return out;
}

// ---------------------------------------------------------------------------------------------
// Loading and persistence
// ---------------------------------------------------------------------------------------------

const ORDER_ID = /^ord_[a-z0-9]{6,64}$/i;
const ROUTE_RETRY_MS = 60_000;
const POSITION_WRITE_MS = 15_000;

type TrackingRow = typeof schema.deliveryTracking.$inferSelect;

// Used only if the delivery_tracking table has not been migrated yet: tracking keeps working
// (route re-fetched per instance) instead of failing the request. Bounded, route data only.
const unmigratedCache = new Map<string, TrackingRow>();
let warnedUnmigrated = false;
const isMissingTable = (e: unknown) => /no such table/i.test(String((e as { message?: string })?.message ?? e) + String((e as { cause?: unknown })?.cause ?? ''));

async function readRow(orderId: string): Promise<TrackingRow | undefined> {
  try {
    return await db.select().from(schema.deliveryTracking).where(eq(schema.deliveryTracking.orderId, orderId)).get();
  } catch (e) {
    if (!isMissingTable(e)) throw e;
    if (!warnedUnmigrated) logger.warn('tracking.table_missing', { hint: 'run npm run db:migrate' });
    warnedUnmigrated = true;
    return unmigratedCache.get(orderId);
  }
}

async function writeRow(row: TrackingRow, isNew: boolean): Promise<void> {
  try {
    if (isNew) await db.insert(schema.deliveryTracking).values(row).onConflictDoNothing();
    else await db.update(schema.deliveryTracking).set({ ...row, updatedAt: Date.now() }).where(eq(schema.deliveryTracking.orderId, row.orderId));
  } catch (e) {
    if (!isMissingTable(e)) {
      // Degrade: the in-memory row still serves this response; the write is retried on a later read.
      logger.warn('tracking.row_write_failed', { orderId: row.orderId, error: String(e) });
      return;
    }
    if (unmigratedCache.size > 500) unmigratedCache.delete(unmigratedCache.keys().next().value!);
    unmigratedCache.set(row.orderId, row);
  }
}

/** Fetches road geometry from the configured OSRM server and validates it. Never throws. */
export async function fetchRoadRoute(from: { lat: number; lng: number }, to: { lat: number; lng: number }): Promise<{ coordinates: LngLat[]; distanceKm: number } | { error: string }> {
  const url = `${env.ROUTING_BASE_URL.replace(/\/$/, '')}/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson&alternatives=false&steps=false`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(env.ROUTING_TIMEOUT_MS), headers: { 'User-Agent': 'twiggy-genie-tracking/1.0' } });
    if (!res.ok) return { error: `routing service answered ${res.status}` };
    return parseOsrmRoute(await res.json(), env.TRACKING_MAX_ROUTE_KM * 2);
  } catch (e) {
    return { error: (e as Error)?.name === 'TimeoutError' ? 'routing service timed out' : 'routing service unreachable' };
  }
}

function destinationFor(profile: { deliveryLat: number | null; deliveryLng: number | null } | undefined, restaurant: { lat: number; lng: number } | null, city: string | null) {
  if (!profile || !validCoord(profile.deliveryLat, profile.deliveryLng)) {
    // No saved pin: fall back to the delivery city's centre, labelled as approximate, so the map still works.
    const centre = city ? CITY_REFERENCE_POINTS[city.toLowerCase()] : undefined;
    if (centre && (!restaurant || haversineKm(restaurant, centre) <= env.TRACKING_MAX_ROUTE_KM)) return { source: 'city_centre' as const, ...centre };
    return { source: 'missing_coordinates' as const, lat: null, lng: null };
  }
  const dest = { lat: profile.deliveryLat!, lng: profile.deliveryLng! };
  if (restaurant && haversineKm(restaurant, dest) > env.TRACKING_MAX_ROUTE_KM) return { source: 'too_far' as const, lat: null, lng: null };
  return { source: 'saved_coordinates' as const, ...dest };
}

const CITY_CENTRE_NOTE = 'Approximate drop point: your city centre. Save your exact location in Profile for an accurate route.';

const DEST_NOTICE: Record<string, string> = {
  missing_coordinates: 'Live tracking needs your exact delivery location. Save it in Profile to see the rider on the map.',
  too_far: 'Your saved delivery location is too far from this restaurant to plan a route. Check the location saved in Profile.',
  restaurant_coordinates_invalid: "This restaurant's location is not available, so the route cannot be shown.",
};

/** The ride-duration policy from the environment (see domain/rideTiming.ts). */
export function envLegPolicy(): LegPolicy {
  return {
    fixedSeconds: env.DELIVERY_LEG_SECONDS ?? null,
    speedKmph: env.DELIVERY_RIDE_SPEED_KMPH,
    minSeconds: env.DELIVERY_LEG_MIN_SECONDS,
    maxSeconds: env.DELIVERY_LEG_MAX_SECONDS,
    roadFactor: env.ROAD_DISTANCE_FACTOR,
  };
}

interface OrderBasics {
  orderId: string;
  userId: string;
  status: OrderStatus;
  restaurant: { name: string; lat: number; lng: number } | null;
  deliveryCity: string | null;
}

/**
 * Snapshots the destination and fetches the road route (once; retried at most once a minute while it
 * is unavailable) for one order, persisting both. Shared by tracking reads and the dispatch hook.
 */
async function syncTrackingRow(o: OrderBasics, nowMs: number, preloaded?: TrackingRow | undefined | null): Promise<TrackingRow> {
  const { orderId, restaurant } = o;
  const terminal = o.status === 'DELIVERED' || o.status === 'CANCELLED';
  // preloaded: undefined = not read yet, null = read and absent.
  let row = preloaded === undefined ? await readRow(orderId) : (preloaded ?? undefined);
  const isNew = !row;
  let dirty = false;
  // The destination is snapshotted once and frozen at dispatch. Before dispatch a customer who has
  // just saved their location gets it picked up; after dispatch the route no longer changes.
  if (!row || (!terminal && (row.destSource === 'missing_coordinates' || (row.destSource !== 'saved_coordinates' && o.status !== 'OUT_FOR_DELIVERY')))) {
    const profile = await db.select({ deliveryLat: schema.userProfiles.deliveryLat, deliveryLng: schema.userProfiles.deliveryLng })
      .from(schema.userProfiles).where(eq(schema.userProfiles.userId, o.userId)).get();
    const d = restaurant ? destinationFor(profile, restaurant, o.deliveryCity) : { source: 'restaurant_coordinates_invalid' as const, lat: null, lng: null };
    if (!row || d.source !== row.destSource) {
      row = {
        orderId, destLat: d.lat, destLng: d.lng, destSource: d.source, routeJson: null, routeSource: 'unavailable', routeDistanceM: null,
        routeError: null, routeAttemptedAt: null, lastLat: null, lastLng: null, lastProgress: null, lastUpdateAt: null,
        // createdAt = when THIS destination snapshot was taken (the ride-duration lock depends on it).
        createdAt: nowMs, updatedAt: nowMs,
      };
      dirty = true;
    }
  }
  const destination = (row.destSource === 'saved_coordinates' || row.destSource === 'city_centre') && validCoord(row.destLat, row.destLng) ? { lat: row.destLat!, lng: row.destLng! } : null;

  // Road route: fetched once, retried at most once a minute while it is unavailable.
  if (restaurant && destination && row.routeSource !== 'osrm' && !terminal && (row.routeAttemptedAt === null || nowMs - row.routeAttemptedAt > ROUTE_RETRY_MS)) {
    const route = await fetchRoadRoute(restaurant, destination);
    row = 'error' in route
      ? { ...row, routeSource: 'unavailable', routeError: route.error, routeAttemptedAt: nowMs }
      : { ...row, routeSource: 'osrm', routeJson: JSON.stringify(route.coordinates), routeDistanceM: Math.round(route.distanceKm * 1000), routeError: null, routeAttemptedAt: nowMs };
    if ('error' in route) logger.warn('tracking.route_failed', { orderId, error: route.error });
    dirty = true;
  }
  if (dirty) await writeRow(row, isNew);
  return row;
}

async function restaurantCoords(restaurantId: string) {
  const r = await db.select({ name: schema.restaurants.name, lat: schema.restaurants.lat, lng: schema.restaurants.lng }).from(schema.restaurants).where(eq(schema.restaurants.id, restaurantId)).get();
  return r && validCoord(r.lat, r.lng) ? { name: r.name, lat: r.lat!, lng: r.lng! } : null;
}

/**
 * Loads (and lazily initialises) tracking for one order of this user. Ownership is enforced by
 * getOrderForUser: other users' orders are NOT_FOUND, exactly like unknown ids.
 */
export async function loadTrackingInputs(userId: string, orderId: string, nowMs = Date.now()): Promise<TrackingInputs> {
  // Concurrent loads of the same order (REST polling next to an SSE stream, several tabs) share one
  // set of database round trips.
  const key = `${userId}:${orderId}`;
  const pending = inflight.get(key);
  if (pending) return pending;
  const p = loadTrackingInputsFresh(userId, orderId, nowMs)
    .then((v) => {
      if (lastGood.size > 1000) lastGood.delete(lastGood.keys().next().value!);
      lastGood.set(key, { at: Date.now(), inputs: v });
      return v;
    })
    .catch((e) => {
      // Degrade on a transient database error (not on NOT_FOUND etc.): serve the last good inputs
      // from this instance for a short while. Position stays a pure function of the clock.
      const g = lastGood.get(key);
      if (!(e instanceof AppError) && g && Date.now() - g.at < LAST_GOOD_MS) {
        logger.warn('tracking.load_degraded', { orderId, error: String(e) });
        return g.inputs;
      }
      throw e;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

const inflight = new Map<string, Promise<TrackingInputs>>();
const lastGood = new Map<string, { at: number; inputs: TrackingInputs }>();
const LAST_GOOD_MS = 120_000;

async function loadTrackingInputsFresh(userId: string, orderId: string, nowMs: number): Promise<TrackingInputs> {
  if (!ORDER_ID.test(orderId)) throw new AppError('NOT_FOUND', `Order ${orderId} not found.`);
  const order = await getOrderForUser(userId, orderId);
  // Restaurant and tracking row in parallel: one round trip instead of two.
  const [restaurant, existing] = await Promise.all([order.restaurant ? restaurantCoords(order.restaurant.id) : null, readRow(orderId)]);
  const at = (s: OrderStatus) => {
    const e = order.events.find((x) => x.status === s);
    return e ? Date.parse(e.at) : null;
  };
  const row = await syncTrackingRow({ orderId, userId, status: order.status, restaurant, deliveryCity: order.delivery_city ?? null }, nowMs, existing ?? null);
  const destination = (row.destSource === 'saved_coordinates' || row.destSource === 'city_centre') && validCoord(row.destLat, row.destLng) ? { lat: row.destLat!, lng: row.destLng! } : null;

  let routeCoords: LngLat[] | null = null;
  if (row.routeSource === 'osrm' && row.routeJson) {
    try {
      routeCoords = JSON.parse(row.routeJson) as LngLat[];
    } catch {
      routeCoords = null;
    }
  }
  const dispatchedAtMs = at('OUT_FOR_DELIVERY');
  const pickupMs = env.PICKUP_SECONDS * 1000;
  const leg = rideLeg({ dispatchedAtMs, pickupMs, restaurant, row }, envLegPolicy());
  return {
    orderId,
    status: order.status,
    dispatchedAtMs,
    deliveredAtMs: at('DELIVERED'),
    restaurant,
    destination,
    destProblem: destination ? null : (DEST_NOTICE[row.destSource] ?? DEST_NOTICE.missing_coordinates!),
    destNote: destination && row.destSource === 'city_centre' ? CITY_CENTRE_NOTE : null,
    needsLocation: row.destSource === 'missing_coordinates' || row.destSource === 'too_far' || row.destSource === 'city_centre',
    route: routeCoords,
    routeKm: routeCoords && row.routeDistanceM ? row.routeDistanceM / 1000 : null,
    routeProblem: destination && !routeCoords ? 'The road route is not available right now. Order status and arrival time are still live.' : null,
    legMs: leg.ms,
    legBasis: leg.basis,
    handoverMs: env.HANDOVER_SECONDS * 1000,
    pickupMs,
  };
}

/**
 * Dispatch hook (simulator, OUT_FOR_DELIVERY): snapshot the destination and fetch the road route
 * right away, so the ride's duration is based on the real road distance even if nobody opens
 * tracking. One routing call per dispatched order. Best effort: never throws.
 */
export async function prepareTracking(orderId: string, nowMs = Date.now()): Promise<void> {
  try {
    const o = await db.select({ userId: schema.orders.userId, status: schema.orders.status, restaurantId: schema.orders.restaurantId, deliveryCity: schema.orders.deliveryCity })
      .from(schema.orders).where(eq(schema.orders.id, orderId)).get();
    if (!o) return;
    await syncTrackingRow({ orderId, userId: o.userId, status: o.status, restaurant: await restaurantCoords(o.restaurantId), deliveryCity: o.deliveryCity ?? null }, nowMs);
  } catch (e) {
    logger.warn('tracking.prepare_failed', { orderId, error: String(e) });
  }
}

/**
 * The ride duration (ms) of each given order, from the same persisted facts loadTrackingInputs uses,
 * without any routing call. Used by the simulator (DELIVERED timing) and pay-at-door.
 */
export async function rideLegsFor(orders: Array<{ id: string; restaurantId: string; dispatchedAtMs: number }>, pickupMs = env.PICKUP_SECONDS * 1000): Promise<Map<string, number>> {
  const full = await rideLegDetailsFor(orders, pickupMs);
  return new Map([...full].map(([id, l]) => [id, l.ms]));
}

/** rideLegsFor with the distance each leg was computed from (the delivery guard reports what is left). */
export async function rideLegDetailsFor(orders: Array<{ id: string; restaurantId: string; dispatchedAtMs: number }>, pickupMs = env.PICKUP_SECONDS * 1000): Promise<Map<string, RideLeg>> {
  const policy = envLegPolicy();
  const out = new Map<string, RideLeg>();
  if (orders.length === 0) return out;
  // (Fixed demo mode too: its leg is held to a physical speed over the order's distance, rideTiming.ts.)
  let rows: Array<LegRow & { orderId: string }> = [];
  try {
    rows = await db.select({
      orderId: schema.deliveryTracking.orderId, routeSource: schema.deliveryTracking.routeSource, routeDistanceM: schema.deliveryTracking.routeDistanceM,
      routeAttemptedAt: schema.deliveryTracking.routeAttemptedAt, destSource: schema.deliveryTracking.destSource, destLat: schema.deliveryTracking.destLat,
      destLng: schema.deliveryTracking.destLng, createdAt: schema.deliveryTracking.createdAt,
    }).from(schema.deliveryTracking).where(inArray(schema.deliveryTracking.orderId, orders.map((o) => o.id))).all();
  } catch (e) {
    if (!isMissingTable(e)) throw e;
    rows = orders.flatMap((o) => {
      const r = unmigratedCache.get(o.id);
      return r ? [r] : [];
    });
  }
  const rowById = new Map(rows.map((r) => [r.orderId, r]));
  const rids = [...new Set(orders.map((o) => o.restaurantId))];
  const rests = await db.select({ id: schema.restaurants.id, lat: schema.restaurants.lat, lng: schema.restaurants.lng }).from(schema.restaurants).where(inArray(schema.restaurants.id, rids)).all();
  const restById = new Map(rests.filter((r) => validCoord(r.lat, r.lng)).map((r) => [r.id, { lat: r.lat!, lng: r.lng! }]));
  for (const o of orders) {
    out.set(o.id, rideLeg({ dispatchedAtMs: o.dispatchedAtMs, pickupMs, restaurant: restById.get(o.restaurantId) ?? null, row: rowById.get(o.id) ?? null }, policy));
  }
  return out;
}

const lastPersistAt = new Map<string, number>();

/** Stores the latest rider position, at most every 15 s per order (never every frame). */
export async function persistPosition(view: TrackingView, nowMs = Date.now()): Promise<void> {
  if (!view.rider || (view.state !== 'in_transit' && view.state !== 'arriving')) return;
  // Process-local throttle first (SSE ticks every 2 s used to cost a DB read each), then ONE
  // conditional UPDATE that also enforces the 15 s spacing across instances.
  const last = lastPersistAt.get(view.order_id);
  if (last !== undefined && nowMs - last < POSITION_WRITE_MS) return;
  if (lastPersistAt.size > 2000) lastPersistAt.delete(lastPersistAt.keys().next().value!);
  lastPersistAt.set(view.order_id, nowMs);
  try {
    await db.update(schema.deliveryTracking)
      .set({ lastLat: view.rider.lat, lastLng: view.rider.lng, lastProgress: view.rider.progress, lastUpdateAt: nowMs, updatedAt: nowMs })
      .where(and(eq(schema.deliveryTracking.orderId, view.order_id), or(isNull(schema.deliveryTracking.lastUpdateAt), lt(schema.deliveryTracking.lastUpdateAt, nowMs - POSITION_WRITE_MS))));
  } catch (e) {
    if (!isMissingTable(e)) logger.warn('tracking.persist_failed', { orderId: view.order_id, error: String(e) });
  }
}

export async function getTracking(userId: string, orderId: string, nowMs = Date.now()): Promise<TrackingView> {
  const view = computeTracking(await loadTrackingInputs(userId, orderId, nowMs), nowMs);
  await persistPosition(view, nowMs);
  return view;
}
