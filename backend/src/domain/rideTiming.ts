/**
 * How long the simulated ride (pickup → doorstep) lasts for one order. Pure: no I/O, no env, no clock.
 *
 *   fixed mode    (DELIVERY_LEG_SECONDS set):  leg = DELIVERY_LEG_SECONDS (demo override)
 *   distance mode (default):                   leg = clamp(km ÷ DELIVERY_RIDE_SPEED_KMPH × 3600 s,
 *                                                          DELIVERY_LEG_MIN_SECONDS, DELIVERY_LEG_MAX_SECONDS)
 * and then, in both modes, inside the PHYSICAL band of a city scooter: never an average above
 * MAX_AVG_RIDE_KMPH (a 150 s demo leg over 5.5 km would be 130 km/h: the rider on screen cannot do
 * that, so the server's rider must not either, or the order would be "delivered" while the rider is
 * still kilometres away), and never below MIN_AVG_RIDE_KMPH (a 300 m ride stretched to 120 s crawls).
 * The server's rider IS the authority every client renders, so its timing has to be one a rider can ride.
 *
 * `km` comes only from persisted facts, so every caller (tracking REST/SSE, admin monitor, the
 * simulator's DELIVERED timing, pay-at-door) derives the SAME leg for the same order:
 *   1. the stored OSRM road distance, if the route was obtained by the "lock" time (dispatch +
 *      max(pickup, ROUTE_LOCK_GRACE_MS)), else
 *   2. straight-line distance × road factor, if the destination snapshot existed by the lock time, else
 *   3. TYPICAL_RIDE_KM.
 * A route that arrives later (routing was down at dispatch) is drawn, but never changes the leg of a
 * ride that has already started, so the rider never jumps and DELIVERED never moves.
 */
import { haversineKm, validCoord } from './eta.js';

export type LegBasis = 'fixed' | 'distance' | 'estimate';

export interface LegPolicy {
  /** DELIVERY_LEG_SECONDS: fixed duration for every order (demo mode), or null for distance mode. */
  fixedSeconds: number | null;
  /** Average simulated urban speed over the whole ride, including bends, pull-away and stop. */
  speedKmph: number;
  minSeconds: number;
  maxSeconds: number;
  /** Straight-line → road distance factor for the estimate (ROAD_DISTANCE_FACTOR). */
  roadFactor: number;
}

/** Fastest average a simulated ride may have (bends, pull-away, signals and the final approach included). */
export const MAX_AVG_RIDE_KMPH = 36;
/** Slowest average (short rides the minimum duration would otherwise stretch into a crawl). */
export const MIN_AVG_RIDE_KMPH = 12;

/** A ride duration moved into the physical band for its distance (whole seconds, at least 10 s). */
export function physicalLegSeconds(seconds: number, km: number): number {
  const lo = Math.ceil((Math.max(0, km) / MAX_AVG_RIDE_KMPH) * 3600 - 1e-6);
  const hi = Math.max(lo, Math.floor((Math.max(0, km) / MIN_AVG_RIDE_KMPH) * 3600 + 1e-6));
  return Math.max(10, Math.min(hi, Math.max(lo, Math.round(seconds))));
}

/** Used only when neither a road route nor a destination was known in time. */
export const TYPICAL_RIDE_KM = 4;
/** A route fetched within this long after dispatch (or before the ride starts, if later) still sets the leg. */
export const ROUTE_LOCK_GRACE_MS = 20_000;

/** The persisted tracking facts the leg depends on (a delivery_tracking row, or null if none yet). */
export interface LegRow {
  routeSource: string;
  routeDistanceM: number | null;
  routeAttemptedAt: number | null;
  destSource: string;
  destLat: number | null;
  destLng: number | null;
  /** When the current destination snapshot was taken. */
  createdAt: number;
}

export interface LegFacts {
  dispatchedAtMs: number | null;
  pickupMs: number;
  restaurant: { lat: number; lng: number } | null;
  row: LegRow | null | undefined;
}

export interface RideLeg {
  ms: number;
  basis: LegBasis;
  /** Distance the leg was computed from (the physical band applies to it in both modes). */
  km: number | null;
}

/** Whole seconds, clamped. Leg durations are always whole seconds so `leg_seconds` is exact. */
export function legSecondsForKm(km: number, p: LegPolicy): number {
  const raw = Math.round((Math.max(0, km) / p.speedKmph) * 3600);
  return Math.min(p.maxSeconds, Math.max(p.minSeconds, raw));
}

/** The time after which newly persisted route facts no longer change this order's leg. */
export function legLockMs(dispatchedAtMs: number | null, pickupMs: number): number {
  return dispatchedAtMs === null ? Number.POSITIVE_INFINITY : dispatchedAtMs + Math.max(pickupMs, ROUTE_LOCK_GRACE_MS);
}

/** The distance a ride's leg is based on, and how it was obtained. */
export function legDistance(f: LegFacts, roadFactor: number): { km: number; basis: 'distance' | 'estimate' } {
  const lock = legLockMs(f.dispatchedAtMs, f.pickupMs);
  const r = f.row;
  if (r && r.routeSource === 'osrm' && r.routeDistanceM && r.routeDistanceM > 0 && r.routeAttemptedAt !== null && r.routeAttemptedAt <= lock) {
    return { km: r.routeDistanceM / 1000, basis: 'distance' };
  }
  const destOk = r && (r.destSource === 'saved_coordinates' || r.destSource === 'city_centre') && validCoord(r.destLat, r.destLng);
  if (r && destOk && f.restaurant && r.createdAt <= lock) {
    return { km: haversineKm(f.restaurant, { lat: r.destLat!, lng: r.destLng! }) * roadFactor, basis: 'estimate' };
  }
  return { km: TYPICAL_RIDE_KM, basis: 'estimate' };
}

/** The leg for one order. Deterministic in its inputs; see the module comment. */
export function rideLeg(f: LegFacts, p: LegPolicy): RideLeg {
  const d = legDistance(f, p.roadFactor);
  if (p.fixedSeconds !== null) return { ms: physicalLegSeconds(p.fixedSeconds, d.km) * 1000, basis: 'fixed', km: d.km };
  return { ms: physicalLegSeconds(legSecondsForKm(d.km, p), d.km) * 1000, basis: d.basis, km: d.km };
}

/** When the simulator may write DELIVERED: dispatch + pickup + ride + doorstep hand-over (= tracking's handover.ends_at). */
export function deliveredDueAtMs(dispatchedAtMs: number, pickupMs: number, legMs: number, handoverMs: number): number {
  return dispatchedAtMs + pickupMs + legMs + handoverMs;
}

/** The shortest leg any order can have under this policy (the simulator's candidate pre-filter). */
export function minLegMs(p: LegPolicy): number {
  // Fixed mode only ever lengthens the override; distance mode may shorten a tiny ride below the
  // minimum (MIN_AVG_RIDE_KMPH), down to physicalLegSeconds' 10 s floor.
  return p.fixedSeconds !== null ? p.fixedSeconds * 1000 : Math.min(p.minSeconds, 10) * 1000;
}

/** FNV-1a 32-bit over the coordinates: a short, stable id for one route geometry. */
export function routeVersion(route: ReadonlyArray<readonly [number, number]>): string {
  let h = 0x811c9dc5;
  const s = route.map((c) => `${c[0].toFixed(6)},${c[1].toFixed(6)}`).join(';');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `r1-${route.length}-${(h >>> 0).toString(16).padStart(8, '0')}`;
}
