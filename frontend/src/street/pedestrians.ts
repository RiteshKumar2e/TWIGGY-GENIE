/**
 * Pedestrians: motion-captured Rocketbox people (MIT) walking the sidewalks, and a few standing at shop
 * fronts. A small pool is kept around the camera: someone who falls far behind is moved to a sidewalk
 * well ahead, out of close view, so the street stays busy without hundreds of skinned meshes. Walk
 * cycles advance with the distance actually walked, so feet do not slide. At a signalised junction
 * people use the zebra crossing: they wait at the kerb and cross only while that road has red, with
 * enough red left to get across, then carry on along the sidewalk on the far side.
 *
 * Where a mapped building stands on a sidewalk (the footprint and the road data disagree), that stretch
 * is not walkable: people turn back before it instead of walking through the wall. Nobody steps onto a
 * crossing while a vehicle is near it, and anyone on a crossing pauses while a vehicle is close
 * (vehicle positions are read from the scene's 'traffic' group, read-only). Far walkers animate at a
 * lower rate (distance LOD); the pool size is fixed.
 */
import * as THREE from 'three';
import { loadHuman, WALKER_IDS, type Clip, type Human, type HumanId } from '../components/humans';
import { rng } from './builder';
import { at, redLeft, type Crossing, type Network, type V2, type Walkway } from './network';
import { KERB } from './roads';
import { SolidGrid, surfaceY } from './scatter';
import type { BuildingsResult } from './buildings';

interface Walker {
  human: Human;
  way: Walkway | null;
  s: number;
  dir: 1 | -1;
  speed: number;
  dist: number;
  idle: { x: number; z: number; rot: number; clip: Clip } | null;
  lane: number; // sideways offset on the sidewalk, so people pass each other
  turn: number; // seconds left of a turn-around
  /** On the way over a zebra crossing: to its kerb, waiting there, then across. */
  cross: { c: Crossing; from: V2; to: V2; step: 'approach' | 'wait' | 'over'; start: V2; u: number } | null;
}

export interface Pedestrians { group: THREE.Group; update: (dt: number, focus: THREE.Vector3, ahead: THREE.Vector3, t: number) => void; count: () => number; dispose: () => void }

const IDS: HumanId[] = [...WALKER_IDS, 'man', 'woman', 'neutral'];

export async function buildPedestrians(net: Network, b: BuildingsResult, seed: number, lite: boolean, isAlive: () => boolean, warm: (h: Human[]) => Promise<void>): Promise<Pedestrians> {
  const group = new THREE.Group();
  group.name = 'pedestrians';
  const r = rng(seed ^ 0xbeef);
  const ways = net.walkways.filter((w) => w.len > 12);
  // Walkable stretches: sample each sidewalk every 0.75 m; a sample inside (or brushing) a building is blocked.
  const grid = new SolidGrid(b.solids);
  const STEP = 0.75;
  const blockedAt = new Map<Walkway, Uint8Array>();
  for (const w of ways) {
    const n = Math.ceil(w.len / STEP) + 1;
    const a = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const p = at(w.pts, w.cum, Math.min(w.len, i * STEP));
      if (grid.hit(p.x, p.z, 0.35) !== null) a[i] = 1;
    }
    blockedAt.set(w, a);
  }
  const walkable = (w: Walkway, s: number) => !blockedAt.get(w)?.[Math.max(0, Math.round(s / STEP))];
  const yCache = new Map<string, number>();
  /** Ground height under a crossing end / standing spot (kerb on a sidewalk, else road or ground). */
  const yAt = (x: number, z: number) => {
    const k = `${Math.round(x * 4)},${Math.round(z * 4)}`;
    let y = yCache.get(k);
    if (y === undefined) yCache.set(k, (y = surfaceY(net, x, z)));
    return y;
  };
  let traffic: THREE.Object3D | null | undefined;
  /** Distance from (x, z) to the nearest visible vehicle (traffic group, read-only). */
  const vehicleNear = (x: number, z: number, within: number) => {
    traffic ??= group.parent?.getObjectByName('traffic') ?? undefined;
    if (!traffic) return false;
    for (const v of traffic.children) {
      if (!v.visible) continue;
      if (Math.abs(v.position.x - x) < within && Math.abs(v.position.z - z) < within && Math.hypot(v.position.x - x, v.position.z - z) < within) return true;
    }
    return false;
  };
  const n = lite ? 8 : 18;
  const humans = await Promise.all(Array.from({ length: n }, (_, i) => loadHuman(IDS[i % IDS.length]!).catch(() => null)));
  const ok = humans.filter((h): h is Human => !!h);
  if (!isAlive() || !ok.length) return { group, update: () => {}, count: () => 0, dispose: () => {} };
  await warm(ok);

  const walkers: Walker[] = ok.map((human, i) => {
    // Shadows are cheap blobs (humans.ts contact shadow); skinned shadow casting only on desktop.
    human.root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) o.castShadow = !lite;
    });
    group.add(human.root);
    return { human, way: null, s: 0, dir: 1, speed: 1.15 + r() * 0.35, dist: r() * 10, idle: null, lane: (r() - 0.5) * 0.9, turn: 0, cross: null, ...(i < 0 ? {} : {}) };
  });

  /** Put a walker somewhere between `min` and `max` metres from `around`. */
  const place = (w: Walker, around: THREE.Vector3, min: number, max: number) => {
    // A shop front: someone standing there.
    if (b.shopFronts.length && r() < 0.25) {
      const cands = b.shopFronts.filter((f) => {
        const d = Math.hypot(f.x - around.x, f.z - around.z);
        return d > min && d < max;
      });
      const f = cands[Math.floor(r() * cands.length)];
      const ix = f ? f.x + f.nz * (r() - 0.5) * 2 : 0;
      const iz = f ? f.z - f.nx * (r() - 0.5) * 2 : 0;
      // Standing at a shop front: only off the carriageway and outside every building.
      if (f && net.roadClearance(ix, iz) > 0.4 && grid.hit(ix, iz, 0.3) === null) {
        w.cross = null;
        w.idle = { x: ix, z: iz, rot: Math.atan2(-f.nx, -f.nz) + (r() - 0.5) * 1.2, clip: r() < 0.5 ? 'idle_look_around' : 'idle_neutral' };
        w.way = null;
        return true;
      }
    }
    for (let tries = 0; tries < 30; tries++) {
      const way = ways[Math.floor(r() * ways.length)];
      if (!way) return false;
      const s = r() * way.len;
      if (!walkable(way, s)) continue;
      const p = at(way.pts, way.cum, s);
      const d = Math.hypot(p.x - around.x, p.z - around.z);
      if (d < min || d > max) continue;
      w.way = way;
      w.s = s;
      w.dir = r() < 0.5 ? 1 : -1;
      w.idle = null;
      w.cross = null;
      return true;
    }
    return false;
  };

  /** A crossing with a kerb end within 7 m of (x, z): the one this walker can use from here. */
  const crossingNear = (x: number, z: number): { c: Crossing; from: V2; to: V2 } | null => {
    let best: { c: Crossing; from: V2; to: V2 } | null = null;
    let bd = 7;
    for (const c of net.crossings) {
      const da = Math.hypot(c.a[0] - x, c.a[1] - z);
      const db = Math.hypot(c.b[0] - x, c.b[1] - z);
      if (da < bd) [best, bd] = [{ c, from: c.a, to: c.b }, da];
      if (db < bd) [best, bd] = [{ c, from: c.b, to: c.a }, db];
    }
    return best;
  };
  /** After crossing: the sidewalk that starts or ends at the far kerb, walked away from the junction. */
  const joinWalkway = (w: Walker, x: number, z: number) => {
    let best: { way: Walkway; s: number; dir: 1 | -1 } | null = null;
    let bd = 8;
    for (const way of ways) {
      const p0 = way.pts[0]!;
      const p1 = way.pts[way.pts.length - 1]!;
      const d0 = Math.hypot(p0[0] - x, p0[1] - z);
      const d1 = Math.hypot(p1[0] - x, p1[1] - z);
      if (d0 < bd) [best, bd] = [{ way, s: 0.6, dir: 1 }, d0];
      if (d1 < bd) [best, bd] = [{ way, s: way.len - 0.6, dir: -1 }, d1];
    }
    if (!best) return false;
    w.way = best.way;
    w.s = best.s;
    w.dir = best.dir;
    return true;
  };
  const poseWalk = (w: Walker, from: V2, to: V2, dt: number, y: number | null) => {
    const len = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const cr = w.cross!;
    cr.u = Math.min(1, cr.u + (w.speed * dt) / Math.max(0.1, len));
    w.dist += w.speed * dt;
    const root = w.human.root;
    const x = from[0] + (to[0] - from[0]) * cr.u;
    const z = from[1] + (to[1] - from[1]) * cr.u;
    root.position.set(x, y ?? yAt(x, z), z);
    const want = Math.atan2(to[0] - from[0], to[1] - from[1]);
    let dr = want - root.rotation.y;
    dr = Math.atan2(Math.sin(dr), Math.cos(dr));
    root.rotation.y += dr * Math.min(1, dt * 6);
    w.human.pose([{ clip: 'walk_neutral', time: w.human.walkTime('walk_neutral', w.dist), weight: 1 }]);
  };

  let started = false;
  let frame = 0;
  const update: Pedestrians['update'] = (dt0, focus, ahead, t) => {
    frame++;
    if (!started) {
      for (const w of walkers) if (!place(w, focus, 6, 110)) w.human.root.visible = false;
      started = true;
    }
    for (const [wi, w] of walkers.entries()) {
      const root = w.human.root;
      // Distance LOD: beyond 60 m a walker is stepped (and its skeleton posed) every third frame.
      const far = root.position.distanceTo(focus) > 60;
      if (far && (frame + wi) % 3 !== 0) continue;
      const dt = far ? dt0 * 3 : dt0;
      // Recycle anyone left far behind: they reappear on a sidewalk well ahead.
      const here = w.cross ? root.position.clone().setY(0) : w.idle ? new THREE.Vector3(w.idle.x, 0, w.idle.z) : w.way ? (() => { const p = at(w.way.pts, w.way.cum, w.s); return new THREE.Vector3(p.x, 0, p.z); })() : null;
      if (!here || here.distanceTo(focus) > 150) {
        root.visible = place(w, ahead, 70, 140);
        continue;
      }
      if (w.idle) {
        root.position.set(w.idle.x, yAt(w.idle.x, w.idle.z), w.idle.z);
        root.rotation.y = w.idle.rot;
        w.dist += dt;
        w.human.pose([{ clip: w.idle.clip, time: w.dist, weight: 1 }]);
        root.visible = true;
        continue;
      }
      if (w.cross) {
        const cr = w.cross;
        if (cr.step === 'approach') {
          poseWalk(w, cr.start, cr.from, dt, null);
          if (cr.u >= 1) [cr.step, cr.u] = ['wait', 0];
        } else if (cr.step === 'wait') {
          // Cross only on red for this road's traffic, with time to spare.
          const need = Math.hypot(cr.to[0] - cr.from[0], cr.to[1] - cr.from[1]) / w.speed + 2;
          w.dist += dt;
          const root2 = w.human.root;
          root2.position.set(cr.from[0], yAt(cr.from[0], cr.from[1]), cr.from[1]);
          root2.rotation.y = Math.atan2(cr.to[0] - cr.from[0], cr.to[1] - cr.from[1]);
          w.human.pose([{ clip: 'idle_neutral', time: w.dist, weight: 1 }]);
          // Step out only on red for this road, with time to spare, and with no vehicle near the crossing.
          const mid: V2 = [(cr.from[0] + cr.to[0]) / 2, (cr.from[1] + cr.to[1]) / 2];
          const clearOfTraffic = !vehicleNear(mid[0], mid[1], 6.5) && !vehicleNear(cr.from[0], cr.from[1], 4);
          if (redLeft(cr.c.junction, cr.c.phaseA, t) >= need && clearOfTraffic) [cr.step, cr.u] = ['over', 0];
        } else {
          // On the crossing: pause while a vehicle is close (it should be stopped at the line; if not, wait).
          const px = root.position.x;
          const pz = root.position.z;
          if (vehicleNear(px, pz, 3.2) && cr.u > 0.05 && cr.u < 0.95) {
            w.dist += dt;
            w.human.pose([{ clip: 'idle_neutral', time: w.dist, weight: 1 }]);
            root.visible = true;
            continue;
          }
          poseWalk(w, cr.from, cr.to, dt, null);
          if (cr.u >= 1) {
            w.cross = null;
            if (!joinWalkway(w, cr.to[0], cr.to[1])) {
              // No sidewalk continues here: wait and cross back.
              w.cross = { c: cr.c, from: cr.to, to: cr.from, step: 'wait', start: cr.to, u: 0 };
            }
          }
        }
        root.visible = true;
        continue;
      }
      const way = w.way!;
      if (w.turn > 0) {
        w.turn -= dt;
      } else {
        const next = w.s + w.dir * w.speed * dt;
        if (!walkable(way, next + w.dir * 0.6)) {
          // A building stands on the sidewalk ahead: turn around instead of walking through it.
          w.dir = (w.dir * -1) as 1 | -1;
          w.turn = 0.8;
        } else {
          w.s = next;
          w.dist += w.speed * dt;
        }
        if (w.s < 0.5 || w.s > way.len - 0.5) {
          // End of the sidewalk (a junction mouth): over the zebra crossing if there is one here
          // (most of the time), otherwise turn around.
          w.s = Math.max(0.5, Math.min(way.len - 0.5, w.s));
          const p = at(way.pts, way.cum, w.s);
          const near = r() < 0.8 ? crossingNear(p.x, p.z) : null;
          if (near) {
            w.cross = { ...near, step: 'approach', start: [p.x, p.z], u: 0 };
            continue;
          }
          w.dir = (w.dir * -1) as 1 | -1;
          w.turn = 0.8;
        }
      }
      const p = at(way.pts, way.cum, w.s);
      const hx = p.dx * w.dir;
      const hz = p.dz * w.dir;
      // Keep to one side of the sidewalk.
      root.position.set(p.x + hz * w.lane * 0.5, way.road.sw > 0 ? KERB : 0, p.z - hx * w.lane * 0.5);
      const want = Math.atan2(hx, hz);
      let dr = want - root.rotation.y;
      dr = Math.atan2(Math.sin(dr), Math.cos(dr));
      root.rotation.y += dr * Math.min(1, dt * 6);
      w.human.pose(w.turn > 0 ? [{ clip: 'idle_neutral', time: w.dist, weight: 1 }] : [{ clip: 'walk_neutral', time: w.human.walkTime('walk_neutral', w.dist), weight: 1 }]);
      root.visible = true;
    }
  };

  return {
    group,
    update,
    count: () => walkers.filter((w) => w.human.root.visible).length,
    dispose: () => walkers.forEach((w) => w.human.dispose()),
  };
}
