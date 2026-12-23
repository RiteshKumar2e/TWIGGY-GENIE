/**
 * Vegetation and street furniture, placed from the street layout (never on a carriageway, never in a
 * building, never in a junction mouth) with a seeded generator: the same street looks the same on
 * every visit. Placement is simulated: open data does not map individual trees or poles here.
 */
import * as THREE from 'three';
import { instanced, prepare, type AssetId } from './assets';
import { rng } from './builder';
import { at, inCut, type Network } from './network';
import { openSpans, KERB } from './roads';
import type { BuildingsResult } from './buildings';

export class SolidGrid {
  private cells = new Map<string, number[]>();
  constructor(private readonly solids: BuildingsResult['solids'], private readonly cell = 30) {
    solids.forEach((s, i) => {
      for (let gx = Math.floor(s.minX / cell); gx <= Math.floor(s.maxX / cell); gx++)
        for (let gz = Math.floor(s.minZ / cell); gz <= Math.floor(s.maxZ / cell); gz++) {
          const k = `${gx},${gz}`;
          const l = this.cells.get(k);
          if (l) l.push(i);
          else this.cells.set(k, [i]);
        }
    });
  }
  /** Building top if (x, z) is inside a footprint grown by `pad` metres, else null. */
  hit(x: number, z: number, pad = 0): number | null {
    // Every cell the padded point reaches: a footprint just across a cell edge still counts.
    for (let gx = Math.floor((x - pad) / this.cell); gx <= Math.floor((x + pad) / this.cell); gx++)
      for (let gz = Math.floor((z - pad) / this.cell); gz <= Math.floor((z + pad) / this.cell); gz++) {
        const l = this.cells.get(`${gx},${gz}`);
        if (!l) continue;
        for (const i of l) {
          const s = this.solids[i]!;
          if (x < s.minX - pad || x > s.maxX + pad || z < s.minZ - pad || z > s.maxZ + pad) continue;
          if (inside(s.ring, x, z) || (pad > 0 && edgeDist(s.ring, x, z) < pad)) return s.top;
        }
      }
    return null;
  }
}

function inside(r: Array<[number, number]>, x: number, z: number) {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, zi] = r[i]!;
    const [xj, zj] = r[j]!;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi || 1e-9) + xi) c = !c;
  }
  return c;
}
function edgeDist(r: Array<[number, number]>, x: number, z: number) {
  let best = Infinity;
  for (let i = 0; i < r.length; i++) {
    const [ax, az] = r[i]!;
    const [bx, bz] = r[(i + 1) % r.length]!;
    const ex = bx - ax;
    const ez = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez || 1)));
    best = Math.min(best, Math.hypot(ax + t * ex - x, az + t * ez - z));
  }
  return best;
}

type Placement = { id: AssetId; x: number; y: number; z: number; rot: number; scale: number };

export interface ScatterPlan {
  items: Placement[];
  /** Points where props stand (for pedestrians and the camera to keep clear of). */
  blockers: Array<[number, number, number]>;
}

export function planScatter(net: Network, b: BuildingsResult, solids: SolidGrid, seed: number, lite: boolean): ScatterPlan {
  const r = rng(seed);
  const items: Placement[] = [];
  const blockers: Array<[number, number, number]> = [];
  const nearShop = (x: number, z: number, d: number) => b.shopFronts.some((s) => Math.hypot(s.x - x, s.z - z) < d);
  const free = (x: number, z: number, pad: number) => solids.hit(x, z, pad) === null && net.roadClearance(x, z) > pad * 0.5;
  const density = lite ? 0.55 : 1;
  // Junction areas stay open: no tree where turning traffic and crossings are.
  const nearJunction = (x: number, z: number) => net.junctions.some((j) => Math.hypot(j.x - x, j.z - z) < Math.max(9, ...j.arms.map((m) => m.road.hw + 5)));

  for (const road of net.roads) {
    const spans = openSpans(road, 6);
    const main = road.cls === 'trunk' || road.cls === 'primary' || road.cls === 'secondary';
    for (const [s0, s1] of spans) {
      for (const side of [1, -1] as const) {
        // Street trees in the back of the sidewalk (or on the verge where there is none).
        let s = s0 + 4 + r() * 8;
        while (s < s1 - 4) {
          const p = at(road.pts, road.cum, s);
          const lat = road.hw + Math.max(1, road.sw) - 0.55;
          const x = p.x + p.dz * side * lat;
          const z = p.z - p.dx * side * lat;
          if (r() < 0.7 * density && free(x, z, 1.4) && net.roadClearance(x, z) > 1.5 && !nearJunction(x, z) && !nearShop(x, z, 5) && !inCut(road, s, 4)) {
            const id: AssetId = r() < 0.5 ? 'island_tree_01' : 'island_tree_02';
            items.push({ id, x, y: road.sw > 0 ? KERB : 0, z, rot: r() * Math.PI * 2, scale: 0.8 + r() * 0.45 });
            blockers.push([x, z, 0.6]);
          }
          s += 14 + r() * 14;
        }
        // Bushes and grass between the sidewalk and the buildings.
        s = s0 + r() * 6;
        while (s < s1) {
          const p = at(road.pts, road.cum, s);
          const lat = road.hw + road.sw + 0.9 + r() * 1.6;
          const x = p.x + p.dz * side * lat;
          const z = p.z - p.dx * side * lat;
          if (free(x, z, 0.8) && !nearShop(x, z, 3)) {
            const k = r();
            if (k < 0.3 * density) items.push({ id: 'shrub_02', x, y: 0, z, rot: r() * 6.28, scale: 0.55 + r() * 0.6 });
            else if (k < 0.75 * density) items.push({ id: 'grass_medium_01', x, y: 0, z, rot: r() * 6.28, scale: 0.8 + r() * 0.6 });
          }
          s += 3 + r() * 5;
        }
      }
      // Electricity poles along one kerb (not on service lanes), street lamps on main roads.
      if (road.cls !== 'service') for (let s = s0 + 8; s < s1 - 3; s += 42 + r() * 10) {
        const p = at(road.pts, road.cum, s);
        const lat = road.hw + 0.45;
        const x = p.x + p.dz * lat;
        const z = p.z - p.dx * lat;
        if (!free(x, z, 0.5) || nearShop(x, z, 2.5)) continue;
        items.push({ id: 'modular_electricity_poles', x, y: road.sw > 0 ? KERB : 0, z, rot: Math.atan2(p.dx, p.dz), scale: 1 });
        blockers.push([x, z, 0.4]);
      }
      if (main) {
        for (let s = s0 + 18; s < s1 - 3; s += 36) {
          const p = at(road.pts, road.cum, s);
          const lat = -(road.hw + 0.45);
          const x = p.x + p.dz * lat;
          const z = p.z - p.dx * lat;
          if (!free(x, z, 0.5) || nearShop(x, z, 2.5)) continue;
          items.push({ id: 'street_lamp_01', x, y: KERB, z, rot: Math.atan2(-p.dz, p.dx), scale: 1 });
          blockers.push([x, z, 0.3]);
        }
      }
    }
  }
  // Market fronts: crates of produce on the pavement, and a bin now and then.
  for (const f of b.shopFronts) {
    if (f.kind === 2 || r() < 0.3) {
      const n = 2 + Math.floor(r() * 4);
      for (let i = 0; i < n; i++) {
        const along = (i - n / 2) * 0.62;
        const x = f.x - f.nx * 0.9 + f.nz * along;
        const z = f.z - f.nz * 0.9 - f.nx * along;
        items.push({ id: 'plastic_crate_01', x, y: KERB + (i % 3 === 2 ? 0.32 : 0), z, rot: Math.atan2(f.nx, f.nz) + (r() - 0.5) * 0.2, scale: 1 });
        blockers.push([x, z, 0.4]);
      }
    } else if (r() < 0.35) {
      const x = f.x + f.nz * (f.width / 2 - 0.4);
      const z = f.z - f.nx * (f.width / 2 - 0.4);
      items.push({ id: 'metal_trash_can', x, y: KERB, z, rot: r() * 6.28, scale: 1 });
      blockers.push([x, z, 0.4]);
    } else if (r() < 0.3) {
      items.push({ id: 'planter_box_01', x: f.x - f.nx * 0.5, y: KERB, z: f.z - f.nz * 0.5, rot: Math.atan2(f.nx, f.nz), scale: 1 });
    }
  }
  // Open ground: where the map has no building for a good distance (parks, campuses, open plots),
  // trees, bushes and grass instead of bare soil, so such stretches read as the green spaces they are.
  {
    const route = net.route;
    const cap = lite ? 160 : 420;
    let placed = 0;
    for (let s = 0; s < route.len && placed < cap; s += 14) {
      const p = at(route.pts, route.cum, s);
      for (const side of [1, -1] as const) {
        for (let off = route.hw + 9; off < 125 && placed < cap; off += 11 + r() * 5) {
          const x = p.x + p.dz * side * off + (r() - 0.5) * 6;
          const z = p.z - p.dx * side * off + (r() - 0.5) * 6;
          if (solids.hit(x, z, 11) !== null || net.roadClearance(x, z) < 4 || nearShop(x, z, 8)) continue;
          const k = r();
          if (k < 0.42 * density) {
            items.push({ id: r() < 0.5 ? 'island_tree_01' : 'island_tree_02', x, y: 0, z, rot: r() * Math.PI * 2, scale: 0.85 + r() * 0.5 });
            blockers.push([x, z, 0.6]);
            placed++;
          } else if (k < 0.6 * density) {
            items.push({ id: 'shrub_02', x, y: 0, z, rot: r() * 6.28, scale: 0.7 + r() * 0.7 });
          } else if (k < 0.85 * density) {
            items.push({ id: 'grass_medium_01', x, y: 0, z, rot: r() * 6.28, scale: 1 + r() * 0.8 });
          }
        }
      }
    }
  }

  return { items, blockers };
}

/** Real-world sizes the models are scaled to (metres). */
const SIZE: Partial<Record<AssetId, { height?: number; length?: number }>> = {
  island_tree_01: { height: 8.5 },
  island_tree_02: { height: 7.5 },
  shrub_01: { height: 1.1 },
  shrub_02: { height: 1.4 },
  shrub_04: { height: 0.8 },
  grass_medium_01: { height: 0.35 },
  modular_electricity_poles: { height: 8 },
  street_lamp_01: { height: 7.5 },
  metal_trash_can: { height: 0.95 },
  plastic_crate_01: { height: 0.3 },
  planter_box_01: { height: 0.6 },
};

/** Load the models in the plan and add them as instanced meshes (progressively, as each loads). */
/** How far away each kind is still drawn (metres): small things vanish into the fog first. */
const VIEW: Partial<Record<AssetId, number>> = { island_tree_01: 320, island_tree_02: 320, modular_electricity_poles: 240, street_lamp_01: 240, shrub_02: 110, grass_medium_01: 60, plastic_crate_01: 70, metal_trash_can: 80, planter_box_01: 80 };
const CHUNK = 120;

export interface ScatterLayer { missing: string[]; update: (camera: THREE.Vector3) => void }

/**
 * Load the models in the plan and add them as instanced meshes, one group per 120 m cell, so the
 * renderer culls cells outside the view and cells beyond each kind's view distance are hidden.
 */
export async function addScatter(plan: ScatterPlan, parent: THREE.Group, isAlive: () => boolean, lite: boolean): Promise<ScatterLayer> {
  const byId = new Map<AssetId, Placement[]>();
  for (const it of plan.items) {
    const l = byId.get(it.id);
    if (l) l.push(it);
    else byId.set(it.id, [it]);
  }
  const missing: string[] = [];
  const chunks: Array<{ g: THREE.Group; x: number; z: number; far: number }> = [];
  await Promise.all(
    [...byId].map(async ([id, list]) => {
      try {
        const p = await prepare(id, { ...SIZE[id], shadows: !lite || id.includes('tree') });
        if (!isAlive()) return;
        const cells = new Map<string, Placement[]>();
        for (const it of list) {
          const k = `${Math.floor(it.x / CHUNK)},${Math.floor(it.z / CHUNK)}`;
          const c = cells.get(k);
          if (c) c.push(it);
          else cells.set(k, [it]);
        }
        const q = new THREE.Quaternion();
        const up = new THREE.Vector3(0, 1, 0);
        for (const [k, items] of cells) {
          const mats = items.map((it) => new THREE.Matrix4().compose(new THREE.Vector3(it.x, it.y, it.z), q.setFromAxisAngle(up, it.rot).clone(), new THREE.Vector3(it.scale, it.scale, it.scale)));
          const g = instanced(p, mats, { castShadow: !lite ? id !== 'grass_medium_01' && id !== 'plastic_crate_01' : id.includes('tree') });
          g.name = `${id}@${k}`;
          const [cx, cz] = k.split(',').map(Number) as [number, number];
          chunks.push({ g, x: (cx + 0.5) * CHUNK, z: (cz + 0.5) * CHUNK, far: (VIEW[id] ?? 200) * (lite ? 0.7 : 1) });
          parent.add(g);
        }
      } catch {
        missing.push(id);
      }
    }),
  );
  return {
    missing,
    update: (cam) => {
      for (const c of chunks) c.g.visible = Math.hypot(c.x - cam.x, c.z - cam.z) < c.far + CHUNK * 0.71;
    },
  };
}
