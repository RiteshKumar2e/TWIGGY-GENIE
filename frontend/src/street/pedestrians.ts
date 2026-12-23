/**
 * Pedestrians: motion-captured Rocketbox people (MIT) walking the sidewalks, and a few standing at shop
 * fronts. A small pool is kept around the camera: someone who falls far behind is moved to a sidewalk
 * well ahead, out of close view, so the street stays busy without hundreds of skinned meshes. Walk
 * cycles advance with the distance actually walked, so feet do not slide. At a signalised junction
 * people use the zebra crossing: they wait at the kerb and cross only while that road has red, with
 * enough red left to get across, then carry on along the sidewalk on the far side.
 */
import * as THREE from 'three';
import { loadHuman, WALKER_IDS, type Clip, type Human, type HumanId } from '../components/humans';
import { rng } from './builder';
import { at, redLeft, type Crossing, type Network, type V2, type Walkway } from './network';
import { KERB } from './roads';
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
      if (f) {
        w.cross = null;
        w.idle = { x: f.x + f.nz * (r() - 0.5) * 2, z: f.z - f.nx * (r() - 0.5) * 2, rot: Math.atan2(-f.nx, -f.nz) + (r() - 0.5) * 1.2, clip: r() < 0.5 ? 'idle_look_around' : 'idle_neutral' };
        w.way = null;
        return true;
      }
    }
    for (let tries = 0; tries < 30; tries++) {
      const way = ways[Math.floor(r() * ways.length)];
      if (!way) return false;
      const s = r() * way.len;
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
  const poseWalk = (w: Walker, from: V2, to: V2, dt: number, y: number) => {
    const len = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const cr = w.cross!;
    cr.u = Math.min(1, cr.u + (w.speed * dt) / Math.max(0.1, len));
    w.dist += w.speed * dt;
    const root = w.human.root;
    root.position.set(from[0] + (to[0] - from[0]) * cr.u, y, from[1] + (to[1] - from[1]) * cr.u);
    const want = Math.atan2(to[0] - from[0], to[1] - from[1]);
    let dr = want - root.rotation.y;
    dr = Math.atan2(Math.sin(dr), Math.cos(dr));
    root.rotation.y += dr * Math.min(1, dt * 6);
    w.human.pose([{ clip: 'walk_neutral', time: w.human.walkTime('walk_neutral', w.dist), weight: 1 }]);
  };

  let started = false;
  const update: Pedestrians['update'] = (dt, focus, ahead, t) => {
    if (!started) {
      for (const w of walkers) if (!place(w, focus, 6, 110)) w.human.root.visible = false;
      started = true;
    }
    for (const w of walkers) {
      const root = w.human.root;
      // Recycle anyone left far behind: they reappear on a sidewalk well ahead.
      const here = w.cross ? root.position.clone().setY(0) : w.idle ? new THREE.Vector3(w.idle.x, 0, w.idle.z) : w.way ? (() => { const p = at(w.way.pts, w.way.cum, w.s); return new THREE.Vector3(p.x, 0, p.z); })() : null;
      if (!here || here.distanceTo(focus) > 150) {
        root.visible = place(w, ahead, 70, 140);
        continue;
      }
      if (w.idle) {
        root.position.set(w.idle.x, KERB, w.idle.z);
        root.rotation.y = w.idle.rot;
        w.dist += dt;
        w.human.pose([{ clip: w.idle.clip, time: w.dist, weight: 1 }]);
        root.visible = true;
        continue;
      }
      if (w.cross) {
        const cr = w.cross;
        if (cr.step === 'approach') {
          poseWalk(w, cr.start, cr.from, dt, KERB);
          if (cr.u >= 1) [cr.step, cr.u] = ['wait', 0];
        } else if (cr.step === 'wait') {
          // Cross only on red for this road's traffic, with time to spare.
          const need = Math.hypot(cr.to[0] - cr.from[0], cr.to[1] - cr.from[1]) / w.speed + 2;
          w.dist += dt;
          const root2 = w.human.root;
          root2.position.set(cr.from[0], KERB, cr.from[1]);
          root2.rotation.y = Math.atan2(cr.to[0] - cr.from[0], cr.to[1] - cr.from[1]);
          w.human.pose([{ clip: 'idle_neutral', time: w.dist, weight: 1 }]);
          if (redLeft(cr.c.junction, cr.c.phaseA, t) >= need) [cr.step, cr.u] = ['over', 0];
        } else {
          poseWalk(w, cr.from, cr.to, dt, cr.u < 0.06 || cr.u > 0.94 ? KERB : 0);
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
        w.s += w.dir * w.speed * dt;
        w.dist += w.speed * dt;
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
