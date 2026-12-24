/**
 * The normalised route model of the street scene, and the rider's drivable path on it.
 *
 * RouteModel: the SAME OSRM geometry the overview map draws (tracking.route.coordinates), in local
 * metres (coords.ts), with cumulative distance, the server's time profile, bounds, turns and a version
 * id. The authoritative position is read from it exactly as the overview does (lib/route liveProgress →
 * distanceAtProgress), as a FRACTION of the route; the street side maps that fraction onto its own
 * path length, so a few metres of projection/haversine difference never shows as a jump.
 *
 * RiderPath: where a scooter actually drives along that route: the left lane centre of the route
 * road (traffic keeps left), resampled every metre and smoothed into a curvature-limited line that
 * stays inside the lane corridor (it never cuts a corner by more than `maxDev` from the lane centre,
 * so it never mounts the kerb or swings into the oncoming lane). Stations ℓ (metres along the lane)
 * are the one longitudinal coordinate shared by the rider controller, the traffic obstacle and the
 * signal stop lines.
 */
import { cumulativeKm, distanceAtProgress, liveProgress, timeProfile } from '../lib/route';
import type { Tracking } from '../lib/types';
import { localFrame, type LngLat, type LocalFrame } from './coords';
import { at, cumulative, offset, type V2 } from './network';

export interface Turn {
  /** Station of the turn's apex on the route (metres from the start, local frame). */
  s: number;
  /** Signed heading change in degrees (positive = left turn). */
  deg: number;
}

export interface RouteModel {
  version: string;
  frame: LocalFrame;
  ll: LngLat[];
  local: V2[];
  cum: number[];
  len: number;
  cumKm: number[];
  profile: number[];
  totalKm: number;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  turns: Turn[];
  /** Authoritative share of the route distance (0..1) at device time `nowMs`, null when unknown. */
  fracAt: (tr: Tracking, offsetMs: number, nowMs?: number) => number | null;
  /** Server time (ms) at which the server says the rider arrives, or null. */
  arrivalMs: (tr: Tracking) => number | null;
}

function hashCoords(ll: LngLat[]): string {
  let h = 2166136261;
  for (const [a, b] of ll) {
    h = Math.imul(h ^ Math.round(a * 1e6), 16777619);
    h = Math.imul(h ^ Math.round(b * 1e6), 16777619);
  }
  return `${ll.length}-${(h >>> 0).toString(36)}`;
}

/** Heading changes of more than ~25° within a 30 m window, as turns (for the camera and debugging). */
function findTurns(pts: V2[], cum: number[]): Turn[] {
  const len = cum.at(-1) ?? 0;
  const out: Turn[] = [];
  const hd = (s: number) => {
    const p = at(pts, cum, s);
    return Math.atan2(p.dx, p.dz);
  };
  let s = 15;
  while (s < len - 15) {
    const d = (Math.atan2(Math.sin(hd(s + 15) - hd(s - 15)), Math.cos(hd(s + 15) - hd(s - 15))) * 180) / Math.PI;
    if (Math.abs(d) > 25) {
      // In x-east/z-south, atan2(dx, dz) increases on a left turn (east → north: π/2 → π).
      out.push({ s, deg: d });
      s += 30;
    } else s += 3;
  }
  return out;
}

export function buildRouteModel(tr: Tracking): RouteModel {
  const ll = (tr.route?.coordinates ?? []) as LngLat[];
  const origin: LngLat = ll.at(-1) ?? [tr.destination?.lng ?? 0, tr.destination?.lat ?? 0];
  const frame = localFrame(origin);
  const local = ll.map(([a, b]) => frame.toLocal(a, b));
  const cum = cumulative(local.length ? local : [[0, 0]]);
  const cumKm = cumulativeKm(ll);
  const profile = timeProfile(ll, cumKm);
  const totalKm = cumKm.at(-1) ?? 0;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of local) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  if (!local.length) minX = maxX = minZ = maxZ = 0;
  return {
    version: hashCoords(ll),
    frame,
    ll,
    local,
    cum,
    len: cum.at(-1) ?? 0,
    cumKm,
    profile,
    totalKm,
    bounds: { minX, maxX, minZ, maxZ },
    turns: local.length > 2 ? findTurns(local, cum) : [],
    fracAt: (t, offsetMs, nowMs = Date.now()) => {
      const p = liveProgress(t, offsetMs, nowMs) ?? (t.state === 'delivered' ? 1 : null);
      if (p === null) return null;
      if (totalKm <= 0) return p;
      return Math.min(1, Math.max(0, distanceAtProgress(cumKm, profile, p) / totalKm));
    },
    arrivalMs: (t) => {
      const start = t.ride_starts_at ?? t.dispatched_at;
      if (start && t.leg_seconds) return Date.parse(start) + t.leg_seconds * 1000;
      return t.estimated_arrival_at ? Date.parse(t.estimated_arrival_at) : null;
    },
  };
}

// ---------------------------------------------------------------------------
// The rider's path
// ---------------------------------------------------------------------------

export interface PathPose {
  x: number;
  z: number;
  /** Unit tangent (direction of travel). */
  dx: number;
  dz: number;
  /** Signed curvature (1/m), positive turning left. */
  k: number;
}

export interface RiderPath {
  len: number;
  /** Half carriageway width of the route road. */
  hw: number;
  /** Lateral offset (m, + = left/kerb side) of the kerb parking line from the lane centre. */
  kerbLat: number;
  /** Lateral offset (m, − = towards the centre line) of the lane-split line from the lane centre. */
  splitLat: number;
  pose: (l: number) => PathPose;
  /** Speed limit (m/s) at station l from curvature, already including braking ahead of curves. */
  vLimit: (l: number, fast: boolean) => number;
  /** Lateral offset at the two ends of the ride (pull out from / pull in to the kerb). */
  endLat: (l: number) => number;
  /** For debugging/overlays: the sampled centre line. */
  xs: Float64Array;
  zs: Float64Array;
  maxDev: number;
}

const STEP = 1;
const A_LAT = 2.6; // m/s² comfortable lateral acceleration on a scooter (≈15° of lean)
const A_LAT_FAST = 4.2; // when catching up with the server
const B_PLAN = 3.0; // m/s² braking used to plan ahead of a curve
const smoothstep = (x: number, a: number, b: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * Build the rider's path from the route road's centre line (network.route.pts) and half width.
 * vRoad: the road's cruising speed for a scooter (m/s); the curve limits only ever lower it.
 */
export function buildRiderPath(centre: V2[], hw: number, vRoad: number): RiderPath {
  // Lane centre: a quarter of the carriageway left of the centre line (keep left), mitred corners.
  const lane = centre.length >= 2 ? offset(centre, hw / 2) : centre;
  const cum = cumulative(lane);
  const len = cum.at(-1) ?? 0;
  const n = Math.max(2, Math.floor(len / STEP) + 1);
  const ox = new Float64Array(n);
  const oz = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const p = at(lane, cum, Math.min(len, i * STEP));
    ox[i] = p.x;
    oz[i] = p.z;
  }
  // Smooth (moving average) and clamp back into the corridor, a few rounds: corners become arcs of a
  // few metres' radius without the path ever leaving the lane by more than maxDev.
  const maxDev = Math.max(0.35, Math.min(1.3, hw / 2 - 0.55));
  let xs: Float64Array = Float64Array.from(ox);
  let zs: Float64Array = Float64Array.from(oz);
  const W = 4;
  for (let round = 0; round < 6; round++) {
    const nx = new Float64Array(n);
    const nz = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let sx = 0, sz = 0, c = 0;
      for (let j = i - W; j <= i + W; j++) {
        const k = Math.max(0, Math.min(n - 1, j));
        sx += xs[k]!;
        sz += zs[k]!;
        c++;
      }
      nx[i] = sx / c;
      nz[i] = sz / c;
    }
    nx[0] = ox[0]!;
    nz[0] = oz[0]!;
    nx[n - 1] = ox[n - 1]!;
    nz[n - 1] = oz[n - 1]!;
    for (let i = 0; i < n; i++) {
      const ddx = nx[i]! - ox[i]!;
      const ddz = nz[i]! - oz[i]!;
      const d = Math.hypot(ddx, ddz);
      if (d > maxDev) {
        nx[i] = ox[i]! + (ddx / d) * maxDev;
        nz[i] = oz[i]! + (ddz / d) * maxDev;
      }
    }
    xs = nx;
    zs = nz;
  }
  // Tangents and signed curvature from central differences, curvature lightly smoothed.
  const tx = new Float64Array(n);
  const tz = new Float64Array(n);
  const hd = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1);
    const b = Math.min(n - 1, i + 1);
    const ex = xs[b]! - xs[a]!;
    const ez = zs[b]! - zs[a]!;
    const l = Math.hypot(ex, ez) || 1;
    tx[i] = ex / l;
    tz[i] = ez / l;
    hd[i] = Math.atan2(ex, ez);
  }
  const kraw = new Float64Array(n);
  const H = 2;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - H);
    const b = Math.min(n - 1, i + H);
    const dh = Math.atan2(Math.sin(hd[b]! - hd[a]!), Math.cos(hd[b]! - hd[a]!));
    // atan2(dx, dz) increases on a left turn in x-east/z-south: left-positive curvature is +dh/ds.
    kraw[i] = b > a ? dh / ((b - a) * STEP) : 0;
  }
  const ks = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0, c = 0;
    for (let j = Math.max(0, i - 2); j <= Math.min(n - 1, i + 2); j++) {
      s += kraw[j]!;
      c++;
    }
    ks[i] = s / c;
  }
  // Curve speed limits, with a backward pass so the rider brakes before the curve, not in it.
  const limits = (aLat: number) => {
    const v = new Float64Array(n);
    for (let i = 0; i < n; i++) v[i] = Math.min(vRoad, Math.sqrt(aLat / Math.max(1e-4, Math.abs(ks[i]!))));
    for (let i = n - 2; i >= 0; i--) v[i] = Math.min(v[i]!, Math.sqrt(v[i + 1]! ** 2 + 2 * B_PLAN * STEP));
    return v;
  };
  const vN = limits(A_LAT);
  const vF = limits(A_LAT_FAST);
  const sample = (arr: Float64Array, l: number) => {
    const f = Math.max(0, Math.min(n - 1, l / STEP));
    const i = Math.min(n - 2, Math.floor(f));
    const u = f - i;
    return arr[i]! + (arr[i + 1]! - arr[i]!) * u;
  };
  const kerbLat = Math.max(0, hw / 2 - 0.75);
  return {
    len,
    hw,
    kerbLat,
    // The lane line between the two directions, nudged 10 cm towards the own lane: room for a scooter
    // between a car in its lane and oncoming traffic.
    splitLat: -Math.max(0, hw / 2 - 0.1),
    xs,
    zs,
    maxDev,
    pose: (l) => {
      const x = sample(xs, l);
      const z = sample(zs, l);
      let dx = sample(tx, l);
      let dz = sample(tz, l);
      const m = Math.hypot(dx, dz) || 1;
      dx /= m;
      dz /= m;
      return { x, z, dx, dz, k: sample(ks, l) };
    },
    vLimit: (l, fast) => sample(fast ? vF : vN, l),
    endLat: (l) => kerbLat * Math.max(smoothstep(l, len - 28, len - 3), 1 - smoothstep(l, 4, 26)),
  };
}

/**
 * Station map between a lane polyline (arc length s) and the rider's path (station l). The lane is an
 * offset of the route road and the path is built separately, so their lengths differ on every curve:
 * one global ratio (l = s · len_path / len_lane) spreads that difference over the whole route and puts
 * a stop line metres off at a given junction (the scooter then waits on the zebra, or mid-road). Here
 * every lane point is projected onto the path locally (a sliding window, so a route that loops back
 * never jumps), giving a monotone table; both directions interpolate it.
 */
export function stationMap(lanePts: V2[], laneCum: number[], path: Pick<RiderPath, 'len' | 'xs' | 'zs'>, step = 2): { toPath: (s: number) => number; toLane: (l: number) => number } {
  const laneLen = laneCum[laneCum.length - 1] ?? 0;
  const n = path.xs.length;
  const S: number[] = [];
  const L: number[] = [];
  let prev = 0;
  for (let s = 0; ; s += step) {
    const sc = Math.min(s, laneLen);
    const p = at(lanePts, laneCum, sc);
    // Path samples are 1 m apart (STEP): search a window ahead of the last match.
    const lo = Math.max(0, Math.floor(prev) - 3);
    const hi = Math.min(n - 1, Math.ceil(prev) + 40);
    let best = prev;
    let bd = Infinity;
    for (let i = lo; i < hi; i++) {
      const ax = path.xs[i]!;
      const az = path.zs[i]!;
      const vx = path.xs[i + 1]! - ax;
      const vz = path.zs[i + 1]! - az;
      const q = vx * vx + vz * vz;
      const t = q > 0 ? Math.max(0, Math.min(1, ((p.x - ax) * vx + (p.z - az) * vz) / q)) : 0;
      const d = Math.hypot(ax + vx * t - p.x, az + vz * t - p.z);
      if (d < bd) {
        bd = d;
        best = (i + t) * STEP;
      }
    }
    prev = Math.max(prev, Math.min(path.len, best));
    S.push(sc);
    L.push(prev);
    if (sc >= laneLen) break;
  }
  const interp = (xs: number[], ys: number[], x: number) => {
    if (x <= xs[0]!) return ys[0]! + (x - xs[0]!);
    if (x >= xs[xs.length - 1]!) return ys[ys.length - 1]! + (x - xs[xs.length - 1]!);
    let a = 0;
    let b = xs.length - 1;
    while (b - a > 1) {
      const m = (a + b) >> 1;
      if (xs[m]! <= x) a = m;
      else b = m;
    }
    const u = xs[b]! > xs[a]! ? (x - xs[a]!) / (xs[b]! - xs[a]!) : 0;
    return ys[a]! + (ys[b]! - ys[a]!) * u;
  };
  return { toPath: (s) => interp(S, L, s), toLane: (l) => interp(L, S, l) };
}
