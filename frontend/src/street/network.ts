/**
 * The road network of the street scene: carriageways, junctions, sidewalks, traffic lanes and signals,
 * built from the OpenStreetMap roads along the route plus the route itself (the rider's road).
 *
 * Geometry rules
 *  - Every road is a ribbon of its real width class around its mapped centreline. Ribbons of crossing
 *    roads overlap at junctions; the asphalt uses world-space texture coordinates, so the overlap is
 *    one seamless surface instead of stacked strips.
 *  - Sidewalks (raised 15 cm, with a kerb face) run along both edges and stop short of every junction,
 *    where a zebra crossing and a stop line take over.
 *  - Traffic keeps left (India): each direction's lane centre is a quarter of the width left of the
 *    centreline in its direction of travel.
 */
import type { RoadClass, RoadLine } from './data.worker';

export type V2 = [number, number];

export const WIDTH: Record<RoadClass, number> = { trunk: 15, primary: 12, secondary: 10, tertiary: 8, minor: 6.5, service: 4.5 };
export const SIDEWALK: Record<RoadClass, number> = { trunk: 2.6, primary: 2.4, secondary: 2.2, tertiary: 2, minor: 1.6, service: 0 };
export const SPEED: Record<RoadClass, number> = { trunk: 13, primary: 11, secondary: 10, tertiary: 8.5, minor: 7, service: 4.5 };
const RANK: Record<RoadClass, number> = { trunk: 5, primary: 4, secondary: 3, tertiary: 2, minor: 1, service: 0 };

export interface Road {
  id: number;
  cls: RoadClass;
  hw: number; // half carriageway width
  sw: number; // sidewalk width
  oneway: boolean;
  isRoute: boolean;
  pts: V2[];
  cum: number[];
  len: number;
  /** Arc-length intervals cut out of the sidewalks (junction mouths). */
  cuts: Array<[number, number]>;
}
export interface Junction {
  id: number;
  x: number;
  z: number;
  arms: Array<{ road: Road; s: number; r: number }>;
  signal: boolean;
  /** Seconds added to the signal clock (so the rider's road turns green as the rider arrives). */
  offset: number;
  /** The road whose traffic moves in phase A. */
  axis: Road;
}
export interface Stop { s: number; junction: Junction; phaseA: boolean }
export interface Lane {
  id: number;
  road: Road;
  dir: 1 | -1;
  pts: V2[];
  cum: number[];
  len: number;
  v0: number;
  /**
   * Lanes a vehicle can carry on into at the END of this lane: the same street continuing (a tile edge
   * or a class change), else the exits of the junction the lane ends in, else (dead end inside the
   * corridor) the opposite lane, a U-turn.
   */
  next: Lane[];
  stops: Stop[];
  /** Junction boxes along the lane, in order: where the lane enters and leaves each, and the turns there. */
  junctions: LaneJunction[];
}
/** A turn out of a lane at a junction: onto `lane`, joining it at arc length `s` (the far mouth of the box). */
export interface LaneExit { lane: Lane; s: number; turn: 'left' | 'right' | 'straight' }
export interface LaneJunction {
  junction: Junction;
  /** Arc lengths on the lane where it enters and leaves the junction box (clamped to the lane). */
  sIn: number;
  sOut: number;
  /** The lane carries on through the box (its road continues on the far side). */
  through: boolean;
  /** Turns onto the other roads of the junction (only when the lane arrives from outside the box). */
  exits: LaneExit[];
  /** The signal stop line for this approach, if the junction is signalised. */
  stop: Stop | null;
}
/** A zebra crossing over `road` at arc length s, from kerb `a` (left of the road's direction) to kerb `b`. */
export interface Crossing { road: Road; s: number; junction: Junction; phaseA: boolean; a: V2; b: V2 }
export interface Walkway { pts: V2[]; cum: number[]; len: number; road: Road }

export interface Network {
  roads: Road[];
  route: Road;
  junctions: Junction[];
  lanes: Lane[];
  walkways: Walkway[];
  /** Zebra crossings (signalised junctions only, where roads.ts paints them). */
  crossings: Crossing[];
  /** Distance from a point to the nearest carriageway edge (negative inside a road). */
  roadClearance: (x: number, z: number) => number;
  /** Nearest road centreline to a point: distance and road. */
  nearest: (x: number, z: number) => { d: number; road: Road | null };
}

// ---------------------------------------------------------------------------
// Polyline helpers
// ---------------------------------------------------------------------------

export function cumulative(pts: V2[]): number[] {
  const c = [0];
  for (let i = 1; i < pts.length; i++) c.push(c[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]));
  return c;
}

/** Point and unit direction at arc length s. */
export function at(pts: V2[], cum: number[], s: number): { x: number; z: number; dx: number; dz: number; i: number } {
  const len = cum[cum.length - 1] ?? 0;
  const t = Math.max(0, Math.min(len, s));
  let lo = 1;
  let hi = pts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid]! < t) lo = mid + 1;
    else hi = mid;
  }
  const a = pts[lo - 1]!;
  const b = pts[lo]!;
  const seg = cum[lo]! - cum[lo - 1]! || 1;
  const f = (t - cum[lo - 1]!) / seg;
  const dx = (b[0] - a[0]) / seg;
  const dz = (b[1] - a[1]) / seg;
  return { x: a[0] + (b[0] - a[0]) * f, z: a[1] + (b[1] - a[1]) * f, dx, dz, i: lo - 1 };
}

/** The polyline between arc lengths s0 and s1. */
export function slice(pts: V2[], cum: number[], s0: number, s1: number): V2[] {
  const out: V2[] = [];
  const a = at(pts, cum, s0);
  out.push([a.x, a.z]);
  for (let i = 0; i < pts.length; i++) if (cum[i]! > s0 && cum[i]! < s1) out.push(pts[i]!);
  const b = at(pts, cum, s1);
  out.push([b.x, b.z]);
  return out;
}

/**
 * A checker for "does this building footprint reach the rider's road?": true when the polygon contains
 * a point of the polyline, or comes within `reach` metres of it (carriageway half width + margin).
 * Unlike a nearest-road test it does not care which road is nearest, and it catches a route that
 * starts or runs INSIDE a footprint (no edge near the centreline). Pure; segments are bbox-filtered.
 */
export function footprintReachesLine(pts: V2[], reach: number): (ring: V2[]) => boolean {
  const segs: Array<[number, number, number, number, number, number, number, number]> = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, az] = pts[i]!;
    const [bx, bz] = pts[i + 1]!;
    segs.push([ax, az, bx, bz, Math.min(ax, bx) - reach, Math.max(ax, bx) + reach, Math.min(az, bz) - reach, Math.max(az, bz) + reach]);
  }
  const ptSeg = (x: number, z: number, ax: number, az: number, bx: number, bz: number) => {
    const vx = bx - ax;
    const vz = bz - az;
    const L = vx * vx + vz * vz;
    const t = L > 0 ? Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / L)) : 0;
    return Math.hypot(ax + vx * t - x, az + vz * t - z);
  };
  const cross = (ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number) => {
    const o = (px: number, pz: number, qx: number, qz: number, rx: number, rz: number) => Math.sign((qx - px) * (rz - pz) - (qz - pz) * (rx - px));
    return o(ax, az, bx, bz, cx, cz) * o(ax, az, bx, bz, dx, dz) < 0 && o(cx, cz, dx, dz, ax, az) * o(cx, cz, dx, dz, bx, bz) < 0;
  };
  const inside = (x: number, z: number, ring: V2[]) => {
    let c = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, zi] = ring[i]!;
      const [xj, zj] = ring[j]!;
      if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
    }
    return c;
  };
  return (ring) => {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of ring) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    for (const [ax, az, bx, bz, sx0, sx1, sz0, sz1] of segs) {
      if (sx1 < minX || sx0 > maxX || sz1 < minZ || sz0 > maxZ) continue;
      if (inside(ax, az, ring) || inside(bx, bz, ring)) return true;
      for (let k = 0; k < ring.length; k++) {
        const [px, pz] = ring[k]!;
        const [qx, qz] = ring[(k + 1) % ring.length]!;
        if (cross(ax, az, bx, bz, px, pz, qx, qz)) return true;
        if (ptSeg(px, pz, ax, az, bx, bz) < reach || ptSeg(ax, az, px, pz, qx, qz) < reach || ptSeg(bx, bz, px, pz, qx, qz) < reach) return true;
      }
    }
    return false;
  };
}

/** Nearest point of a polyline to (x, z): its arc length and distance. */
export function project(pts: V2[], cum: number[], x: number, z: number): { s: number; d: number } {
  let best = Infinity;
  let bs = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const r = segDist(x, z, pts[i]![0], pts[i]![1], pts[i + 1]![0], pts[i + 1]![1]);
    if (r.d < best) {
      best = r.d;
      bs = cum[i]! + (cum[i + 1]! - cum[i]!) * r.t;
    }
  }
  return { s: bs, d: best };
}

/**
 * Nearest point of a polyline to (x, z), searched only within [sLo, sHi] of arc length: a stop line
 * mapped from a road onto its lane (or onto the rider's path) must land on the same stretch, never on
 * another part of a route that loops back past it.
 */
export function projectNear(pts: V2[], cum: number[], x: number, z: number, sLo: number, sHi: number): { s: number; d: number } {
  let best = { s: Math.max(0, Math.min(cum[cum.length - 1] ?? 0, sLo)), d: Infinity };
  for (let i = 0; i + 1 < pts.length; i++) {
    if (cum[i + 1]! < sLo || cum[i]! > sHi) continue;
    const [ax, az] = pts[i]!;
    const [bx, bz] = pts[i + 1]!;
    const vx = bx - ax;
    const vz = bz - az;
    const L = vx * vx + vz * vz;
    const t = L > 0 ? Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / L)) : 0;
    const d = Math.hypot(ax + vx * t - x, az + vz * t - z);
    if (d < best.d) best = { s: Math.max(sLo, Math.min(sHi, cum[i]! + t * Math.sqrt(L))), d };
  }
  return best;
}

/** Offset a polyline sideways (positive = left of the direction of travel), with mitred corners. */
export function offset(pts: V2[], d: number): V2[] {
  const n = pts.length;
  const out: V2[] = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i]!;
    const a = pts[Math.max(0, i - 1)]!;
    const b = pts[Math.min(n - 1, i + 1)]!;
    let nx = 0;
    let nz = 0;
    // Left of travel in x-east, z-south: (dz, -dx).
    if (i > 0) {
      const l = Math.hypot(p[0] - a[0], p[1] - a[1]) || 1;
      nx += (p[1] - a[1]) / l;
      nz += -(p[0] - a[0]) / l;
    }
    if (i < n - 1) {
      const l = Math.hypot(b[0] - p[0], b[1] - p[1]) || 1;
      nx += (b[1] - p[1]) / l;
      nz += -(b[0] - p[0]) / l;
    }
    const l = Math.hypot(nx, nz) || 1;
    nx /= l;
    nz /= l;
    // Mitre: lengthen at bends, capped so hairpins do not spike.
    let k = 1;
    if (i > 0 && i < n - 1) {
      const l1 = Math.hypot(p[0] - a[0], p[1] - a[1]) || 1;
      const cos = ((p[1] - a[1]) / l1) * nx + (-(p[0] - a[0]) / l1) * nz;
      k = 1 / Math.max(0.5, cos);
    }
    out.push([p[0] + nx * d * k, p[1] + nz * d * k]);
  }
  return out;
}

function simplify(pts: V2[], minGap = 0.8): V2[] {
  const out: V2[] = [pts[0]!];
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i]!;
    const q = out[out.length - 1]!;
    if (Math.hypot(p[0] - q[0], p[1] - q[1]) >= minGap || i === pts.length - 1) out.push(p);
  }
  return out;
}

const segDist = (x: number, z: number, ax: number, az: number, bx: number, bz: number) => {
  const ex = bx - ax;
  const ez = bz - az;
  const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez || 1)));
  return { d: Math.hypot(ax + t * ex - x, az + t * ez - z), t };
};

function segIntersect(a: V2, b: V2, c: V2, d: V2): { t: number; u: number } | null {
  const r0 = b[0] - a[0];
  const r1 = b[1] - a[1];
  const s0 = d[0] - c[0];
  const s1 = d[1] - c[1];
  const den = r0 * s1 - r1 * s0;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((c[0] - a[0]) * s1 - (c[1] - a[1]) * s0) / den;
  const u = ((c[0] - a[0]) * r1 - (c[1] - a[1]) * r0) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? { t, u } : null;
}

/** A uniform grid of road segments for proximity queries. */
class SegGrid {
  private cells = new Map<string, Array<[Road, number]>>();
  constructor(private readonly cell = 40) {}
  add(road: Road) {
    for (let i = 0; i + 1 < road.pts.length; i++) {
      const [ax, az] = road.pts[i]!;
      const [bx, bz] = road.pts[i + 1]!;
      const pad = road.hw + road.sw + 2;
      for (let gx = Math.floor((Math.min(ax, bx) - pad) / this.cell); gx <= Math.floor((Math.max(ax, bx) + pad) / this.cell); gx++)
        for (let gz = Math.floor((Math.min(az, bz) - pad) / this.cell); gz <= Math.floor((Math.max(az, bz) + pad) / this.cell); gz++) {
          const k = `${gx},${gz}`;
          const l = this.cells.get(k);
          if (l) l.push([road, i]);
          else this.cells.set(k, [[road, i]]);
        }
    }
  }
  near(x: number, z: number): Array<[Road, number]> {
    return this.cells.get(`${Math.floor(x / this.cell)},${Math.floor(z / this.cell)}`) ?? [];
  }
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

export function buildNetwork(lines: RoadLine[], routePts: V2[]): Network {
  let nextId = 0;
  const mk = (cls: RoadClass, pts: V2[], oneway: boolean, isRoute: boolean): Road => {
    const cum = cumulative(pts);
    return { id: nextId++, cls, hw: WIDTH[cls] / 2, sw: SIDEWALK[cls], oneway, isRoute, pts, cum, len: cum[cum.length - 1] ?? 0, cuts: [] };
  };

  // The rider's road takes the most common class of the mapped roads it runs along.
  const routeLine = simplify(routePts, 1.5);
  const tmpRoute = mk('minor', routeLine, false, true);
  const routeGrid = new SegGrid(40);
  routeGrid.add(tmpRoute);
  const nearRoute = (x: number, z: number) => {
    let best = Infinity;
    let dir: V2 = [0, 0];
    for (const [, i] of routeGrid.near(x, z)) {
      const a = routeLine[i]!;
      const b = routeLine[i + 1]!;
      const r = segDist(x, z, a[0], a[1], b[0], b[1]);
      if (r.d < best) {
        best = r.d;
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        dir = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
      }
    }
    return { d: best, dir };
  };
  // Two passes: the first finds the route street's class from the mapped roads it runs along, the
  // second keeps only the roads that are really separate streets. A parallel road close enough that its
  // carriageway or sidewalk would overlap the route's own street is part of it (the other carriageway
  // of a dual road, or the same street mapped twice) and is dropped: kept, its sidewalk would become a
  // paved strip down the middle of the route, under the rider.
  const split = (reachOf: (line: RoadLine) => number) => {
    const votes = new Map<RoadClass, number>();
    const kept: Array<{ cls: RoadClass; oneway: boolean; pts: V2[] }> = [];
    for (const line of lines) {
      const pts: V2[] = [];
      for (let i = 0; i + 1 < line.pts.length; i += 2) pts.push([line.pts[i]!, line.pts[i + 1]!]);
      const reach = reachOf(line);
      let piece: V2[] = [];
      const flush = () => {
        if (piece.length >= 2) kept.push({ cls: line.cls, oneway: line.oneway, pts: simplify(piece) });
        piece = [];
      };
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i]!;
        const b = pts[i + 1]!;
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const ra = nearRoute(a[0], a[1]);
        const rb = nearRoute(b[0], b[1]);
        const parallel = Math.abs(((b[0] - a[0]) / l) * ra.dir[0] + ((b[1] - a[1]) / l) * ra.dir[1]) > 0.9;
        if (ra.d < reach && rb.d < reach && parallel) {
          votes.set(line.cls, (votes.get(line.cls) ?? 0) + l);
          flush();
          continue;
        }
        if (!piece.length) piece.push(a);
        piece.push(b);
      }
      flush();
    }
    return { votes, kept };
  };
  const first = split((line) => (line.oneway ? 20 : 7));
  let routeCls: RoadClass = 'minor';
  let best = 0;
  for (const [c, v] of first.votes) if (v > best && c !== 'service') [routeCls, best] = [c, v];
  const { kept } = split((line) =>
    Math.max(line.oneway ? 20 : 7, WIDTH[routeCls] / 2 + SIDEWALK[routeCls] + WIDTH[line.cls] / 2 + SIDEWALK[line.cls] + 0.5),
  );
  const route = mk(routeCls, routeLine, false, true);
  const roads: Road[] = [route, ...kept.filter((k) => cumulative(k.pts).at(-1)! > 4).map((k) => mk(k.cls, k.pts, k.oneway, false))];

  const grid = new SegGrid(40);
  for (const r of roads) grid.add(r);

  // ---- Junctions: crossings, plus T-ends that stop on another road ----
  const raw: Array<{ x: number; z: number; hits: Array<{ road: Road; s: number }> }> = [];
  for (const a of roads) {
    for (let i = 0; i + 1 < a.pts.length; i++) {
      const p = a.pts[i]!;
      const q = a.pts[i + 1]!;
      const seen = new Set<string>();
      for (const [b, j] of [...grid.near(p[0], p[1]), ...grid.near(q[0], q[1])]) {
        if (b.id <= a.id) continue;
        const key = `${b.id}:${j}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const hit = segIntersect(p, q, b.pts[j]!, b.pts[j + 1]!);
        if (!hit) continue;
        const x = p[0] + (q[0] - p[0]) * hit.t;
        const z = p[1] + (q[1] - p[1]) * hit.t;
        raw.push({ x, z, hits: [{ road: a, s: a.cum[i]! + (a.cum[i + 1]! - a.cum[i]!) * hit.t }, { road: b, s: b.cum[j]! + (b.cum[j + 1]! - b.cum[j]!) * hit.u }] });
      }
    }
    // A road that ends on (or just short of) another road meets it there.
    for (const end of [0, a.pts.length - 1]) {
      const [x, z] = a.pts[end]!;
      for (const [b, j] of grid.near(x, z)) {
        if (b === a) continue;
        const r = segDist(x, z, b.pts[j]![0], b.pts[j]![1], b.pts[j + 1]![0], b.pts[j + 1]![1]);
        if (r.d > b.hw + 3) continue;
        // Continuation of the same street across a tile edge: not a junction.
        const bEnd = (j === 0 && r.t < 0.05) || (j === b.pts.length - 2 && r.t > 0.95);
        if (bEnd && b.cls === a.cls) continue;
        // Two streets meeting end to end in a straight line are one street changing class (or
        // split by the data), not a junction: no box, no signal, no turning traffic there.
        if (bEnd) {
          const da = at(a.pts, a.cum, end === 0 ? 0.5 : a.len - 0.5);
          const db = at(b.pts, b.cum, j === 0 ? 0.5 : b.len - 0.5);
          if (Math.abs(da.dx * db.dx + da.dz * db.dz) > 0.9) continue;
        }
        const sb = b.cum[j]! + (b.cum[j + 1]! - b.cum[j]!) * r.t;
        const pb = at(b.pts, b.cum, sb);
        raw.push({ x: pb.x, z: pb.z, hits: [{ road: a, s: a.cum[end]! }, { road: b, s: sb }] });
      }
    }
  }
  // Merge junction points closer than 9 m.
  const junctions: Junction[] = [];
  for (const r of raw) {
    let j = junctions.find((k) => Math.hypot(k.x - r.x, k.z - r.z) < 9);
    if (!j) {
      j = { id: junctions.length, x: r.x, z: r.z, arms: [], signal: false, offset: 0, axis: r.hits[0]!.road };
      junctions.push(j);
    }
    for (const h of r.hits) if (!j.arms.some((a) => a.road === h.road && Math.abs(a.s - h.s) < 9)) j.arms.push({ ...h, r: 0 });
  }
  for (const j of junctions) {
    for (const arm of j.arms) {
      const others = j.arms.filter((o) => o.road !== arm.road);
      const reach = Math.max(0, ...others.map((o) => o.road.hw + o.road.sw));
      arm.r = reach + 1.2;
      arm.road.cuts.push([arm.s - arm.r, arm.s + arm.r]);
    }
    // The rider's road moves in phase A wherever it passes.
    j.axis = j.arms.find((a) => a.road.isRoute)?.road ?? j.arms.reduce((m, a) => (RANK[a.road.cls] > RANK[m.road.cls] ? a : m)).road;
    const ranks = j.arms.map((a) => RANK[a.road.cls]).sort((a, b) => b - a);
    const distinct = new Set(j.arms.map((a) => a.road.id)).size;
    // Signals only where busy roads cross: the rider's road meeting a tertiary-or-bigger road, or two
    // secondary-or-bigger roads. (Simulated: open data rarely maps signals here.)
    const onRoute = j.arms.some((a) => a.road.isRoute);
    const crossRank = Math.max(0, ...j.arms.filter((a) => !a.road.isRoute).map((a) => RANK[a.road.cls]));
    // Legs: approaches into the box (a road passing through gives two, a road ending gives one).
    // A signal needs a real crossing or T (three legs or more), never a bend or a mid-block point.
    const legs = j.arms.reduce((n, a) => n + (a.s - a.r > 4 ? 1 : 0) + (a.s + a.r < a.road.len - 4 ? 1 : 0), 0);
    j.signal = distinct >= 2 && legs >= 3 && (onRoute ? crossRank >= 2 && RANK[j.axis.cls] >= 1 : (ranks[1] ?? 0) >= 3);
  }
  // No two signals closer than 150 m: keep the busier junction.
  const sig = junctions.filter((j) => j.signal).sort((a, b) => Math.max(...b.arms.map((x) => RANK[x.road.cls])) - Math.max(...a.arms.map((x) => RANK[x.road.cls])));
  const keptSignals: Junction[] = [];
  for (const j of sig) {
    if (keptSignals.some((k) => Math.hypot(k.x - j.x, k.z - j.z) < 150)) j.signal = false;
    else keptSignals.push(j);
  }
  for (const r of roads) {
    r.cuts.sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [];
    for (const c of r.cuts) {
      const last = merged[merged.length - 1];
      if (last && c[0] <= last[1]) last[1] = Math.max(last[1], c[1]);
      else merged.push([c[0], c[1]]);
    }
    r.cuts = merged;
  }

  // ---- Lanes (keep left) ----
  const lanes: Lane[] = [];
  for (const road of roads) {
    if (road.cls === 'service' || road.len < 12) continue;
    const dirs: Array<1 | -1> = road.oneway ? [1] : [1, -1];
    for (const dir of dirs) {
      const base = dir === 1 ? road.pts : [...road.pts].reverse();
      // Keep left: a two-way road's lane is the middle of the left half; a wide one-way road's single lane
      // still keeps to the left of the carriageway.
      const pts = road.oneway ? (road.hw > 4.5 ? offset(base, road.hw / 4) : base) : offset(base, road.hw / 2);
      const cum = cumulative(pts);
      const len = cum[cum.length - 1] ?? 0;
      const stops: Stop[] = [];
      for (const j of junctions) {
        if (!j.signal) continue;
        for (const arm of j.arms) {
          if (arm.road !== road) continue;
          // The stop line is 0.8 m outside the junction mouth on the ROAD (the zebra lies inside the
          // mouth, roads.ts), mapped onto this lane by projection: the lane is an offset of the road,
          // so on a curvy road its arc length differs from the road's and must not be reused.
          const sRoad = arm.s - dir * (arm.r + 0.8);
          if (sRoad < 0 || sRoad > road.len) continue;
          const p = at(road.pts, road.cum, sRoad);
          const guess = dir === 1 ? sRoad : road.len - sRoad;
          const stopAt = projectNear(pts, cum, p.x, p.z, guess - 25, guess + 25).s;
          if (stopAt > 2) stops.push({ s: stopAt, junction: j, phaseA: approachPhaseA(j, road, arm.s, arm.r, dir === 1 ? -1 : 1) });
        }
      }
      stops.sort((a, b) => a.s - b.s);
      lanes.push({ id: lanes.length, road, dir, pts, cum, len, v0: SPEED[road.cls], next: [], stops, junctions: [] });
    }
  }
  // ---- Junction boxes on every lane, and the turns between lanes (only at junctions) ----
  const byRoad = new Map<Road, Lane[]>();
  for (const l of lanes) byRoad.set(l.road, [...(byRoad.get(l.road) ?? []), l]);
  /** Where a lane crosses a junction arm: arc length of the junction centre on the lane. */
  const centreOn = (l: Lane, j: Junction) => project(l.pts, l.cum, j.x, j.z);
  for (const j of junctions) {
    for (const arm of j.arms) {
      for (const l of byRoad.get(arm.road) ?? []) {
        const c = centreOn(l, j);
        if (c.d > arm.road.hw + 6) continue;
        const sIn = Math.max(0, c.s - arm.r);
        const sOut = Math.min(l.len, c.s + arm.r);
        const arrives = c.s - arm.r > 2;
        const lj: LaneJunction = { junction: j, sIn, sOut, through: c.s + arm.r < l.len - 3, exits: [], stop: l.stops.find((st) => st.junction === j) ?? null };
        if (arrives) {
          const inDir = at(l.pts, l.cum, sIn);
          for (const other of j.arms) {
            if (other.road === arm.road) continue;
            for (const m of byRoad.get(other.road) ?? []) {
              const cm = centreOn(m, j);
              if (cm.d > other.road.hw + 6) continue;
              const sm = cm.s + other.r;
              if (sm > m.len - 8) continue; // that road ends here: nothing to turn into
              const outDir = at(m.pts, m.cum, sm);
              const dot = inDir.dx * outDir.dx + inDir.dz * outDir.dz;
              if (dot < -0.5) continue; // no U-turns at junctions
              const cross = inDir.dx * outDir.dz - inDir.dz * outDir.dx; // < 0: left (x east, z south)
              lj.exits.push({ lane: m, s: sm, turn: dot > 0.8 ? 'straight' : cross < 0 ? 'left' : 'right' });
            }
          }
        }
        l.junctions.push(lj);
      }
    }
  }
  for (const l of lanes) {
    l.junctions.sort((a, b) => a.sIn - b.sIn);
    const e = l.pts[l.pts.length - 1]!;
    const eDir = at(l.pts, l.cum, l.len - 0.5);
    // The same street carrying on (end meets start, same heading): not "any lane that starts nearby".
    const cont = lanes.filter((m) => {
      if (m === l || m.road === l.road) return false;
      const s = m.pts[0]!;
      if (Math.hypot(s[0] - e[0], s[1] - e[1]) > 3.5) return false;
      const sDir = at(m.pts, m.cum, 0.5);
      return eDir.dx * sDir.dx + eDir.dz * sDir.dz > 0.7;
    });
    const endJ = l.junctions.find((lj) => !lj.through && lj.exits.length);
    l.next = cont.length ? cont : endJ ? endJ.exits.map((x) => x.lane) : lanes.filter((m) => m.road === l.road && m.dir !== l.dir); // dead end: U-turn
  }

  // ---- Walkways: sidewalk centrelines, both sides, between junction mouths ----
  const walkways: Walkway[] = [];
  for (const road of roads) {
    if (road.sw <= 0) continue;
    let s = 0;
    const spans: Array<[number, number]> = [];
    for (const [c0, c1] of road.cuts) {
      if (c0 > s + 6) spans.push([s, Math.min(road.len, c0)]);
      s = Math.max(s, c1);
    }
    if (road.len > s + 6) spans.push([s, road.len]);
    for (const [s0, s1] of spans) {
      const part = slice(road.pts, road.cum, s0, s1);
      for (const side of [1, -1]) {
        const pts = offset(part, side * (road.hw + road.sw / 2));
        const cum = cumulative(pts);
        walkways.push({ pts, cum, len: cum[cum.length - 1] ?? 0, road });
      }
    }
  }

  const roadClearance = (x: number, z: number) => {
    let best = Infinity;
    for (const [r, i] of grid.near(x, z)) {
      const a = r.pts[i]!;
      const b = r.pts[i + 1]!;
      best = Math.min(best, segDist(x, z, a[0], a[1], b[0], b[1]).d - r.hw);
    }
    return best;
  };

  const nearest = (x: number, z: number) => {
    let d = Infinity;
    let road: Road | null = null;
    for (const [r, i] of grid.near(x, z)) {
      const a = r.pts[i]!;
      const b = r.pts[i + 1]!;
      const k = segDist(x, z, a[0], a[1], b[0], b[1]).d;
      if (k < d) [d, road] = [k, r];
    }
    return { d, road };
  };

  // ---- Zebra crossings: same rule as the paint in roads.ts ----
  const crossings: Crossing[] = [];
  for (const j of junctions) {
    if (!j.signal) continue;
    for (const arm of j.arms) {
      const road = arm.road;
      if (road.hw * 2 < 6) continue;
      for (const sgn of [-1, 1]) {
        const sz = arm.s + sgn * (arm.r - 1.6);
        if (sz < 1 || sz > road.len - 1) continue;
        const p = at(road.pts, road.cum, sz);
        const off = road.hw + Math.max(0.6, road.sw / 2);
        crossings.push({
          road, s: sz, junction: j, phaseA: approachPhaseA(j, road, arm.s, arm.r, sgn as -1 | 1),
          a: [p.x + p.dz * off, p.z - p.dx * off],
          b: [p.x - p.dz * off, p.z + p.dx * off],
        });
      }
    }
  }

  return { roads, route, junctions, lanes, walkways, crossings, roadClearance, nearest };
}

/** Is arc length s inside one of the road's junction cuts? */
export const inCut = (road: Road, s: number, pad = 0) => road.cuts.some(([a, b]) => s > a - pad && s < b + pad);

/** Signal phase for one approach at server time `t` (seconds). */
export const CYCLE = 40;
/**
 * Seconds of red left for traffic in this phase at time t (0 when it is not red): how long people
 * on foot may still safely be on a crossing over that road.
 */
/**
 * The signal phase of traffic arriving at junction `j` along `road` from its lower-s side (side −1)
 * or its higher-s side (side +1). Phases go by DIRECTION, not by road name: a road that turns inside
 * the junction (the rider's route often does) has two perpendicular legs there, and they must not
 * share a green. Phase A is the axis road's leg arriving from its lower-s side and every leg within
 * 45° of that line (both ways); the perpendicular legs are phase B. Two conflicting (crossing)
 * approaches therefore never get green together, and the stop lines, the zebra crossings and the
 * lamps all read this one function.
 */
export function approachPhaseA(j: Junction, road: Road, armS: number, armR: number, side: -1 | 1): boolean {
  const legDir = (r: Road, s0: number, rr: number, sd: -1 | 1): V2 => {
    const s = Math.max(0, Math.min(r.len, s0 + sd * (rr + 6)));
    const p = at(r.pts, r.cum, s);
    const dx = p.x - j.x;
    const dz = p.z - j.z;
    const l = Math.hypot(dx, dz);
    if (l > 0.5) return [dx / l, dz / l];
    const q = at(r.pts, r.cum, s0); // leg too short to measure: the road's own direction there
    return [q.dx, q.dz];
  };
  const ax = j.arms.find((a) => a.road === j.axis) ?? j.arms[0]!;
  // The axis leg on its lower-s side; if the axis road starts in the junction, its higher-s leg.
  const axSide: -1 | 1 = ax.s - ax.r - 6 > 0 ? -1 : 1;
  const a = legDir(ax.road, ax.s, ax.r, axSide);
  const b = legDir(road, armS, armR, side);
  return Math.abs(a[0] * b[0] + a[1] * b[1]) > Math.SQRT1_2;
}

export function redLeft(j: Junction, phaseA: boolean, t: number): number {
  const u = (((t + j.offset) % CYCLE) + CYCLE) % CYCLE;
  if (phaseA) return u >= 19 ? CYCLE - u : 0; // A: green 0–16, amber 16–19, red 19–40
  if (u >= 39) return CYCLE - u + 20; // B: red 39–40 and 0–20, green 20–36, amber 36–39
  return u < 20 ? 20 - u : 0;
}

export function signalState(j: Junction, phaseA: boolean, t: number): 'green' | 'amber' | 'red' {
  const u = (((t + j.offset) % CYCLE) + CYCLE) % CYCLE;
  const g0 = phaseA ? 0 : 20;
  const k = u - g0;
  if (k >= 0 && k < 16) return 'green';
  if (k >= 16 && k < 19) return 'amber';
  return 'red';
}
