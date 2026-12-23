/**
 * Same route maths as the backend (backend/src/domain/route.ts). The map uses it only to glide the
 * rider marker between two positions the server reported, along the server's road geometry.
 * It never produces a position beyond the latest one the server sent.
 */
export type LngLat = [number, number];

const R = 6371;
const rad = (d: number) => (d * Math.PI) / 180;

function km(a: LngLat, b: LngLat): number {
  const dLat = rad(b[1] - a[1]);
  const dLng = rad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function cumulativeKm(route: LngLat[]): number[] {
  const out = [0];
  for (let i = 1; i < route.length; i++) out.push(out[i - 1]! + km(route[i - 1]!, route[i]!));
  return out;
}

function bearing(a: LngLat, b: LngLat): number {
  const y = Math.sin(rad(b[0] - a[0])) * Math.cos(rad(b[1]));
  const x = Math.cos(rad(a[1])) * Math.sin(rad(b[1])) - Math.sin(rad(a[1])) * Math.cos(rad(b[1])) * Math.cos(rad(b[0] - a[0]));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Point at `progress` (0..1) of the route, plus heading and the travelled part of the line. */
export function along(route: LngLat[], cum: number[], progress: number): { point: LngLat; bearing: number; travelled: LngLat[] } {
  const total = cum.at(-1) ?? 0;
  const d = Math.min(Math.max(progress, 0), 1) * total;
  let i = 1;
  while (i < cum.length - 1 && cum[i]! < d) i++;
  const a = route[i - 1] ?? route[0]!;
  const b = route[i] ?? a;
  const seg = (cum[i] ?? 0) - (cum[i - 1] ?? 0);
  const t = seg > 0 ? (d - cum[i - 1]!) / seg : 0;
  const point: LngLat = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  return { point, bearing: bearing(a, b), travelled: [...route.slice(0, i), point] };
}

export function headingBetween(a: LngLat, b: LngLat): number {
  return bearing(a, b);
}

/**
 * Ride progress (0..1) for the map and panel, recomputed every frame with the server's own formula:
 * (server time − dispatched_at) / leg. `offsetMs` corrects for the gap between this device's clock and
 * the server's. It never goes below the last progress the server sent. Before pickup the rider waits
 * at the restaurant (0); after delivery it is at the door (1).
 */
export function liveProgress(
  t: { state: string; dispatched_at: string | null; ride_starts_at?: string | null; leg_seconds?: number; rider: { progress: number } | null },
  offsetMs: number,
  now = Date.now(),
): number | null {
  if (t.state === 'delivered' || t.state === 'at_door') return 1;
  if (t.state === 'awaiting_dispatch' || t.state === 'at_restaurant') return 0;
  if (t.state !== 'in_transit' && t.state !== 'arriving') return null;
  const server = t.rider?.progress ?? 0;
  const start = t.ride_starts_at ?? t.dispatched_at;
  if (!start || !t.leg_seconds) return server;
  const p = (now + offsetMs - Date.parse(start)) / (t.leg_seconds * 1000);
  return Math.min(1, Math.max(server, p));
}

/* Realistic ride timing: identical to backend/src/domain/route.ts, keep the two in step. */
const ACCEL_SHARE = 0.06; // share of ride time spent speeding up at the start (and slowing at the end)
const BEND_WINDOW_KM = 0.06;

const turnDeg = (a: number, b: number) => Math.abs(((b - a + 540) % 360) - 180);

/** Cumulative share of ride time (0..1) at each route vertex. Pure; cache the result per route. */
export function timeProfile(route: LngLat[], cum: number[]): number[] {
  const n = route.length;
  const total = cum[n - 1] ?? 0;
  if (n < 2 || total <= 0) return route.map((_, i) => (n > 1 ? i / (n - 1) : 0));
  const at = (d: number): LngLat => along(route, cum, total > 0 ? d / total : 0).point;
  const speedAt = (d: number) => {
    const a = at(Math.max(0, d - BEND_WINDOW_KM));
    const b = at(d);
    const c = at(Math.min(total, d + BEND_WINDOW_KM));
    const sharp = a[0] === b[0] && a[1] === b[1] ? 0 : b[0] === c[0] && b[1] === c[1] ? 0 : turnDeg(bearing(a, b), bearing(b, c));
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
