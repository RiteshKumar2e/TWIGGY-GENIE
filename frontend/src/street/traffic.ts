/**
 * Simulated traffic on the real road network (nothing here is live data; a visit is seeded per order so
 * it always starts the same way).
 *
 * Architecture
 *  - Colliders: every vehicle is an oriented box fitted to its loaded model after scaling (measured, not
 *    a table of guesses); a scooter's box includes its rider. The delivery rider + scooter is one box,
 *    pedestrians are small squares. All of them go into a uniform spatial hash rebuilt every frame
 *    (collide.ts), so every query only touches nearby objects.
 *  - Following: each vehicle sweeps its own box forward along the way it is going to drive (its lane,
 *    the turn it has chosen, the lane after) and takes the first thing it would touch as its leader:
 *    a car ahead, a car merging or crossing in a junction, the rider, a person on a crossing. The gap
 *    feeds the Intelligent Driver Model (to the leader's real rear bumper, so a bus keeps a bus length).
 *  - Collision-aware movement: the step the model asks for is checked before it is applied, in sub-steps
 *    for long frames; a step that would push the box into anything is cut short. Vehicles slow, stop,
 *    wait and resume; nothing is moved through and corrected afterwards.
 *  - Junctions: a vehicle reserves its movement through a junction box before it enters. Movements whose
 *    paths come within a vehicle width of each other conflict; a conflicting movement waits for the box
 *    to clear. Signals gate the approach (green / amber / red); among vehicles about to enter, the bigger
 *    road and straight-on movements go first, with waiting time as a tie-breaker that ages, so nothing
 *    waits for ever. The delivery rider holds the box ahead of them, so crossing and turning traffic
 *    yields to the rider's corridor. A vehicle only enters when its exit has room (no blocking the box).
 *  - Spawning: only on lanes, outside junction boxes, with clearance from every collider, away from the
 *    rider and preferably out of the camera's view; recycling happens out of view.
 *  - A last-resort safety net (move a vehicle that still overlaps something for seconds) is kept and
 *    counted; ?streetdebug exposes it with per-vehicle behaviour states and timings (window.__traffic).
 */
import * as THREE from 'three';
import { prepare, type AssetId, type Prepared } from './assets';
import { rng } from './builder';
import { buildProxy, farAt, planProxy, type ProxyPlan } from './farProxy';
import { procVehicle, varyProc, type ProcKind } from './vehicles';
import { at, cumulative, signalState, slice, type Junction, type Lane, type LaneExit, type LaneJunction, type Network, type V2 } from './network';
import { box, pen, SpatialHash, type Box } from './collide';

/**
 * `length` is the real-world length the model is scaled to; `width` the real-world width. The stock
 * models are toy-proportioned (Kenney cars are 0.59 as wide as long, the bus 0.43): scaled to a real
 * length they came out 2.6 m wide cars and a 4.7 m wide bus that could not fit a lane. They are now
 * narrowed across (x only: wheels turn about x, so they stay round) to the real width.
 */
interface Kind { id: AssetId | ProcKind; length: number; width?: number; weight: number; mainOnly?: boolean; wheelAxis: 'x' | 'z'; wheelR: number; maxV: number; two?: boolean }
const KINDS: Kind[] = [
  { id: 'car-sedan', length: 4.4, width: 1.85, weight: 22, wheelAxis: 'x', wheelR: 0.31, maxV: 1 },
  { id: 'car-hatchback-sports', length: 3.9, width: 1.75, weight: 20, wheelAxis: 'x', wheelR: 0.3, maxV: 1 },
  { id: 'car-suv', length: 4.6, width: 1.95, weight: 14, wheelAxis: 'x', wheelR: 0.36, maxV: 1 },
  { id: 'car-taxi', length: 4.4, width: 1.85, weight: 10, wheelAxis: 'x', wheelR: 0.31, maxV: 1 },
  { id: 'car-van', length: 4.9, width: 2.0, weight: 7, wheelAxis: 'x', wheelR: 0.33, maxV: 0.9 },
  { id: 'car-delivery', length: 6, width: 2.2, weight: 6, wheelAxis: 'x', wheelR: 0.4, maxV: 0.85 },
  { id: 'car-truck', length: 7.2, width: 2.45, weight: 5, mainOnly: true, wheelAxis: 'x', wheelR: 0.48, maxV: 0.75 },
  { id: 'car-garbage-truck', length: 7.5, width: 2.5, weight: 2, mainOnly: true, wheelAxis: 'x', wheelR: 0.48, maxV: 0.7 },
  { id: 'bus', length: 10.5, width: 2.6, weight: 6, mainOnly: true, wheelAxis: 'z', wheelR: 0.5, maxV: 0.8 },
  // Two-wheelers and autos: most of the traffic on an Indian street (procedural, vehicles.ts).
  { id: 'proc-scooter', length: 1.8, weight: 34, wheelAxis: 'x', wheelR: 0.24, maxV: 0.85, two: true },
  { id: 'proc-motorcycle', length: 2.0, weight: 26, wheelAxis: 'x', wheelR: 0.3, maxV: 1, two: true },
  { id: 'proc-auto', length: 2.7, weight: 18, wheelAxis: 'x', wheelR: 0.22, maxV: 0.7 },
];
const isProc = (id: string): id is ProcKind => id.startsWith('proc-');
/** Bus liveries, [lower body, upper body and roof] (sRGB): state-transport greens, reds and blues. */
const BUS_LIVERIES: Array<[number, number]> = [
  [0x2f7d4f, 0xe7dcc0],
  [0xa8322a, 0xe9dfc6],
  [0x2b5c8f, 0xdfe4e8],
  [0xd9822b, 0xece3cc],
];

/** A collider fitted to the model: half length / half width of its ground footprint, and the footprint centre in the model's frame. */
interface Dims { hl: number; hw: number; cx: number; cz: number }

/** Behaviour states (exposed under ?streetdebug). */
export type VState = 'cruising' | 'following' | 'slowing' | 'stopped' | 'waiting-signal' | 'yielding' | 'turning' | 'resuming' | 'despawning';

const B = 3; // comfortable deceleration (IDM b)
const BMAX = 8; // hard braking limit

/** A path a vehicle can be on: a lane, or a connector curve from one lane into another. */
interface Path {
  pts: V2[];
  cum: number[];
  len: number;
  lane: Lane | null;
  /** Connector only: the lane it leaves and where, the lane it joins and where, the junction it turns in. */
  from: Lane | null;
  sFrom: number;
  to: Lane | null;
  sTo: number;
  lj: LaneJunction | null;
}

/** A movement through a junction box: the centreline it sweeps, for conflict tests. */
interface Move { key: string; from: Lane; poly: V2[]; width: number; straight: boolean; rank: number }

interface Vehicle {
  id: number;
  kind: Kind;
  dims: Dims;
  obj: THREE.Object3D;
  wheels: THREE.Object3D[];
  /** The full model's parts, and its merged far version (farProxy.ts), shown beyond ~70 m. */
  detail: THREE.Object3D[];
  far: THREE.Group;
  isFar: boolean;
  active: boolean;
  path: Path;
  s: number;
  v: number;
  /** On a lane: the turn chosen at the next junction (null = straight on) and where it starts. */
  turn: Path | null;
  turnAt: number;
  /** The junction the current choice is for. */
  decided: LaneJunction | null;
  /** Next lane at the end of the current lane (continuation or U-turn), when no junction turn is chosen. */
  endNext: Lane | null;
  /** Junction reservation held, and where the vehicle releases it (rear clear of the box). */
  hold: { j: Junction; move: Move; lane: Lane; sClear: number } | null;
  r: () => number;
  spin: number;
  state: VState;
  /** Seconds waited (stopped) — ages the vehicle's right of way. */
  waitT: number;
  resumeT: number;
  react: number;
  startT: number;
  /** IDM parameters. */
  a: number;
  T: number;
  s0: number;
  /** Collider at the current pose. */
  box: Box;
  stuckT: number;
  blockedT: number;
  inJ: number | null;
  /** Sideways offset from the lane centre (+ = left, towards the kerb): making room for the rider to pass. */
  lat: number;
  /** Spawn generation (debug: tells a recycle from a jump). */
  gen: number;
}

/** An entry of the spatial hash: a vehicle, the rider, or a pedestrian. */
interface Obstacle { qstamp: number; box: Box; vx: number; vz: number; veh: Vehicle | null; tag: 'vehicle' | 'rider' | 'riderAhead' | 'ped' }

/** The delivery rider as traffic sees it: their lane and distance along it, world position, heading and speed. */
export interface RiderObstacle { lane: Lane | null; s: number; x: number; z: number; hx: number; hz: number; speed: number; /** Parked at the kerb (pickup, hand-over): traffic passes it. */ parked?: boolean }

export interface Traffic {
  group: THREE.Group;
  /** Advance the simulation. `t` is the server clock in seconds (signal phases), dt in seconds. */
  update: (dt: number, t: number, focus: THREE.Vector3, rider: RiderObstacle | null) => void;
  /** Is a vehicle on `lane` beside or within `fwd` metres ahead of `s`? The rider then filters past it. */
  laneBusy: (lane: Lane, s: number, fwd: number) => boolean;
  /**
   * The nearest vehicle ahead of arc length `s` on `lane`, within `range` metres: on the lane itself, on a
   * turn merging into it, or across it inside a junction box. `gap` is metres along the lane from `s`
   * to that vehicle's rear bumper (for a merging vehicle: its rear once on the lane; for a crossing
   * vehicle: the first point where its box enters the lane's band), never negative (0 = level with s).
   * `speed` is its speed along the lane in m/s (≥ 0), `kind` its model id. Null when the lane is clear.
   * `halfWidth` is the band either side of the lane centre that counts as "in the lane" (default 1.1 m).
   */
  lead: (lane: Lane, s: number, range: number, halfWidth?: number) => { gap: number; speed: number; kind: string } | null;
  /** Hide vehicles standing between the camera and the subject, so a queued truck never fills the view. */
  occlude: (cam: THREE.Vector3, focus: THREE.Vector3) => void;
  count: () => number;
  dispose: () => void;
}

const DEBUG = typeof location !== 'undefined' && new URLSearchParams(location.search).has('streetdebug');

export async function buildTraffic(net: Network, seed: number, lite: boolean, isAlive: () => boolean): Promise<Traffic> {
  const group = new THREE.Group();
  group.name = 'traffic';
  const r = rng(seed ^ 0x51f15e);
  const main = (l: Lane) => l.road.cls === 'trunk' || l.road.cls === 'primary' || l.road.cls === 'secondary' || l.road.isRoute;
  const RANKC: Record<string, number> = { trunk: 5, primary: 4, secondary: 3, tertiary: 2, minor: 1, service: 0 };

  // ── Models, and colliders measured from them ──
  const models = new Map<AssetId | ProcKind, Pick<Prepared, 'object'>>();
  const dimsOf = new Map<AssetId | ProcKind, Dims>();
  await Promise.all(
    KINDS.map(async (k) => {
      try {
        const object = isProc(k.id) ? procVehicle(k.id) : (await prepare(k.id, { length: k.length, faceZ: true })).object;
        if (k.width && !isProc(k.id)) {
          object.updateMatrixWorld(true);
          const w = new THREE.Box3().setFromObject(object).getSize(new THREE.Vector3()).x;
          if (w > k.width * 1.05) object.scale.x *= k.width / w;
        }
        models.set(k.id, { object });
      } catch {
        /* missing model: that kind is skipped */
      }
    }),
  );
  if (!isAlive()) return { group, update: () => {}, laneBusy: () => false, lead: () => null, occlude: () => {}, count: () => 0, dispose: () => {} };
  for (const [id, m] of models) {
    m.object.updateMatrixWorld(true);
    const b = new THREE.Box3().setFromObject(m.object);
    // The footprint in the model's own frame (vehicles drive along +z). Mirrors and handlebars count.
    dimsOf.set(id, { hl: (b.max.z - b.min.z) / 2, hw: (b.max.x - b.min.x) / 2, cx: (b.max.x + b.min.x) / 2, cz: (b.max.z + b.min.z) / 2 });
  }
  const kinds = KINDS.filter((k) => models.has(k.id));

  // Lanes worth driving on, weighted by length for spawning.
  const lanes = net.lanes.filter((l) => l.len > 20);
  const laneW: number[] = [];
  let laneTotal = 0;
  for (const l of lanes) laneW.push((laneTotal += l.len));

  // ── Paths ──
  const shared = new Map<Lane, Path>();
  function sharedLanePath(l: Lane): Path {
    let p = shared.get(l);
    if (!p) shared.set(l, (p = { pts: l.pts, cum: l.cum, len: l.len, lane: l, from: null, sFrom: 0, to: null, sTo: 0, lj: null }));
    return p;
  }
  const connCache = new Map<string, Path>();
  /** A smooth curve from lane a at arc sa into lane b at arc sb (a junction turn, a continuation, or a U-turn). */
  function connector(a: Lane, sa: number, b: Lane, sb: number, lj: LaneJunction | null): Path {
    const key = `${a.id}@${sa.toFixed(1)}>${b.id}@${sb.toFixed(1)}`;
    let p = connCache.get(key);
    if (p) return p;
    const pa = at(a.pts, a.cum, sa);
    const pb = at(b.pts, b.cum, sb);
    const e: V2 = [pa.x, pa.z];
    const s: V2 = [pb.x, pb.z];
    const gap = Math.hypot(s[0] - e[0], s[1] - e[1]);
    const pts: V2[] = [];
    if (gap < 0.5) pts.push(e, s);
    else {
      // Cubic Bézier along both lanes' directions.
      const k = Math.max(2, gap * 0.5);
      const c1: V2 = [e[0] + pa.dx * k, e[1] + pa.dz * k];
      const c2: V2 = [s[0] - pb.dx * k, s[1] - pb.dz * k];
      const n = Math.max(6, Math.min(16, Math.ceil(gap / 1.5)));
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        const u = 1 - t;
        pts.push([
          u * u * u * e[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * s[0],
          u * u * u * e[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * s[1],
        ]);
      }
    }
    const cum = cumulative(pts);
    p = { pts, cum, len: cum[cum.length - 1] ?? 0, lane: null, from: a, sFrom: sa, to: b, sTo: sb, lj };
    connCache.set(key, p);
    return p;
  }

  // ── Pool ──
  const vehicles: Vehicle[] = [];
  const plans = new Map<AssetId | ProcKind, ProxyPlan>();
  const cap = lite ? 36 : 80;
  const firstLane = lanes[0] ?? net.lanes[0];
  for (let i = 0; i < cap && kinds.length && firstLane; i++) {
    let pick = r() * kinds.reduce((a, k) => a + k.weight, 0);
    const kind = kinds.find((k) => (pick -= k.weight) < 0) ?? kinds[0]!;
    const obj = models.get(kind.id)!.object.clone(true);
    if (isProc(kind.id)) varyProc(obj, kind.id, r);
    const wheels: THREE.Object3D[] = [];
    obj.traverse((o) => {
      if (/wheel/i.test(o.name)) wheels.push(o);
    });
    // Body colour variety on the plain cars (Kenney models share one palette texture: tint instead).
    if (kind.id === 'car-sedan' || kind.id === 'car-hatchback-sports' || kind.id === 'car-suv') {
      const tint = new THREE.Color().setHSL(r(), 0.15 + r() * 0.35, 0.45 + r() * 0.4);
      obj.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh && /body/i.test(m.name)) {
          m.material = (m.material as THREE.MeshStandardMaterial).clone();
          (m.material as THREE.MeshStandardMaterial).color.copy(tint);
          (m.material as THREE.Material).userData.perVehicle = true;
        }
      });
    }
    // Buses: a two-tone livery per bus, on the named paint materials (busmaterials.mjs).
    if (kind.id === 'bus') {
      const livery = BUS_LIVERIES[Math.floor(r() * BUS_LIVERIES.length)]!;
      const paint = new Map<THREE.Material, THREE.MeshStandardMaterial>();
      obj.traverse((o) => {
        const m = o as THREE.Mesh;
        const src = m.isMesh ? (m.material as THREE.MeshStandardMaterial) : null;
        const want = src?.name === 'paint-lower' ? livery[0] : src?.name === 'paint-upper' ? livery[1] : null;
        if (!src || want === null) return;
        let c = paint.get(src);
        if (!c) {
          c = src.clone();
          c.color.setHex(want);
          c.userData.perVehicle = true;
          paint.set(src, c);
        }
        m.material = c;
      });
    }
    // The far version: planned once per kind (same parts), built with this vehicle's own paint.
    let plan = plans.get(kind.id);
    if (!plan) plans.set(kind.id, (plan = planProxy(obj)));
    const detail = [...obj.children];
    const far = buildProxy(obj, plan);
    far.visible = false;
    obj.add(far);
    obj.visible = false;
    group.add(obj);
    // Each vehicle has its own seeded stream, so its choices do not depend on the others.
    const vr = rng(Math.floor(r() * 1e9));
    const two = !!kind.two;
    vehicles.push({
      id: i, kind, dims: dimsOf.get(kind.id)!, obj, wheels, detail, far, isFar: false, active: false,
      path: sharedLanePath(firstLane), s: 0, v: 0, turn: null, turnAt: Infinity, decided: null, endNext: null, hold: null,
      r: vr, spin: 0, state: 'cruising', waitT: 0, resumeT: 0,
      // Reaction time before moving off from a standstill: varied, so a queue does not start in sync.
      react: 0.35 + vr() * 1.1, startT: 0,
      a: (two ? 2.2 : kind.mainOnly ? 1.1 : 1.6) * (0.85 + vr() * 0.3),
      T: (two ? 1.0 : 1.3) * (0.85 + vr() * 0.35),
      s0: two ? 1.3 : kind.mainOnly ? 2.4 : 2.0,
      box: { ...box(), x: 1e9, z: 1e9 }, stuckT: 0, blockedT: 0, inJ: null, lat: 0, gen: 0,
    });
  }
  const obsOf = new Map<Vehicle, Obstacle>(vehicles.map((v) => [v, { qstamp: 0, box: v.box, vx: 0, vz: 0, veh: v, tag: 'vehicle' }]));
  const riderObs: Obstacle = { qstamp: 0, box: box(), vx: 0, vz: 0, veh: null, tag: 'rider' };
  // A forward-stretched copy of the rider's box: where the rider will be in about a second (crossing
  // and oncoming traffic keep out of it; traffic going the rider's way ignores it).
  const riderAhead: Obstacle = { qstamp: 0, box: box(), vx: 0, vz: 0, veh: null, tag: 'riderAhead' };
  const pedObs: Obstacle[] = [];
  const hash = new SpatialHash<Obstacle>(8);
  const found: Obstacle[] = [];
  /** Hash queries pad by the most a vehicle moves in one frame, since the hash is built once per frame. */
  const QPAD = 1.5;

  // ── Junction movements and reservations ──
  const moveCache = new Map<string, Move>();
  function moveOf(from: Lane, lj: LaneJunction, exit: LaneExit | null, conn: Path | null): Move {
    const key = `${from.id}:${lj.junction.id}:${exit ? `${exit.lane.id}` : 's'}`;
    let m = moveCache.get(key);
    if (m) return m;
    const poly = conn ? conn.pts : slice(from.pts, from.cum, lj.sIn, lj.sOut);
    m = { key, from, poly, width: 2.6, straight: !exit || exit.turn === 'straight', rank: RANKC[from.road.cls] ?? 0 };
    moveCache.set(key, m);
    return m;
  }
  const conflictCache = new Map<string, boolean>();
  /** Do two movements through the same box come within a vehicle width of each other? */
  function conflicts(a: Move, b: Move): boolean {
    if (a.from === b.from) return false; // same approach lane: they follow each other
    const key = a.key < b.key ? `${a.key}|${b.key}` : `${b.key}|${a.key}`;
    let c = conflictCache.get(key);
    if (c !== undefined) return c;
    c = false;
    const lim = (a.width + b.width) / 2;
    outer: for (let i = 0; i + 1 < a.poly.length; i++)
      for (let k = 0; k + 1 < b.poly.length; k++)
        if (segSeg(a.poly[i]!, a.poly[i + 1]!, b.poly[k]!, b.poly[k + 1]!) < lim) {
          c = true;
          break outer;
        }
    conflictCache.set(key, c);
    return c;
  }
  interface Ask { v: Vehicle; move: Move; prio: number }
  let riderNow: RiderObstacle | null = null;
  interface JState { holders: Set<Vehicle>; rider: Move | null; asks: Ask[]; prevAsks: Ask[] }
  const jstate = new Map<Junction, JState>();
  const js = (j: Junction) => {
    let s = jstate.get(j);
    if (!s) jstate.set(j, (s = { holders: new Set(), rider: null, asks: [], prevAsks: [] }));
    return s;
  };
  function release(v: Vehicle) {
    if (!v.hold) return;
    js(v.hold.j).holders.delete(v);
    v.hold = null;
  }

  // ── Debug counters ──
  const stats = {
    safetyNet: 0,
    safetyReasons: {} as Record<string, number>,
    frames: 0,
    updateMs: 0,
    queryMs: 0,
    maxUpdateMs: 0,
    denials: { signal: 0, conflict: 0, priority: 0, exit: 0, rider: 0 } as Record<string, number>,
    spawns: 0,
    spawnFails: 0,
    forcedEntries: 0,
    holderConflicts: 0,
    deadEnds: 0,
    visiblePops: 0,
  };
  const safety = (v: Vehicle, why: string) => {
    stats.safetyNet++;
    stats.safetyReasons[why] = (stats.safetyReasons[why] ?? 0) + 1;
    if (DEBUG) console.debug(`[traffic] safety net: ${v.kind.id} #${v.id} ${why}`);
  };

  // ── Pose helpers ──
  /**
   * Point and direction `d` metres along the way the vehicle is going to drive (negative: behind),
   * following its chosen turn and the lane after it.
   */
  function cursor(v: Vehicle, d: number): { x: number; z: number; dx: number; dz: number } {
    let s1 = v.s + d;
    const p = v.path;
    if (p.lane) {
      const end = v.turn ? v.turnAt : p.len;
      if (s1 <= end || (!v.turn && !v.endNext)) return at(p.pts, p.cum, Math.max(0, Math.min(p.len, s1)));
      s1 -= end;
      const c = v.turn ?? connector(p.lane, p.len, v.endNext!, 0, null);
      if (s1 <= c.len) return at(c.pts, c.cum, s1);
      const l = c.to!;
      return at(l.pts, l.cum, Math.min(l.len, c.sTo + s1 - c.len));
    }
    if (s1 <= p.len) return at(p.pts, p.cum, Math.max(0, s1));
    const l = p.to!;
    return at(l.pts, l.cum, Math.min(l.len, p.sTo + s1 - p.len));
  }
  /** Write the vehicle's collider at `d` metres along its way into `out` (heading from a short look-ahead). */
  function poseBox(v: Vehicle, d: number, out: Box, padL = 0, padW = 0): Box {
    const p = cursor(v, d);
    const q = cursor(v, d + 1.2);
    let fx = q.x - p.x;
    let fz = q.z - p.z;
    const l = Math.hypot(fx, fz);
    if (l > 1e-4) {
      fx /= l;
      fz /= l;
    } else {
      fx = p.dx;
      fz = p.dz;
    }
    const D = v.dims;
    // Model frame: +z forward; its +x maps to (fz, −fx) for rotation.y = atan2(fx, fz), which is also
    // the left of travel (x east, z south).
    const side = D.cx + (v.path.lane ? v.lat : 0);
    out.x = p.x + fx * D.cz + fz * side;
    out.z = p.z + fz * D.cz - fx * side;
    out.fx = fx;
    out.fz = fz;
    out.hl = D.hl + padL;
    out.hw = D.hw + padW;
    return out;
  }

  // ── Planning: which way at the next junction ──
  function plan(v: Vehicle) {
    const lane = v.path.lane;
    if (!lane) return;
    if (v.turn || v.endNext || (v.decided && v.s <= v.decided.sOut)) return;
    v.decided = null;
    const lj = lane.junctions.find((j) => j.sIn > v.s + 0.5 && j.exits.length + (j.through ? 1 : 0) > 0);
    if (lj) {
      const opts: Array<{ w: number; exit: LaneExit | null }> = [];
      if (lj.through) opts.push({ w: 3, exit: null });
      for (const e of lj.exits) {
        if (v.kind.mainOnly && !main(e.lane)) continue;
        if (e.lane.len - e.s < 25) continue;
        opts.push({ w: e.turn === 'straight' ? 2.5 : 1, exit: e });
      }
      if (opts.length) {
        let k = v.r() * opts.reduce((a, o) => a + o.w, 0);
        const o = opts.find((x) => (k -= x.w) < 0) ?? opts[0]!;
        v.decided = lj;
        if (o.exit) {
          v.turn = connector(lane, lj.sIn, o.exit.lane, o.exit.s, lj);
          v.turnAt = lj.sIn;
        }
        return;
      }
    }
    // Lane end: carry on into the continuing street; at a dead end, turn back (or recycle out of view).
    const opts = lane.next.filter((m) => !v.kind.mainOnly || main(m));
    v.endNext = opts.length ? opts[Math.floor(v.r() * opts.length)]! : null;
  }

  function exitOf(v: Vehicle): { lane: Lane; s: number } | null {
    if (!v.decided || !v.path.lane) return null;
    if (v.turn) return { lane: v.turn.to!, s: v.turn.sTo };
    return { lane: v.path.lane, s: v.decided.sOut };
  }

  // Per-frame lane occupancy (sorted by s): laneBusy, lead, exit-space checks.
  const onLane = new Map<Lane, Vehicle[]>();
  const onConnTo = new Map<Lane, Vehicle[]>();

  /** Is there room for vehicle v (its length + a little) just past arc s on lane? */
  function exitRoom(v: Vehicle, lane: Lane, s: number): boolean {
    const list = onLane.get(lane);
    if (!list) return true;
    const need = v.dims.hl * 2 + 2.5;
    for (const o of list) {
      if (o === v) continue;
      if (o.s + o.dims.hl > s && o.s - o.dims.hl < s + need && o.v < 3) return false;
    }
    return true;
  }

  const priority = (v: Vehicle, move: Move) => move.rank * 10 + (move.straight ? 4 : 0) + v.waitT * 1.5 + (v.kind.mainOnly ? 1 : 0) - v.id * 1e-4;

  function grant(v: Vehicle, lane: Lane, lj: LaneJunction, move: Move) {
    release(v);
    js(lj.junction).holders.add(v);
    const ex = exitOf(v);
    v.hold = { j: lj.junction, move, lane: ex?.lane ?? lane, sClear: (ex?.s ?? lj.sOut) + v.dims.hl + 0.5 };
  }

  /**
   * Ask for the junction box ahead. Returns null when granted, else why the vehicle waits before the box.
   */
  function reserve(v: Vehicle, t: number, distToBox: number): 'signal' | 'conflict' | 'priority' | 'exit' | 'rider' | null {
    const lane = v.path.lane!;
    const lj = v.decided!;
    const exit = v.turn ? lj.exits.find((e) => e.lane === v.turn!.to && Math.abs(e.s - v.turn!.sTo) < 0.2) ?? null : null;
    const move = moveOf(lane, lj, exit, v.turn);
    const st = js(lj.junction);
    // Signal first: red, or amber with room to stop, keeps the vehicle at the line.
    if (lj.stop) {
      const sig = signalState(lj.junction, lj.stop.phaseA, t);
      if (sig === 'red' || (sig === 'amber' && distToBox > (v.v * v.v) / (2 * B) + 1)) return 'signal';
    }
    // The rider's corridor holds back crossing traffic, but never a vehicle AHEAD of the rider in the
    // rider's own lane: the rider queues behind that one, so holding it would deadlock both (seen live:
    // a bus turning off the rider's lane waited for the rider, the rider waited for the bus, for ever).
    const aheadOfRider = riderNow !== null && riderNow.lane === lane && v.s > riderNow.s;
    if (st.rider && !aheadOfRider && conflicts(move, st.rider)) return 'rider';
    for (const h of st.holders) if (h !== v && h.hold && conflicts(move, h.hold.move)) return 'conflict';
    // Only enter when the far side has room (no blocking the box).
    const ex = exitOf(v);
    if (ex && !exitRoom(v, ex.lane, ex.s)) return 'exit';
    // Right of way among vehicles ready to enter (as of last frame): bigger road, straight on, waiting time.
    const mine = priority(v, move);
    st.asks.push({ v, move, prio: mine });
    for (const a of st.prevAsks) {
      if (a.v === v || !a.v.active || a.v.hold?.j === lj.junction) continue;
      if (a.prio > mine && conflicts(move, a.move)) return 'priority';
    }
    grant(v, lane, lj, move);
    return null;
  }

  // ── Camera knowledge (from occlude) for out-of-view spawning and recycling ──
  let camX = 0;
  let camZ = 0;
  let camFx = 0;
  let camFz = -1;
  let camKnown = false;
  const inView = (x: number, z: number) => {
    if (!camKnown) return false;
    const dx = x - camX;
    const dz = z - camZ;
    const d = Math.hypot(dx, dz);
    if (d < 6) return true;
    return (dx * camFx + dz * camFz) / d > Math.cos((62 * Math.PI) / 180);
  };
  const FOG_FAR = lite ? 380 : 560;
  const RECYCLE = lite ? 220 : 330;
  const tmpBox = box();
  const tmpBox2 = box();

  function riderBlocks(lane: Lane, s: number, x: number, z: number, rider: RiderObstacle | null) {
    if (!rider) return false;
    if (Math.hypot(x - rider.x, z - rider.z) < 35) return true;
    // Never just in front of the rider in the rider's lane.
    return lane === rider.lane && s > rider.s - 20 && s < rider.s + 90;
  }

  /** Put vehicle v on a free lane point between min and max metres from `around`. */
  function spawn(v: Vehicle, around: THREE.Vector3, min: number, max: number, rider: RiderObstacle | null, allowView: boolean): boolean {
    for (let tries = 0; tries < 40; tries++) {
      const k = v.r() * laneTotal;
      let i = 0;
      while (i < laneW.length - 1 && laneW[i]! < k) i++;
      const lane = lanes[i]!;
      if (v.kind.mainOnly && !main(lane)) continue;
      const s = 8 + v.r() * Math.max(0, lane.len - 16);
      // Not in or near a junction box.
      if (lane.junctions.some((j) => s > j.sIn - 8 - v.dims.hl && s < j.sOut + 4 + v.dims.hl)) continue;
      const p = at(lane.pts, lane.cum, s);
      const d = Math.hypot(p.x - around.x, p.z - around.z);
      if (d < min || d > max) continue;
      if (!allowView && tries < 32 && d < FOG_FAR * 0.8 && inView(p.x, p.z)) continue;
      if (riderBlocks(lane, s, p.x, p.z, rider)) continue;
      // Clearance: no collider near the new box (6 m ahead and behind, 0.4 m to the sides).
      const prev = { path: v.path, s: v.s, turn: v.turn, turnAt: v.turnAt, decided: v.decided, endNext: v.endNext };
      v.path = sharedLanePath(lane);
      v.s = s;
      v.turn = null;
      v.turnAt = Infinity;
      v.decided = null;
      v.endNext = null;
      const b = poseBox(v, 0, tmpBox, 6, 0.4);
      let clear = true;
      for (const o of hash.queryBox(b, found, QPAD)) {
        if (o.veh === v) continue;
        if (pen(b, o.box) > 0) {
          clear = false;
          break;
        }
      }
      if (!clear) {
        Object.assign(v, prev);
        continue;
      }
      release(v);
      v.v = lane.v0 * v.kind.maxV * (0.55 + v.r() * 0.3);
      v.active = true;
      v.state = 'cruising';
      v.waitT = 0;
      v.resumeT = 0;
      v.stuckT = 0;
      v.blockedT = 0;
      v.startT = 0;
      v.lat = 0;
      v.gen++;
      plan(v);
      poseBox(v, 0, v.box);
      hash.insertBox(obsOf.get(v)!, v.box);
      stats.spawns++;
      return true;
    }
    stats.spawnFails++;
    return false;
  }
  function deactivate(v: Vehicle) {
    // Counted (debug): a recycle the camera could see.
    if (v.obj.visible && inView(v.box.x, v.box.z) && Math.hypot(v.box.x - camX, v.box.z - camZ) < 150) stats.visiblePops++;
    release(v);
    v.active = false;
    v.obj.visible = false;
    v.box.x = 1e9;
    v.box.z = 1e9;
    v.v = 0;
  }

  /** Broad phase: everything near the stretch of road from d0 to d1 metres along the vehicle's way. */
  const cand: Obstacle[] = [];
  function gather(v: Vehicle, d0: number, d1: number): Obstacle[] {
    let x0 = Infinity;
    let z0 = Infinity;
    let x1 = -Infinity;
    let z1 = -Infinity;
    const n = Math.max(1, Math.ceil((d1 - d0) / 8));
    for (let k = 0; k <= n; k++) {
      const p = cursor(v, d0 + ((d1 - d0) * k) / n);
      if (p.x < x0) x0 = p.x;
      if (p.x > x1) x1 = p.x;
      if (p.z < z0) z0 = p.z;
      if (p.z > z1) z1 = p.z;
    }
    const pad = v.dims.hl + v.dims.hw + Math.abs(v.lat) + QPAD + 0.5;
    hash.query(x0 - pad, z0 - pad, x1 + pad, z1 + pad, found);
    cand.length = 0;
    for (const o of found) if (o.veh !== v) cand.push(o);
    return cand;
  }

  // ── Sweep: the first collider the vehicle's box would touch going forward ──
  const sweepBox = box();
  function sweep(v: Vehicle, range: number): { gap: number; speed: number; o: Obstacle | null } {
    const list = gather(v, 0, range);
    // Narrow the candidates: not the rider's look-ahead for traffic going the rider's way, and nothing
    // level with or behind the vehicle (beside it, or touching from behind): the step check below still
    // stops any move into those.
    let n = 0;
    for (const o of list) {
      if (o.tag === 'riderAhead' && o.box.fx * v.box.fx + o.box.fz * v.box.fz > 0.6) continue;
      const rx = o.box.x - v.box.x;
      const rz = o.box.z - v.box.z;
      if (rx * v.box.fx + rz * v.box.fz < 0 && pen(v.box, o.box) > -0.3) continue;
      list[n++] = o;
    }
    list.length = n;
    if (!n) return { gap: Infinity, speed: 0, o: null };
    let prevD = 0;
    // Step 1 m near, 2 m further out; refine the first contact by bisection.
    for (let d = 0.5; d <= range; d += d < 10 ? 1 : 2) {
      const b = poseBox(v, d, sweepBox, 0.1, 0.15);
      let hit: Obstacle | null = null;
      for (const o of list)
        if (pen(b, o.box) > 0) {
          hit = o;
          break;
        }
      if (hit) {
        let lo = prevD;
        let hi = d;
        for (let k = 0; k < 3; k++) {
          const mid = (lo + hi) / 2;
          if (pen(poseBox(v, mid, tmpBox2, 0.1, 0.15), hit.box) > 0) hi = mid;
          else lo = mid;
        }
        return { gap: lo, speed: Math.max(0, hit.vx * b.fx + hit.vz * b.fz), o: hit };
      }
      prevD = d;
    }
    return { gap: Infinity, speed: 0, o: null };
  }

  /** Largest advance in [0, ds] that does not push the vehicle's box deeper into anything (sub-stepped). */
  const probeBox = box();
  function allowedStep(v: Vehicle, ds: number): number {
    if (ds <= 0) return 0;
    const list = gather(v, 0, ds);
    let n0 = 0;
    for (const o of list) if (o.tag !== 'riderAhead') list[n0++] = o;
    list.length = n0;
    if (!n0) return ds;
    const n = Math.min(8, Math.max(1, Math.ceil(ds / 0.4)));
    let ok = 0;
    for (let k = 1; k <= n; k++) {
      const d = (ds * k) / n;
      const b = poseBox(v, d, probeBox, 0.05, 0.05);
      let bad = false;
      for (const o of list) {
        const after = pen(b, o.box);
        if (after <= 0) continue;
        const before = pen(poseBox(v, ok, tmpBox2, 0.05, 0.05), o.box);
        if (after > Math.max(0, before) + 1e-3) {
          bad = true;
          break;
        }
      }
      if (bad) break;
      ok = d;
    }
    return ok;
  }

  /** Advance s by ds along the path, switching paths at turns and lane ends. */
  function advance(v: Vehicle, ds: number, focus: THREE.Vector3) {
    v.s += ds;
    for (let guard = 0; guard < 4; guard++) {
      const p = v.path;
      if (p.lane) {
        if (v.turn && v.s >= v.turnAt) {
          v.s -= v.turnAt;
          v.path = v.turn;
          v.turn = null;
          v.turnAt = Infinity;
          continue;
        }
        if (v.s > p.len) {
          if (!v.endNext) {
            // Dead end of the data corridor: recycle when out of view or far, else turn back.
            const opp = net.lanes.find((m) => m.road === p.lane!.road && m.dir !== p.lane!.dir);
            const pos = at(p.pts, p.cum, p.len);
            stats.deadEnds++;
            if (!opp || !inView(pos.x, pos.z) || Math.hypot(pos.x - focus.x, pos.z - focus.z) > 150) {
              deactivate(v);
              return;
            }
            v.endNext = opp;
          }
          const c = connector(p.lane, p.len, v.endNext, 0, null);
          v.s -= p.len;
          v.path = c;
          v.endNext = null;
          v.decided = null;
          continue;
        }
      } else if (v.s > p.len) {
        v.s = p.sTo + (v.s - p.len);
        v.path = sharedLanePath(p.to!);
        v.decided = null;
        continue;
      }
      break;
    }
    if (v.path.lane) {
      // Past the junction we had decided for: plan the next one.
      if (v.decided && !v.turn && v.s > v.decided.sOut) v.decided = null;
      plan(v);
    }
  }

  // ── Main update ──
  let placed = false;
  let recycleAt = 0;
  let pedsGroup: THREE.Object3D | null = null;
  let pedLookup = 0;

  const update: Traffic['update'] = (dt, t, focus, rider) => {
    riderNow = rider;
    if (dt <= 0 || !vehicles.length) return;
    const t0 = performance.now();
    let tq = 0;
    dt = Math.min(dt, 0.1);

    // Rider collider: scooter + rider as one box (2.0 x 0.9 m), plus a forward-stretched copy.
    if (rider) {
      const rb = riderObs.box;
      rb.fx = rider.hx;
      rb.fz = rider.hz;
      rb.hl = 1.0;
      rb.hw = 0.45;
      rb.x = rider.x + rider.hx * 0.05;
      rb.z = rider.z + rider.hz * 0.05;
      riderObs.vx = rider.hx * rider.speed;
      riderObs.vz = rider.hz * rider.speed;
      const fwd = Math.max(2.5, Math.min(30, rider.speed * 1.1));
      const ab = riderAhead.box;
      ab.fx = rider.hx;
      ab.fz = rider.hz;
      ab.hl = (fwd + 1.0) / 2;
      ab.hw = 0.6;
      ab.x = rider.x + (rider.hx * (fwd - 1.0)) / 2;
      ab.z = rider.z + (rider.hz * (fwd - 1.0)) / 2;
      riderAhead.vx = riderObs.vx;
      riderAhead.vz = riderObs.vz;
    }
    // Pedestrians (read from the scene: the people group shares this world).
    if (!pedsGroup && (pedLookup -= dt) <= 0) {
      pedLookup = 2;
      pedsGroup = group.parent?.getObjectByName('pedestrians') ?? null;
    }

    // ── Rebuild the hash ──
    const tq0 = performance.now();
    hash.clear();
    for (const v of vehicles) if (v.active) hash.insertBox(obsOf.get(v)!, v.box);
    if (rider) {
      hash.insertBox(riderObs, riderObs.box);
      hash.insertBox(riderAhead, riderAhead.box);
    }
    if (pedsGroup) {
      let i = 0;
      for (const h of pedsGroup.children) {
        if (!h.visible) continue;
        let o = pedObs[i];
        if (!o) pedObs.push((o = { qstamp: 0, box: { ...box(), hl: 0.3, hw: 0.3 }, vx: 0, vz: 0, veh: null, tag: 'ped' }));
        o.box.x = h.position.x;
        o.box.z = h.position.z;
        hash.insertBox(o, o.box);
        i++;
      }
    }
    tq += performance.now() - tq0;

    if (!placed) {
      placed = true;
      for (const v of vehicles) spawn(v, focus, 25, lite ? 170 : 260, rider, true);
    }
    recycleAt -= dt;
    if (recycleAt <= 0) {
      recycleAt = 0.5;
      for (const v of vehicles) {
        if (!v.active) {
          spawn(v, focus, lite ? 120 : 160, lite ? 200 : 300, rider, false);
          continue;
        }
        const d = Math.hypot(v.box.x - focus.x, v.box.z - focus.z);
        // Far away and out of view (or deep in the haze): recycle; in view: let it drive on.
        if (d > RECYCLE && (!inView(v.box.x, v.box.z) || d > FOG_FAR * 0.9)) {
          deactivate(v);
          spawn(v, focus, lite ? 120 : 160, lite ? 200 : 300, rider, false);
        }
      }
    }

    // Occupancy lists.
    onLane.clear();
    onConnTo.clear();
    for (const v of vehicles) {
      if (!v.active) continue;
      const m = v.path.lane ? onLane : onConnTo;
      const k = (v.path.lane ?? v.path.to)!;
      const l = m.get(k);
      if (l) l.push(v);
      else m.set(k, [v]);
    }
    for (const list of onLane.values()) list.sort((a, b) => a.s - b.s);

    // The rider holds the junction box ahead of them (their corridor through it).
    for (const st of jstate.values()) {
      st.rider = null;
      st.prevAsks = st.asks;
      st.asks = [];
    }
    if (rider?.lane) {
      const reach = Math.max(18, rider.speed * 3);
      for (const lj of rider.lane.junctions) {
        if (rider.s > lj.sIn - reach && rider.s < lj.sOut + 3) {
          const m = moveOf(rider.lane, lj, null, null);
          js(lj.junction).rider = { ...m, width: 3.4, key: `${m.key}:rider` };
        }
      }
    }

    // ── Vehicles ──
    for (const v of vehicles) {
      if (!v.active) continue;
      const lane = v.path.lane;
      const v0 = (lane?.v0 ?? v.path.to!.v0) * v.kind.maxV;
      let gap = Infinity;
      let lead = 0;
      let why: 'free' | 'vehicle' | 'yield' | 'signal' | 'curve' = 'free';

      // 0. With the rider coming up behind in the same lane, keep to the kerb side of the lane to let
      //    them pass (two-wheelers filter on the right); back to the lane centre before a junction.
      let latT = 0;
      if (rider && lane && lane === rider.lane && v.s > rider.s && v.s - rider.s < 45 + rider.speed * 1.5) {
        const nearJ = (v.decided && v.decided.sIn - v.s < 18) || (v.turn && v.turnAt - v.s < 18) || lane.len - v.s < 18;
        const centre = lane.road.oneway ? (lane.road.hw > 4.5 ? lane.road.hw * 0.75 : lane.road.hw) : lane.road.hw / 2;
        if (!nearJ) latT = Math.max(0, Math.min(0.9, centre - v.dims.hw - 0.3));
      }
      // 0b. The scooter parked at the kerb ahead (pickup, hand-over): on a two-way road, edge out
      //     towards the centre line and pass it, as drivers do, instead of queueing behind it for ever.
      if (rider && rider.parked && lane && lane === rider.lane && !lane.road.oneway && rider.s - v.s < 35 && v.s - rider.s < v.dims.hl + 3) {
        latT = -0.9;
      }
      if (!lane) v.lat = 0;
      else v.lat += Math.max(-0.9 * dt, Math.min(0.9 * dt, latT - v.lat));

      // 1. Colliders ahead along the way (vehicles, the rider, people).
      const range = Math.min(60, 8 + v.v * 3.2 + v.dims.hl);
      const tq1 = performance.now();
      const sw = sweep(v, range);
      tq += performance.now() - tq1;
      if (sw.o) {
        gap = sw.gap;
        lead = sw.speed;
        why = sw.o.tag === 'vehicle' ? 'vehicle' : 'yield';
      }

      // 2. The junction box ahead: reserve before entering; signals.
      if (lane && v.decided && !(v.hold && v.hold.j === v.decided.junction)) {
        const front = v.s + v.dims.hl;
        const distToBox = v.decided.sIn - front;
        const look = Math.max(6, (v.v * v.v) / (2 * B) + 4);
        if (distToBox < -0.5) {
          // Already over the line (pushed in by a long frame): committed, take the box.
          const ex = v.turn ? v.decided.exits.find((e) => e.lane === v.turn!.to) ?? null : null;
          const move = moveOf(lane, v.decided, ex, v.turn);
          for (const h of js(v.decided.junction).holders) if (h.hold && conflicts(move, h.hold.move)) stats.holderConflicts++;
          stats.forcedEntries++;
          grant(v, lane, v.decided, move);
        } else if (distToBox < look) {
          const no = reserve(v, t, distToBox);
          if (no) {
            stats.denials[no]!++;
            const line = no === 'signal' && v.decided.stop ? Math.min(distToBox, v.decided.stop.s - front) : distToBox;
            const g = Math.max(0, line - 0.3);
            if (g < gap) {
              gap = g;
              lead = 0;
              why = no === 'signal' ? 'signal' : 'yield';
            }
          }
        }
      }

      // 3. Speed limits: curves (turns) and the approach to them.
      let vLimit = v0;
      if (!lane) vLimit = Math.min(v0, v.path.lj ? 5.5 : 7);
      else if (v.turn) {
        const vt = Math.sqrt(5.5 * 5.5 + 2 * 1.8 * Math.max(0, v.turnAt - v.s));
        if (vt < vLimit) {
          vLimit = vt;
          if (why === 'free' && vt < v.v + 0.2) why = 'curve';
        }
      }

      // IDM.
      const dv = v.v - lead;
      const sStar = v.s0 + Math.max(0, v.v * v.T + (v.v * dv) / (2 * Math.sqrt(v.a * B)));
      let acc = v.a * (1 - Math.pow(v.v / Math.max(0.1, vLimit), 4) - (Number.isFinite(gap) ? Math.pow(sStar / Math.max(0.05, gap), 2) : 0));
      // Reaction time from a standstill: queues move off one by one, not in sync.
      if (v.v < 0.3 && acc > 0) {
        v.startT += dt;
        if (v.startT < v.react) acc = 0;
      } else if (v.v >= 0.3) v.startT = 0;
      const wasStopped = v.v < 0.3;
      v.v = Math.max(0, v.v + Math.max(-BMAX, acc) * dt);
      if (Number.isFinite(gap) && gap < 0.15) v.v = Math.min(v.v, 0.3);

      // 4. Collision-aware step: check the move before applying it.
      let ds = v.v * dt;
      const tq2 = performance.now();
      const ok = allowedStep(v, ds);
      tq += performance.now() - tq2;
      if (ok < ds - 1e-4) {
        v.blockedT += dt;
        v.v = Math.min(v.v, ok / dt);
        ds = ok;
      } else v.blockedT = 0;
      advance(v, ds, focus);
      if (!v.active) continue;
      v.spin += ds / v.kind.wheelR;
      poseBox(v, 0, v.box);
      const ob = obsOf.get(v)!;
      ob.vx = v.box.fx * v.v;
      ob.vz = v.box.fz * v.v;

      // Release the junction once the rear is clear of it.
      if (v.hold && v.path.lane === v.hold.lane && v.s > v.hold.sClear) release(v);
      else if (v.hold && v.path.lane && v.path.lane !== v.hold.lane && !v.turn) release(v);

      // Behaviour state.
      if (wasStopped && v.v >= 0.3 && v.waitT > 0.5) v.resumeT = 2;
      v.resumeT = Math.max(0, v.resumeT - dt);
      if (v.v < 0.3) {
        v.waitT += dt;
        v.state = why === 'signal' ? 'waiting-signal' : why === 'yield' ? 'yielding' : 'stopped';
      } else {
        if (v.v > 3) v.waitT = 0;
        if (v.resumeT > 0) v.state = 'resuming';
        else if (!lane) v.state = 'turning';
        else if (acc < -0.6 && why !== 'free') v.state = 'slowing';
        else if (why === 'vehicle' && gap < 20 + v.v * 2) v.state = 'following';
        else if (why === 'curve') v.state = 'slowing';
        else v.state = 'cruising';
      }
      if (Math.hypot(v.box.x - focus.x, v.box.z - focus.z) > RECYCLE) v.state = 'despawning';
      v.inJ = v.hold && (!lane || (v.decided && v.s + v.dims.hl > v.decided.sIn)) ? v.hold.j.id : null;

      // 5. Safety net (counted; the aim is never): still overlapping something for 2 s → recycle.
      let worst = 0;
      for (const o of hash.queryBox(v.box, found, QPAD)) {
        if (o.veh === v || o.tag === 'riderAhead') continue;
        worst = Math.max(worst, pen(v.box, o.box));
      }
      v.stuckT = worst > 0.15 ? v.stuckT + dt : 0;
      if (v.stuckT > 2 && (!inView(v.box.x, v.box.z) || v.stuckT > 6)) {
        safety(v, 'overlap');
        deactivate(v);
        continue;
      }
      // Deadlock breaker: blocked for very long and out of view → recycle (counted too).
      if (v.blockedT > 40 && !inView(v.box.x, v.box.z)) {
        safety(v, 'blocked');
        deactivate(v);
      }
    }

    // ── Draw ──
    for (const v of vehicles) {
      if (!v.active) continue;
      const bx = v.box;
      v.obj.visible = Math.hypot(bx.x - focus.x, bx.z - focus.z) < FOG_FAR;
      if (!v.obj.visible) continue;
      // The model origin from the collider: undo the footprint-centre offset.
      v.obj.position.set(bx.x - bx.fx * v.dims.cz - bx.fz * v.dims.cx, 0, bx.z - bx.fz * v.dims.cz + bx.fx * v.dims.cx);
      v.obj.rotation.y = Math.atan2(bx.fx, bx.fz);
      const isFar = camKnown && farAt(Math.hypot(bx.x - camX, bx.z - camZ), v.isFar);
      if (isFar !== v.isFar) {
        v.isFar = isFar;
        v.far.visible = isFar;
        for (const d of v.detail) d.visible = !isFar;
      }
      if (isFar) continue;
      for (const w of v.wheels) {
        if (v.kind.wheelAxis === 'x') w.rotation.x = v.spin;
        else w.rotation.z = -v.spin;
      }
    }

    const ms = performance.now() - t0;
    stats.frames++;
    stats.updateMs += ms;
    stats.queryMs += tq;
    stats.maxUpdateMs = Math.max(stats.maxUpdateMs, ms);
  };

  const laneBusy: Traffic['laneBusy'] = (lane, s, fwd) => {
    const list = onLane.get(lane);
    if (!list) return false;
    return list.some((v) => v.active && v.s + v.dims.hl > s - 1.5 && v.s - v.dims.hl < s + fwd);
  };

  const leadBox = box();
  const lead: Traffic['lead'] = (lane, s, range, halfWidth = 1.1) => {
    let best: { gap: number; speed: number; kind: string } | null = null;
    // Same lane: nearest rear bumper ahead.
    for (const v of onLane.get(lane) ?? []) {
      if (!v.active || v.s + v.dims.hl < s) continue;
      const g = Math.max(0, v.s - v.dims.hl - s);
      if (g <= range && (!best || g < best.gap)) best = { gap: g, speed: v.v, kind: v.kind.id };
    }
    // Turns merging into the lane ahead: where they will join, less what is left of their turn.
    for (const v of onConnTo.get(lane) ?? []) {
      if (!v.active) continue;
      const join = v.path.sTo - (v.path.len - v.s);
      if (join + v.dims.hl < s) continue;
      const g = Math.max(0, join - v.dims.hl - s);
      if (g <= range && (!best || g < best.gap)) best = { gap: g, speed: v.v * 0.5, kind: v.kind.id };
    }
    // Anything else inside the lane's band ahead (crossing traffic in a junction box).
    const lim = Math.min(range, best ? best.gap : range);
    for (let d = 0; d < lim && s + d < lane.len; d += 2) {
      const p = at(lane.pts, lane.cum, Math.min(lane.len, s + d + 1));
      leadBox.x = p.x;
      leadBox.z = p.z;
      leadBox.fx = p.dx;
      leadBox.fz = p.dz;
      leadBox.hl = 1;
      leadBox.hw = halfWidth;
      let hit: Vehicle | null = null;
      for (const o of hash.queryBox(leadBox, found, QPAD)) if (o.veh?.active && pen(leadBox, o.box) > 0) hit = o.veh;
      if (hit) {
        best = { gap: d, speed: Math.max(0, (hit.box.fx * p.dx + hit.box.fz * p.dz) * hit.v), kind: hit.kind.id };
        break;
      }
    }
    return best;
  };

  const occlude: Traffic['occlude'] = (cam, focus) => {
    const dx = focus.x - cam.x;
    const dz = focus.z - cam.z;
    const L2 = dx * dx + dz * dz;
    camX = cam.x;
    camZ = cam.z;
    if (L2 > 1e-6) {
      const l = Math.sqrt(L2);
      camFx = dx / l;
      camFz = dz / l;
    }
    camKnown = true;
    for (const v of vehicles) {
      if (!v.obj.visible) continue;
      const p = v.obj.position;
      const k = L2 > 1e-6 ? Math.max(0, Math.min(1, ((p.x - cam.x) * dx + (p.z - cam.z) * dz) / L2)) : 0;
      const d = Math.hypot(cam.x + dx * k - p.x, cam.z + dz * k - p.z);
      // Footprint radius covers any heading.
      if (d < Math.hypot(v.dims.hl, v.dims.hw) + 0.4) v.obj.visible = false;
    }
  };

  if (DEBUG) {
    (window as unknown as { __traffic?: unknown }).__traffic = {
      THREE,
      net,
      vehicles: () =>
        vehicles.map((v) => ({
          id: v.id, kind: v.kind.id, obj: v.obj, active: v.active, state: v.state, v: v.v, s: v.s,
          lane: v.path.lane?.id ?? null, junction: v.inJ, hold: v.hold?.j.id ?? null, box: { ...v.box },
          gen: v.gen, turn: v.turn ? 'planned' : v.path.lane ? null : 'on', lat: v.lat,
        })),
      lead,
      stats: () => {
        const states: Record<string, number> = {};
        for (const v of vehicles) if (v.active) states[v.state] = (states[v.state] ?? 0) + 1;
        let holders = 0;
        for (const st of jstate.values()) holders += st.holders.size;
        return {
          ...stats,
          active: vehicles.filter((v) => v.active).length,
          states,
          holders,
          avgUpdateMs: stats.frames ? +(stats.updateMs / stats.frames).toFixed(3) : 0,
          avgQueryMs: stats.frames ? +(stats.queryMs / stats.frames).toFixed(3) : 0,
          kinds: Object.fromEntries([...dimsOf].map(([k, d]) => [k, { length: +(d.hl * 2).toFixed(2), width: +(d.hw * 2).toFixed(2), cz: +d.cz.toFixed(2) }])),
          lanes: net.lanes.length,
          laneJunctions: net.lanes.reduce((n, l) => n + l.junctions.length, 0),
          turns: net.lanes.reduce((n, l) => n + l.junctions.reduce((m, j) => m + j.exits.length, 0), 0),
          signals: net.junctions.filter((j) => j.signal).length,
          junctions: net.junctions.length,
        };
      },
    };
  }

  return {
    group,
    occlude,
    laneBusy,
    lead,
    update,
    count: () => vehicles.filter((v) => v.obj.visible).length,
    dispose: () => {
      group.traverse((o) => {
        const m = o as THREE.Mesh;
        // Only per-vehicle colour clones: the shared model and procedural templates are reused.
        if (m.isMesh && (m.material as THREE.Material).userData.perVehicle) (m.material as THREE.Material).dispose();
      });
      // Far versions: merged geometry owned here, one set per kind.
      for (const pl of plans.values()) for (const part of pl.parts) part.geo.dispose();
      connCache.clear();
      moveCache.clear();
      conflictCache.clear();
      if (DEBUG) delete (window as unknown as { __traffic?: unknown }).__traffic;
    },
  };
}

/** Smallest distance between two segments. */
function segSeg(a: V2, b: V2, c: V2, d: V2): number {
  if (segCross(a, b, c, d)) return 0;
  return Math.min(ptSeg(a, c, d), ptSeg(b, c, d), ptSeg(c, a, b), ptSeg(d, a, b));
}
function ptSeg(p: V2, a: V2, b: V2): number {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const L2 = dx * dx + dz * dz;
  const k = L2 > 1e-9 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / L2)) : 0;
  return Math.hypot(a[0] + dx * k - p[0], a[1] + dz * k - p[1]);
}
function segCross(a: V2, b: V2, c: V2, d: V2): boolean {
  const o = (p: V2, q: V2, r: V2) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b);
}
