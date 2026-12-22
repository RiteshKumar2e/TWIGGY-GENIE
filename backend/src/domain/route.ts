/**
 * Pure geometry for delivery tracking: no I/O, no clock. Every function takes its inputs explicitly,
 * so the rider's position for a given order and time is reproducible and unit-testable.
 * Coordinates in routes are GeoJSON order: [lng, lat].
 */
import { haversineKm, validCoord } from './eta.js';

export type LngLat = [number, number];

export interface RiderFix {
  lat: number;
  lng: number;
  /** Degrees clockwise from north, direction of travel on the current segment. */
  bearing: number;
}

export const isValidLngLat = (p: unknown): p is LngLat =>
  Array.isArray(p) && p.length >= 2 && typeof p[0] === 'number' && typeof p[1] === 'number' && validCoord(p[1], p[0]);

/** Cumulative distance (km) at every vertex; result[0] = 0, result.at(-1) = route length. */
export function cumulativeKm(route: LngLat[]): number[] {
  const out = [0];
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1]!;
    const b = route[i]!;
    out.push(out[i - 1]! + haversineKm({ lat: a[1], lng: a[0] }, { lat: b[1], lng: b[0] }));
  }
  return out;
}

export function bearingDeg(a: LngLat, b: LngLat): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const [lng1, lat1] = [rad(a[0]), rad(a[1])];
  const [lng2, lat2] = [rad(b[0]), rad(b[1])];
  const y = Math.sin(lng2 - lng1) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(lng2 - lng1);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** The point `km` along the route, always on the route (clamped to its ends). */
export function pointAlong(route: LngLat[], cum: number[], km: number): RiderFix {
  if (route.length === 0) throw new Error('empty route');
  if (route.length === 1) return { lat: route[0]![1], lng: route[0]![0], bearing: 0 };
  const total = cum.at(-1)!;
  const d = Math.min(Math.max(km, 0), total);
  // Binary search for the segment containing d.
  let lo = 0;
  let hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid]! <= d) lo = mid;
    else hi = mid;
  }
  const a = route[lo]!;
  const b = route[hi]!;
  const seg = cum[hi]! - cum[lo]!;
  const t = seg > 0 ? (d - cum[lo]!) / seg : 0;
  return { lng: a[0] + (b[0] - a[0]) * t, lat: a[1] + (b[1] - a[1]) * t, bearing: bearingDeg(a, b) };
}

/** Share of the delivery leg completed at `nowMs`: 0 before dispatch, 1 at or after arrival. */
export function legProgress(dispatchedAtMs: number | null, legMs: number, nowMs: number): number {
  if (dispatchedAtMs === null || legMs <= 0) return 0;
  return Math.min(1, Math.max(0, (nowMs - dispatchedAtMs) / legMs));
}

/**
 * Keeps at most `max` vertices (always the first and last), so stored and streamed routes stay small.
 * Uniform sampling is enough here: the line is drawn at city zoom, and the rider still moves along it.
 */
export function simplifyRoute(route: LngLat[], max = 400): LngLat[] {
  if (route.length <= max) return route;
  const step = (route.length - 1) / (max - 1);
  const out: LngLat[] = [];
  for (let i = 0; i < max; i++) out.push(route[Math.round(i * step)]!);
  return out;
}

export interface ParsedRoute {
  coordinates: LngLat[];
  distanceKm: number;
}

/** Validates an OSRM /route response. Anything unexpected is rejected rather than drawn. */
export function parseOsrmRoute(body: unknown, maxKm: number): ParsedRoute | { error: string } {
  const b = body as { code?: unknown; routes?: Array<{ distance?: unknown; geometry?: { coordinates?: unknown } }> } | null;
  if (!b || b.code !== 'Ok' || !Array.isArray(b.routes) || !b.routes[0]) return { error: `routing returned ${String(b?.code ?? 'no data')}` };
  const r = b.routes[0];
  const coords = r.geometry?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2 || !coords.every(isValidLngLat)) return { error: 'routing returned invalid geometry' };
  const distanceKm = typeof r.distance === 'number' && r.distance > 0 ? r.distance / 1000 : NaN;
  if (!Number.isFinite(distanceKm) || distanceKm > maxKm) return { error: `route length ${Number.isFinite(distanceKm) ? distanceKm.toFixed(1) : '?'} km is not plausible` };
  return { coordinates: simplifyRoute((coords as LngLat[]).map((c) => [round6(c[0]), round6(c[1])])), distanceKm };
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/*
 * Realistic ride timing. Progress (0..1) is a share of the ride TIME; where the rider is after that
 * time depends on the road: slower through bends, quicker on straights, with a gentle pull-away
 * and stop. The frontend has an identical copy (frontend/src/lib/route.ts) so the map matches.
 */
const ACCEL_SHARE = 0.06; // share of ride time spent speeding up at the start (and slowing at the end)
const BEND_WINDOW_KM = 0.06;

const turnDeg = (a: number, b: number) => Math.abs(((b - a + 540) % 360) - 180);

/** Cumulative share of ride time (0..1) at each route vertex. Pure; cache the result per route. */
export function timeProfile(route: LngLat[], cum: number[]): number[] {
  const n = route.length;
  const total = cum[n - 1] ?? 0;
  if (n < 2 || total <= 0) return route.map((_, i) => (n > 1 ? i / (n - 1) : 0));
  const at = (d: number): LngLat => {
    const f = pointAlong(route, cum, d);
    return [f.lng, f.lat];
  };
  const speedAt = (d: number) => {
    const a = at(Math.max(0, d - BEND_WINDOW_KM));
    const b = at(d);
    const c = at(Math.min(total, d + BEND_WINDOW_KM));
    const sharp = a[0] === b[0] && a[1] === b[1] ? 0 : b[0] === c[0] && b[1] === c[1] ? 0 : turnDeg(bearingDeg(a, b), bearingDeg(b, c));
    return 1 - 0.6 * Math.min(1, sharp / 80); // 40%..100% of cruising speed
  };
  const t = [0];
  for (let i = 1; i < n; i++) {
    const seg = cum[i]! - cum[i - 1]!;
    // Slowest of the segment's start, middle and end, so a corner slows the road on both sides of it.
    const v = seg > 0 ? Math.min(speedAt(cum[i - 1]!), speedAt((cum[i]! + cum[i - 1]!) / 2), speedAt(cum[i]!)) : 1;
    t.push(t[i - 1]! + (seg > 0 ? seg / v : 0));
  }
  const end = t[n - 1]!;
  return t.map((x) => x / end);
}

/** Time share → time share with a smooth start and stop (constant acceleration over ACCEL_SHARE). */
function easeRide(u: number): number {
  const a = ACCEL_SHARE;
  const x = Math.min(1, Math.max(0, u));
  const norm = 1 - a;
  if (x < a) return (x * x) / (2 * a) / norm;
  if (x > 1 - a) return 1 - ((1 - x) * (1 - x)) / (2 * a) / norm;
  return (x - a / 2) / norm;
}

/** Kilometres travelled after `progress` (share of ride time), following the profile. */
export function distanceAtProgress(cum: number[], profile: number[], progress: number): number {
  const s = easeRide(progress);
  const n = cum.length;
  if (n < 2) return 0;
  if (s <= 0) return 0;
  if (s >= 1) return cum[n - 1]!;
  let lo = 1;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (profile[mid]! < s) lo = mid + 1;
    else hi = mid;
  }
  const t0 = profile[lo - 1]!;
  const t1 = profile[lo]!;
  const f = t1 > t0 ? (s - t0) / (t1 - t0) : 0;
  return cum[lo - 1]! + (cum[lo]! - cum[lo - 1]!) * f;
}
