/**
 * Simulated traffic on the real road network. Every vehicle drives a lane (keep left), follows the car
 * ahead with the Intelligent Driver Model, stops at red and amber signals, and carries on into a
 * connected lane at the end of its road (with a smooth turn), or turns back where the corridor ends.
 * Nothing here is live data: positions are a simulation seeded per order, so a visit always starts the
 * same way.
 */
import * as THREE from 'three';
import { prepare, type AssetId, type Prepared } from './assets';
import { rng } from './builder';
import { procVehicle, varyProc, type ProcKind } from './vehicles';
import { at, cumulative, signalState, type Lane, type Network, type V2 } from './network';

interface Kind { id: AssetId | ProcKind; length: number; weight: number; mainOnly?: boolean; wheelAxis: 'x' | 'z'; wheelR: number; maxV: number }
const KINDS: Kind[] = [
  { id: 'car-sedan', length: 4.4, weight: 22, wheelAxis: 'x', wheelR: 0.31, maxV: 1 },
  { id: 'car-hatchback-sports', length: 3.9, weight: 20, wheelAxis: 'x', wheelR: 0.3, maxV: 1 },
  { id: 'car-suv', length: 4.6, weight: 14, wheelAxis: 'x', wheelR: 0.36, maxV: 1 },
  { id: 'car-taxi', length: 4.4, weight: 10, wheelAxis: 'x', wheelR: 0.31, maxV: 1 },
  { id: 'car-van', length: 4.9, weight: 7, wheelAxis: 'x', wheelR: 0.33, maxV: 0.9 },
  { id: 'car-delivery', length: 6, weight: 6, wheelAxis: 'x', wheelR: 0.4, maxV: 0.85 },
  { id: 'car-truck', length: 7.2, weight: 5, mainOnly: true, wheelAxis: 'x', wheelR: 0.48, maxV: 0.75 },
  { id: 'car-garbage-truck', length: 7.5, weight: 2, mainOnly: true, wheelAxis: 'x', wheelR: 0.48, maxV: 0.7 },
  { id: 'bus', length: 11, weight: 6, mainOnly: true, wheelAxis: 'z', wheelR: 0.5, maxV: 0.8 },
  // Two-wheelers and autos: most of the traffic on an Indian street (procedural, vehicles.ts).
  { id: 'proc-scooter', length: 1.8, weight: 34, wheelAxis: 'x', wheelR: 0.24, maxV: 0.85 },
  { id: 'proc-motorcycle', length: 2.0, weight: 26, wheelAxis: 'x', wheelR: 0.3, maxV: 1 },
  { id: 'proc-auto', length: 2.7, weight: 18, wheelAxis: 'x', wheelR: 0.22, maxV: 0.7 },
];
const isProc = (id: string): id is ProcKind => id.startsWith('proc-');

// Intelligent Driver Model parameters.
const A = 1.6;
const B = 3;
const T = 1.3;
const S0 = 2.5;

/** A path a vehicle can be on: a lane, or a short connector curve between two lanes. */
interface Path { pts: V2[]; cum: number[]; len: number; lane: Lane | null; to: Lane | null }

interface Vehicle {
  kind: Kind;
  obj: THREE.Object3D;
  wheels: THREE.Object3D[];
  path: Path;
  s: number;
  v: number;
  next: Lane;
  r: () => number;
  spin: number;
}

/** The delivery rider as traffic sees it: their lane and distance along it, world position, heading and speed. */
export interface RiderObstacle { lane: Lane | null; s: number; x: number; z: number; hx: number; hz: number; speed: number }

export interface Traffic {
  group: THREE.Group;
  /** Advance the simulation. `t` is the server clock in seconds (signal phases), dt in seconds. */
  update: (dt: number, t: number, focus: THREE.Vector3, rider: RiderObstacle | null) => void;
  /** Is a vehicle on `lane` beside or within `fwd` metres ahead of `s`? The rider then filters past it. */
  laneBusy: (lane: Lane, s: number, fwd: number) => boolean;
  /** Hide vehicles standing between the camera and the subject, so a queued truck never fills the view. */
  occlude: (cam: THREE.Vector3, focus: THREE.Vector3) => void;
  count: () => number;
  dispose: () => void;
}

const connectorCache = new Map<string, Path>();
function connector(a: Lane, b: Lane): Path {
  const key = `${a.id}>${b.id}`;
  let p = connectorCache.get(key);
  if (p) return p;
  const e = a.pts[a.pts.length - 1]!;
  const s = b.pts[0]!;
  const ea = at(a.pts, a.cum, a.len - 0.3);
  const sb = at(b.pts, b.cum, 0.3);
  const gap = Math.hypot(s[0] - e[0], s[1] - e[1]);
  const pts: V2[] = [];
  if (gap < 0.5) pts.push(e, s);
  else {
    // Cubic Bézier along both lanes' directions: a smooth turn (or a U-turn at a dead end).
    const k = Math.max(2, gap * 0.55);
    const c1: V2 = [e[0] + ea.dx * k, e[1] + ea.dz * k];
    const c2: V2 = [s[0] - sb.dx * k, s[1] - sb.dz * k];
    for (let i = 0; i <= 12; i++) {
      const t = i / 12;
      const u = 1 - t;
      pts.push([
        u * u * u * e[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * s[0],
        u * u * u * e[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * s[1],
      ]);
    }
  }
  const cum = cumulative(pts);
  p = { pts, cum, len: cum[cum.length - 1] ?? 0, lane: null, to: b };
  connectorCache.set(key, p);
  return p;
}
const lanePath = (l: Lane): Path => ({ pts: l.pts, cum: l.cum, len: l.len, lane: l, to: null });

export async function buildTraffic(net: Network, seed: number, lite: boolean, isAlive: () => boolean): Promise<Traffic> {
  connectorCache.clear();
  const group = new THREE.Group();
  group.name = 'traffic';
  const r = rng(seed ^ 0x51f15e);
  const lanes = net.lanes.filter((l) => l.len > 15);
  const main = (l: Lane) => l.road.cls === 'trunk' || l.road.cls === 'primary' || l.road.cls === 'secondary' || l.road.isRoute;

  // Prepared models (shared geometry; each vehicle is a light clone).
  const models = new Map<AssetId | ProcKind, Pick<Prepared, 'object'>>();
  await Promise.all(
    KINDS.map(async (k) => {
      if (isProc(k.id)) {
        models.set(k.id, { object: procVehicle(k.id) });
        return;
      }
      try {
        models.set(k.id, await prepare(k.id, { length: k.length, faceZ: true }));
      } catch {
        /* missing model: that kind is skipped */
      }
    }),
  );
  if (!isAlive()) return { group, update: () => {}, laneBusy: () => false, occlude: () => {}, count: () => 0, dispose: () => {} };
  const kinds = KINDS.filter((k) => models.has(k.id));

  // A fixed pool of vehicles kept around the rider: placed on lane points by distance, and recycled
  // from far behind to well ahead (out in the haze), so traffic stays dense wherever the rider is.
  const samples: Array<{ lane: Lane; s: number; x: number; z: number }> = [];
  for (const lane of lanes) for (let s = 6; s < lane.len - 6; s += 22) {
    const p = at(lane.pts, lane.cum, s);
    samples.push({ lane, s, x: p.x, z: p.z });
  }
  const vehicles: Vehicle[] = [];
  const cap = lite ? 36 : 80;
  for (let i = 0; i < cap && kinds.length && samples.length; i++) {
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
    obj.visible = false;
    group.add(obj);
    const vr = rng(Math.floor(r() * 1e9));
    const lane = samples[0]!.lane;
    vehicles.push({ kind, obj, wheels, path: lanePath(lane), s: 0, v: 0, next: lane, r: vr, spin: 0 });
  }

  /** Move a vehicle to a free lane point between `min` and `max` metres from `around`. */
  function spawn(v: Vehicle, around: THREE.Vector3, min: number, max: number) {
    for (let tries = 0; tries < 40; tries++) {
      const c = samples[Math.floor(v.r() * samples.length)]!;
      const d = Math.hypot(c.x - around.x, c.z - around.z);
      if (d < min || d > max) continue;
      if (v.kind.mainOnly && !main(c.lane)) continue;
      const path = sharedLanePath(c.lane);
      if (vehicles.some((o) => o !== v && o.path === path && Math.abs(o.s - c.s) < 18)) continue;
      v.path = path;
      v.s = c.s;
      v.v = c.lane.v0 * v.kind.maxV * (0.5 + v.r() * 0.3);
      v.next = pickNext(c.lane, v.r);
      return;
    }
  }

  function pickNext(l: Lane, vr: () => number): Lane {
    const opts = l.next.length ? l.next : [l];
    return opts[Math.floor(vr() * opts.length)]!;
  }

  // Per-path occupancy, rebuilt each frame for leader search.
  const onPath = new Map<Path, Vehicle[]>();
  const tmp = new THREE.Vector3();
  let placed = false;
  let recycleAt = 0;

  const update: Traffic['update'] = (dt, t, focus, rider) => {
    if (dt <= 0) return;
    if (!placed) {
      placed = true;
      for (const v of vehicles) spawn(v, focus, 25, lite ? 170 : 260); // never on top of the rider
    }
    recycleAt -= dt;
    if (recycleAt <= 0) {
      recycleAt = 0.5;
      for (const v of vehicles) {
        const p = at(v.path.pts, v.path.cum, v.s);
        if (Math.hypot(p.x - focus.x, p.z - focus.z) > (lite ? 220 : 330)) spawn(v, focus, lite ? 120 : 160, lite ? 200 : 300);
      }
    }
    onPath.clear();
    for (const v of vehicles) {
      const l = onPath.get(v.path);
      if (l) l.push(v);
      else onPath.set(v.path, [v]);
    }
    for (const list of onPath.values()) list.sort((a, b) => a.s - b.s);

    for (const v of vehicles) {
      const v0 = (v.path.lane?.v0 ?? v.next.v0) * v.kind.maxV;
      // Gap to the nearest obstacle ahead: a vehicle, a red light, or the delivery rider.
      let gap = Infinity;
      let dv = 0;
      const list = onPath.get(v.path)!;
      const i = list.indexOf(v);
      const ahead = list[i + 1];
      if (ahead) {
        gap = ahead.s - v.s - (ahead.kind.length + v.kind.length) / 2;
        dv = v.v - ahead.v;
      } else {
        // Look into the next path.
        const nextPath = v.path.lane ? connector(v.path.lane, v.next) : sharedLanePath(v.path.to!);
        const first = onPath.get(nextPath)?.[0];
        if (first && first !== v) {
          gap = v.path.len - v.s + first.s - (first.kind.length + v.kind.length) / 2;
          dv = v.v - first.v;
        }
      }
      if (v.path.lane) {
        for (const stop of v.path.lane.stops) {
          if (stop.s < v.s - 0.5) continue;
          const st = signalState(stop.junction, stop.phaseA, t);
          const d = stop.s - v.s - v.kind.length / 2;
          // Amber: stop only if there is room to stop comfortably.
          if (st === 'red' || (st === 'amber' && d > (v.v * v.v) / (2 * B))) {
            if (d < gap) {
              gap = d;
              dv = v.v;
            }
          }
          break;
        }
      }
      // The delivery rider is an obstacle on their lane, also for traffic turning into that lane
      // (the restaurant sits at the very start of it).
      if (rider) {
        const ahead = v.path.lane === rider.lane ? rider.s - v.s : !v.path.lane && v.path.to === rider.lane ? v.path.len - v.s + rider.s : null;
        if (ahead !== null) {
          const d = ahead - (v.kind.length + 2) / 2;
          if (d > -1 && d < gap) {
            gap = Math.max(0.1, d);
            dv = v.v - 6;
          }
        }
      }
      // Any other vehicle whose path ahead crosses the rider's next few metres waits for them to pass
      // (cross traffic at junctions, turning traffic, oncoming traffic while the rider filters).
      if (rider && v.path.lane !== rider.lane && Math.hypot(v.obj.position.x - rider.x, v.obj.position.z - rider.z) < 45) {
        const half = v.kind.length / 2;
        const fwd = Math.max(6, rider.speed * 1.5);
        for (let d = half; d <= half + 14; d += 1.5) {
          const q = pointAhead(v, d);
          if (riderDist(q, rider, fwd) < 1.7) {
            const g = Math.max(0.1, d - half - 1);
            if (g < gap) {
              gap = g;
              dv = v.v;
            }
            break;
          }
        }
      }
      // Slow for the curve of a connector (turns), not only for traffic.
      const vLimit = v.path.lane ? v0 : Math.min(v0, 5);
      const sStar = S0 + Math.max(0, v.v * T + (v.v * dv) / (2 * Math.sqrt(A * B)));
      const acc = A * (1 - Math.pow(v.v / Math.max(0.1, vLimit), 4) - (Number.isFinite(gap) ? Math.pow(sStar / Math.max(0.1, gap), 2) : 0));
      v.v = Math.max(0, v.v + Math.max(-8, acc) * dt);
      const ds = v.v * dt;
      v.s += ds;
      v.spin += ds / v.kind.wheelR;

      while (v.s > v.path.len) {
        v.s -= v.path.len;
        if (v.path.lane) {
          v.path = connector(v.path.lane, v.next);
        } else {
          const lane = v.path.to!;
          v.path = lanePath(lane);
          v.next = pickNext(lane, v.r);
        }
      }
      // Keep one shared Path object per lane, so leader search finds vehicles on the same lane.
      if (v.path.lane) v.path = sharedLanePath(v.path.lane);

      const p = at(v.path.pts, v.path.cum, v.s);
      // Last resort: a vehicle that still ends up on the rider (e.g. it was already in the junction)
      // is moved away rather than drawn through the scooter.
      if (rider && Math.hypot(p.x - rider.x, p.z - rider.z) < v.kind.length / 2 + 1.5) {
        const back = pointAhead(v, -v.kind.length / 2);
        const front = pointAhead(v, v.kind.length / 2);
        if (segDist(rider.x, rider.z, back.x, back.z, front.x, front.z) < 1.3) {
          spawn(v, focus, lite ? 120 : 160, lite ? 200 : 300);
          v.obj.visible = false;
          continue;
        }
      }
      const near = Math.hypot(p.x - focus.x, p.z - focus.z) < (lite ? 170 : 260);
      v.obj.visible = near;
      if (!near) continue;
      v.obj.position.set(p.x, 0, p.z);
      // Heading from a short look-ahead, so turns are smooth.
      const q = at(v.path.pts, v.path.cum, Math.min(v.path.len, v.s + 1.5));
      tmp.set(q.x - p.x, 0, q.z - p.z);
      if (tmp.lengthSq() > 1e-6) v.obj.rotation.y = Math.atan2(tmp.x, tmp.z);
      for (const w of v.wheels) {
        if (v.kind.wheelAxis === 'x') w.rotation.x = v.spin;
        else w.rotation.z = -v.spin;
      }
    }
  };

  const shared = new Map<Lane, Path>();
  function sharedLanePath(l: Lane): Path {
    let p = shared.get(l);
    if (!p) shared.set(l, (p = lanePath(l)));
    return p;
  }

  /** A point `d` metres along the vehicle's way (negative: behind), into its next path if needed. */
  function pointAhead(v: Vehicle, d: number): { x: number; z: number } {
    const s1 = v.s + d;
    if (s1 <= v.path.len) return at(v.path.pts, v.path.cum, Math.max(0, s1));
    const next = v.path.lane ? connector(v.path.lane, v.next) : sharedLanePath(v.path.to!);
    return at(next.pts, next.cum, Math.min(next.len, s1 - v.path.len));
  }
  /** Distance from a point to the rider's stretch of road: 2 m behind them to `fwd` metres ahead. */
  function riderDist(q: { x: number; z: number }, r: RiderObstacle, fwd: number): number {
    return segDist(q.x, q.z, r.x - r.hx * 2, r.z - r.hz * 2, r.x + r.hx * fwd, r.z + r.hz * fwd);
  }

  const laneBusy: Traffic['laneBusy'] = (lane, s, fwd) => {
    const list = onPath.get(sharedLanePath(lane));
    if (!list) return false;
    return list.some((v) => v.obj.visible && v.s + v.kind.length / 2 > s - 1.5 && v.s - v.kind.length / 2 < s + fwd);
  };

  const occlude: Traffic['occlude'] = (cam, focus) => {
    const dx = focus.x - cam.x;
    const dz = focus.z - cam.z;
    const L2 = dx * dx + dz * dz;
    for (const v of vehicles) {
      if (!v.obj.visible) continue;
      const p = v.obj.position;
      const k = L2 > 1e-6 ? Math.max(0, Math.min(1, ((p.x - cam.x) * dx + (p.z - cam.z) * dz) / L2)) : 0;
      const d = Math.hypot(cam.x + dx * k - p.x, cam.z + dz * k - p.z);
      // Footprint radius: half the length covers any heading.
      if (d < v.kind.length / 2 + 0.6) v.obj.visible = false;
    }
  };

  return {
    group,
    occlude,
    laneBusy,
    update,
    count: () => vehicles.filter((v) => v.obj.visible).length,
    dispose: () => {
      group.traverse((o) => {
        const m = o as THREE.Mesh;
        // Only per-vehicle colour clones: the shared model and procedural templates are reused.
        if (m.isMesh && (m.material as THREE.Material).userData.perVehicle) (m.material as THREE.Material).dispose();
      });
      connectorCache.clear();
    },
  };
}

function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const L2 = dx * dx + dz * dz;
  const k = L2 > 1e-9 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / L2)) : 0;
  return Math.hypot(ax + dx * k - px, az + dz * k - pz);
}
