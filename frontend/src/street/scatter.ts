/**
 * Vegetation and street furniture, placed from the street layout (never on a carriageway, never in a
 * building, never in a junction mouth) with a seeded generator: the same street looks the same on
 * every visit. Placement is simulated: open data does not map individual trees or poles here.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { instanced, prepare, prepareLevel, type AssetId, type Prepared } from './assets';
import { rng } from './builder';
import { at, inCut, type Network, type Road } from './network';
import { openSpans, KERB } from './roads';
import type { BuildingsResult } from './buildings';

/** The bare ground's height (the soil plane in engine.ts sits at roads.groundY). */
export const GROUND = -0.04;

/**
 * Height of whatever surface is at (x, z): carriageway 0, a sidewalk KERB (raised 15 cm, outside
 * junction mouths), else bare ground. Everything placed by the scatter stands on it, never floats.
 */
export function surfaceY(net: Network, x: number, z: number): number {
  if (net.roadClearance(x, z) < 0) return 0;
  const n = net.nearest(x, z);
  const road = n.road;
  if (!road || road.sw <= 0 || n.d > road.hw + road.sw) return GROUND;
  return inCut(road, arcAt(road, x, z), 0.2) ? GROUND : KERB;
}
/** Arc length of the point on `road` nearest to (x, z). */
function arcAt(road: Road, x: number, z: number): number {
  let best = Infinity;
  let bestS = 0;
  for (let i = 0; i + 1 < road.pts.length; i++) {
    const [ax, az] = road.pts[i]!;
    const [bx, bz] = road.pts[i + 1]!;
    const ex = bx - ax;
    const ez = bz - az;
    const l2 = ex * ex + ez * ez || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / l2));
    const d = Math.hypot(ax + t * ex - x, az + t * ez - z);
    if (d < best) [best, bestS] = [d, road.cum[i]! + t * Math.sqrt(l2)];
  }
  return bestS;
}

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

/** A street vendor: a tea stall or a fruit-and-vegetable push cart (procedural, merged into one mesh). */
export interface Vendor { kind: 'tea' | 'thela'; x: number; y: number; z: number; rot: number; seed: number }

export interface ScatterPlan {
  items: Placement[];
  vendors: Vendor[];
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
  const Y = (x: number, z: number) => surfaceY(net, x, z);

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
            items.push({ id, x, y: Y(x, z), z, rot: r() * Math.PI * 2, scale: 0.8 + r() * 0.45 });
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
            if (k < 0.3 * density) items.push({ id: 'shrub_02', x, y: Y(x, z), z, rot: r() * 6.28, scale: 0.55 + r() * 0.6 });
            else if (k < 0.75 * density) items.push({ id: 'grass_medium_01', x, y: Y(x, z), z, rot: r() * 6.28, scale: 0.8 + r() * 0.6 });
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
        items.push({ id: 'modular_electricity_poles', x, y: Y(x, z), z, rot: Math.atan2(p.dx, p.dz), scale: 1 });
        blockers.push([x, z, 0.4]);
      }
      if (main) {
        for (let s = s0 + 18; s < s1 - 3; s += 36) {
          const p = at(road.pts, road.cum, s);
          const lat = -(road.hw + 0.45);
          const x = p.x + p.dz * lat;
          const z = p.z - p.dx * lat;
          if (!free(x, z, 0.5) || nearShop(x, z, 2.5)) continue;
          items.push({ id: 'street_lamp_01', x, y: Y(x, z), z, rot: Math.atan2(-p.dz, p.dx), scale: 1 });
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
        items.push({ id: 'plastic_crate_01', x, y: Y(x, z) + (i % 3 === 2 ? 0.32 : 0), z, rot: Math.atan2(f.nx, f.nz) + (r() - 0.5) * 0.2, scale: 1 });
        blockers.push([x, z, 0.4]);
      }
    } else if (r() < 0.35) {
      const x = f.x + f.nz * (f.width / 2 - 0.4);
      const z = f.z - f.nx * (f.width / 2 - 0.4);
      items.push({ id: 'metal_trash_can', x, y: Y(x, z), z, rot: r() * 6.28, scale: 1 });
      blockers.push([x, z, 0.4]);
    } else if (r() < 0.3) {
      items.push({ id: 'planter_box_01', x: f.x - f.nx * 0.5, y: Y(f.x - f.nx * 0.5, f.z - f.nz * 0.5), z: f.z - f.nz * 0.5, rot: Math.atan2(f.nx, f.nz), scale: 1 });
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
            items.push({ id: r() < 0.5 ? 'island_tree_01' : 'island_tree_02', x, y: Y(x, z), z, rot: r() * Math.PI * 2, scale: 0.85 + r() * 0.5 });
            blockers.push([x, z, 0.6]);
            placed++;
          } else if (k < 0.6 * density) {
            items.push({ id: 'shrub_02', x, y: Y(x, z), z, rot: r() * 6.28, scale: 0.7 + r() * 0.7 });
          } else if (k < 0.85 * density) {
            items.push({ id: 'grass_medium_01', x, y: Y(x, z), z, rot: r() * 6.28, scale: 1 + r() * 0.8 });
          }
        }
      }
    }
  }

  // Street vendors: a tea stall or a fruit-and-vegetable cart beside food and market fronts, always on
  // the plot or verge beyond the sidewalk (never in a lane, on the walking line or inside a building).
  const vendors: Vendor[] = [];
  const maxVendors = lite ? 4 : 10;
  const taken = (x: number, z: number, d: number) => blockers.some(([bx, bz]) => Math.hypot(bx - x, bz - z) < d) || vendors.some((v) => Math.hypot(v.x - x, v.z - z) < 25);
  for (const f of b.shopFronts) {
    if (vendors.length >= maxVendors) break;
    if (f.kind === 0 && r() > 0.25) continue;
    const mx = f.x - f.nx * 1.6;
    const mz = f.z - f.nz * 1.6;
    for (const out of [1.4, 2.2, 3.0]) {
      const along = (r() - 0.5) * Math.max(0, f.width - 2);
      const x = mx + f.nx * out - f.nz * along;
      const z = mz + f.nz * out + f.nx * along;
      const n = net.nearest(x, z);
      const road = n.road;
      if (!road) break;
      const beyondWalk = n.d - (road.hw + road.sw); // > 0: past the sidewalk's outer edge
      if (beyondWalk < (road.sw > 0 ? 1.0 : 1.6) || net.roadClearance(x, z) < 1.6) continue;
      if (solids.hit(x, z, 1.15) !== null || nearJunction(x, z) || taken(x, z, 1.8)) continue;
      vendors.push({ kind: f.kind === 1 || r() < 0.35 ? 'tea' : 'thela', x, y: Y(x, z), z, rot: Math.atan2(f.nx, f.nz), seed: Math.floor(r() * 1e6) });
      blockers.push([x, z, 1.0]);
      break;
    }
  }

  // Nothing stands in a carriageway: drop any prop whose base ended up on asphalt.
  const kept = items.filter((it) => net.roadClearance(it.x, it.z) > 0.05);
  return { items: kept, blockers, vendors };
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
// A 0.3 m crate is ~5 px tall at 40 m (1280×720, 55° fov); its photo-scan mesh (10k triangles, no
// shared vertices) cannot be simplified, so it is simply not drawn further away.
const VIEW: Partial<Record<AssetId, number>> = { island_tree_01: 320, island_tree_02: 320, modular_electricity_poles: 240, street_lamp_01: 240, shrub_02: 110, grass_medium_01: 60, plastic_crate_01: 40, metal_trash_can: 80, planter_box_01: 80 };
const CHUNK = 120;
/**
 * Levels of detail, per instance: `[a, b]` draws the full model within a metres of the camera,
 * `<id>_lod1.glb` up to b and `<id>_lod2.glb` beyond (to the kind's view distance). Measured in the
 * street lab (2026-12-24, Radeon Vega 3): trees were over half the drawn triangles. Per tree: full
 * 31.7k / 25.8k, LOD1 14.5k / 11.7k, LOD2 2.0k / 1.7k (5% of the leaf cards, limbs simplified;
 * lodgen.mjs). The lamp LOD1 is 2.1k (from 10.7k), the shrub 1.3k (from 4.6k). LOD_HYST keeps an
 * instance near a boundary from flickering between levels.
 */
// Trees: full detail only within 30 m (beyond it LOD1 reads the same at 1280×720; Mumbai's tree-lined
// streets had ~280k full-detail tree triangles in view with 45 m).
const LOD: Partial<Record<AssetId, number[]>> = { island_tree_01: [30, 110], island_tree_02: [30, 110], street_lamp_01: [35], modular_electricity_poles: [35], shrub_02: [25] };
const LOD_HYST = 4;
/** Re-sort instances between levels only after the camera has moved this far (metres). */
const LOD_STEP = 2;

export interface ScatterLayer { missing: string[]; update: (camera: THREE.Vector3, focus?: THREE.Vector3) => void }

/** Tall props the chase camera can end up inside (or behind): hidden while they are in its way. */
const TALL: Partial<Record<AssetId, number>> = { island_tree_01: 4.6, island_tree_02: 4.3, street_lamp_01: 1.2, modular_electricity_poles: 1.2 };

/** One kind in one 120 m cell: its full-detail group and (optionally) its simplified group. Each
 * group's instanced meshes hold only the instances drawn at that level, packed at the front
 * (`count`); `saved` keeps every instance's matrix so they can be re-packed. */
interface Chunk {
  items: Placement[];
  x: number;
  z: number;
  far: number;
  /** Full detail first, then each simplified level. */
  levels: Array<{ g: THREE.Group; saved: Float32Array[] }>;
  /** Outer distance of each level (metres); the last is the view distance. */
  bounds: number[];
  tallR: number;
  /** Per instance: the level it is drawn at, or -1 when it is beyond the view distance. */
  level: Int8Array;
  hidden: Set<number>;
  shown: boolean;
}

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
  const chunks: Chunk[] = [];
  const vendorMesh = buildVendors(plan.vendors, !lite);
  if (vendorMesh) parent.add(vendorMesh);
  await Promise.all(
    [...byId].map(async ([id, list]) => {
      try {
        const opts = { ...SIZE[id], shadows: !lite || id.includes('tree') };
        const p = await prepare(id, opts);
        // The far levels are optional: if one fails to load, the nearer one is drawn in its place.
        const lod = LOD[id] ?? [];
        const lower: Prepared[] = [];
        for (let li = 1; li <= lod.length; li++) {
          const pl = await prepareLevel(`${id}_lod${li as 1 | 2}`, p, opts.shadows).catch(() => null);
          if (!pl) break;
          shareMaterials(p.object, pl.object);
          lower.push(pl);
        }
        if (!isAlive()) return;
        const far = (VIEW[id] ?? 200) * (lite ? 0.7 : 1);
        const bounds = [...lod.slice(0, lower.length), far];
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
          const castShadow = !lite ? id !== 'grass_medium_01' && id !== 'plastic_crate_01' : id.includes('tree');
          // The farthest tree level starts beyond the shadow camera's reach: it casts nothing.
          const groups = [p, ...lower].map((pl, li) => instanced(pl, mats, { castShadow: castShadow && li < 2 }));
          groups.forEach((g, li) => {
            g.name = li ? `${id}:lod${li}@${k}` : `${id}@${k}`;
            parent.add(g);
          });
          const save = (grp: THREE.Group) => ({ g: grp, saved: grp.children.map((c) => Float32Array.from((c as THREE.InstancedMesh).instanceMatrix.array)) });
          const [cx, cz] = k.split(',').map(Number) as [number, number];
          const chunk: Chunk = {
            items, x: (cx + 0.5) * CHUNK, z: (cz + 0.5) * CHUNK, far,
            levels: groups.map(save), bounds, tallR: TALL[id] ?? 0,
            level: new Int8Array(items.length), hidden: new Set(), shown: true,
          };
          // Until the first update places the camera: everything at full detail.
          pack(chunk);
          chunks.push(chunk);
        }
      } catch {
        missing.push(id);
      }
    }),
  );
  let lodX = Infinity;
  let lodZ = Infinity;
  return {
    missing,
    update: (cam, focus) => {
      const relod = Math.hypot(cam.x - lodX, cam.z - lodZ) > LOD_STEP;
      if (relod) {
        lodX = cam.x;
        lodZ = cam.z;
      }
      for (const c of chunks) {
        const d = Math.hypot(c.x - cam.x, c.z - cam.z);
        const shown = d < c.far + CHUNK * 0.71;
        const wasShown = c.shown;
        c.shown = shown;
        if (!shown) {
          for (const lv of c.levels) lv.g.visible = false;
          continue;
        }
        // Only cells within reach of the camera can hold a tall prop that is in its way.
        const close = d < CHUNK * 0.71 + (c.tallR ? CHUNK : 0);
        let changed = !wasShown;
        if (relod || !wasShown) changed = relevel(c, cam) || changed;
        if (c.tallR && focus && (close || c.hidden.size)) changed = rehide(c, cam, focus) || changed;
        if (changed) pack(c);
      }
    },
  };
}

/** Level of each instance by its own distance to the camera (with hysteresis). True if any changed. */
function relevel(c: Chunk, cam: THREE.Vector3): boolean {
  let changed = false;
  c.items.forEach((it, i) => {
    const lv = levelAt(Math.hypot(it.x - cam.x, it.z - cam.z), c.level[i]!, c.bounds);
    if (lv !== c.level[i]) {
      c.level[i] = lv;
      changed = true;
    }
  });
  return changed;
}

/**
 * The level for distance `d` given the current one: the first whose outer bound is beyond d, or -1
 * past the last (not drawn). The current level is kept within LOD_HYST metres of its bounds.
 */
export function levelAt(d: number, cur: number, bounds: number[]): number {
  const last = bounds.length - 1;
  if (cur >= 0 && cur <= last) {
    const lo = cur > 0 ? bounds[cur - 1]! - LOD_HYST : -Infinity;
    if (d >= lo && d < bounds[cur]! + LOD_HYST) return cur;
  } else if (cur < 0 && d >= bounds[last]! - LOD_HYST) return -1;
  for (let i = 0; i <= last; i++) if (d < bounds[i]!) return i;
  return -1;
}

/**
 * Hide the tall props the camera is inside (canopy or trunk) or that stand on the line from the
 * subject to the camera; they come back once they are clear. True if any changed.
 */
function rehide(c: Chunk, cam: THREE.Vector3, focus: THREE.Vector3): boolean {
  const ex = cam.x - focus.x;
  const ez = cam.z - focus.z;
  const len2 = ex * ex + ez * ez || 1;
  let changed = false;
  c.items.forEach((it, i) => {
    const near = Math.hypot(it.x - cam.x, it.z - cam.z) < c.tallR * it.scale;
    let block = false;
    if (!near) {
      // Trunk or pole between the subject and the camera (not right at the subject, which is never hidden by it).
      const k = ((it.x - focus.x) * ex + (it.z - focus.z) * ez) / len2;
      if (k > 0.15 && k < 1.05) block = Math.hypot(focus.x + ex * k - it.x, focus.z + ez * k - it.z) < 1.4;
    }
    const hide = near || block;
    if (hide === c.hidden.has(i)) return;
    changed = true;
    if (hide) c.hidden.add(i);
    else c.hidden.delete(i);
  });
  return changed;
}

/** Write each level's drawn instances (not hidden, at that level) to the front of its meshes. */
function pack(c: Chunk) {
  c.levels.forEach((lv, li) => {
    let n = 0;
    lv.g.children.forEach((child, ci) => {
      const m = child as THREE.InstancedMesh;
      const src = lv.saved[ci]!;
      const dst = m.instanceMatrix.array as Float32Array;
      n = 0;
      for (let i = 0; i < c.items.length; i++) {
        if (c.level[i] !== li || c.hidden.has(i)) continue;
        dst.set(src.subarray(i * 16, i * 16 + 16), n * 16);
        n++;
      }
      m.count = n;
      m.instanceMatrix.needsUpdate = true;
    });
    // An empty level is not drawn at all (no draw call, no program switch).
    lv.g.visible = c.shown && n > 0;
  });
}

/** Give the far level the full model's materials (matched by name), so both levels use the same
 * textures and shader programs: the LOD file's own texture copies are then never uploaded. */
function shareMaterials(full: THREE.Object3D, low: THREE.Object3D) {
  const byName = new Map<string, THREE.Material>();
  full.traverse((o) => {
    const m = (o as THREE.Mesh).material;
    if (m) for (const mm of Array.isArray(m) ? m : [m]) byName.set(mm.name, mm);
  });
  low.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const pick = (mm: THREE.Material) => byName.get(mm.name) ?? mm;
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(pick) : pick(mesh.material);
  });
}

/**
 * Street vendors as one merged mesh (vertex colours, one draw call): a tea stall (painted wooden
 * counter, tin roof on poles, kettle on a stove, a bench) or a fruit-and-vegetable push cart (thela:
 * wooden bed on four wheels, heaps of produce, a sun umbrella). Origin on the ground, facing +z.
 */
function buildVendors(vendors: Vendor[], shadows: boolean): THREE.Mesh | null {
  if (!vendors.length) return null;
  const parts: THREE.BufferGeometry[] = [];
  const m4 = new THREE.Matrix4();
  const put = (g: THREE.BufferGeometry, col: [number, number, number], local: THREE.Matrix4, world: THREE.Matrix4) => {
    const geo = g.index ? g.toNonIndexed() : g;
    if (geo !== g) g.dispose();
    geo.applyMatrix4(m4.multiplyMatrices(world, local));
    const n = geo.attributes.position!.count;
    const c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.set(col, i * 3);
    geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
    geo.deleteAttribute('uv');
    parts.push(geo);
  };
  const T = (x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(1, 1, 1));
  const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
  const cyl = (rt: number, rb: number, h: number, seg = 10) => new THREE.CylinderGeometry(rt, rb, h, seg);
  const PAINT: Array<[number, number, number]> = [[0.27, 0.5, 0.52], [0.62, 0.3, 0.22], [0.3, 0.42, 0.62], [0.72, 0.58, 0.25]];
  const PRODUCE: Array<[number, number, number]> = [[0.72, 0.12, 0.08], [0.25, 0.5, 0.15], [0.9, 0.55, 0.1], [0.45, 0.16, 0.32], [0.85, 0.78, 0.2], [0.55, 0.7, 0.25]];
  for (const v of vendors) {
    const r = rng(v.seed);
    const W = new THREE.Matrix4().compose(new THREE.Vector3(v.x, v.y, v.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), v.rot), new THREE.Vector3(1, 1, 1));
    const wood: [number, number, number] = [0.45, 0.32, 0.2];
    const steel: [number, number, number] = [0.6, 0.61, 0.62];
    const dark: [number, number, number] = [0.12, 0.12, 0.12];
    if (v.kind === 'tea') {
      const paint = PAINT[Math.floor(r() * PAINT.length)]!;
      put(box(1.5, 0.95, 0.75), paint, T(0, 0.475, 0), W); // counter
      put(box(1.62, 0.04, 0.86), steel, T(0, 0.97, 0), W); // steel top
      for (const [px, pz] of [[-0.76, -0.38], [0.76, -0.38], [-0.76, 0.38], [0.76, 0.38]] as const) put(box(0.04, 1.22, 0.04), dark, T(px, 1.58, pz), W);
      const tin: [number, number, number] = r() < 0.5 ? [0.56, 0.47, 0.4] : [0.22, 0.36, 0.6];
      put(box(1.95, 0.03, 1.25), tin, T(0, 2.2, 0, -0.08, 0, 0), W); // roof sheet, sloping to the front
      put(box(0.3, 0.14, 0.3), dark, T(-0.35, 1.06, -0.1), W); // stove
      put(cyl(0.09, 0.12, 0.22), steel, T(-0.35, 1.24, -0.1), W); // kettle
      put(cyl(0.03, 0.03, 0.08, 6), [0.9, 0.85, 0.75], T(0.2, 1.03, 0.15), W); // glasses
      put(cyl(0.03, 0.03, 0.08, 6), [0.9, 0.85, 0.75], T(0.3, 1.03, 0.12), W);
      put(box(0.5, 0.3, 0.3), [0.85, 0.75, 0.3], T(0.45, 1.14, -0.2), W); // biscuit jars
      // A bench beside the stall.
      put(box(1.3, 0.06, 0.32), wood, T(1.55, 0.44, 0.15), W);
      put(box(0.06, 0.42, 0.28), wood, T(1.0, 0.21, 0.15), W);
      put(box(0.06, 0.42, 0.28), wood, T(2.1, 0.21, 0.15), W);
    } else {
      put(box(1.8, 0.08, 0.95), wood, T(0, 0.82, 0), W); // bed
      put(box(1.8, 0.14, 0.04), wood, T(0, 0.92, 0.46), W); // rims
      put(box(1.8, 0.14, 0.04), wood, T(0, 0.92, -0.46), W);
      for (const [px, pz] of [[-0.62, 0.42], [0.62, 0.42], [-0.62, -0.42], [0.62, -0.42]] as const) {
        put(cyl(0.3, 0.3, 0.05, 14), dark, T(px, 0.3, pz * 1.12, Math.PI / 2, 0, 0), W); // wheel
        put(cyl(0.05, 0.05, 0.07, 8), steel, T(px, 0.3, pz * 1.12, Math.PI / 2, 0, 0), W); // hub
        put(box(0.04, 0.52, 0.04), steel, T(px, 0.56, pz), W); // strut
      }
      put(box(0.5, 0.04, 0.04), steel, T(-1.15, 0.85, 0.3), W); // handles
      put(box(0.5, 0.04, 0.04), steel, T(-1.15, 0.85, -0.3), W);
      for (let k = 0; k < 4; k++) {
        const col = PRODUCE[Math.floor(r() * PRODUCE.length)]!;
        // A heap: a low, wide cone.
        put(cyl(0.05, 0.28, 0.2, 9), col, T(-0.62 + k * 0.42, 0.96, (r() - 0.5) * 0.25), W);
      }
      if (r() < 0.7) {
        put(cyl(0.015, 0.015, 1.4, 6), dark, T(0.75, 1.55, 0), W); // umbrella pole
        put(cyl(0.0, 1.05, 0.32, 10), r() < 0.5 ? [0.78, 0.2, 0.15] : [0.2, 0.4, 0.75], T(0.75, 2.3, 0), W);
      }
    }
  }
  const merged = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!merged) return null;
  const mesh = new THREE.Mesh(merged, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0.05 }));
  mesh.name = 'vendors';
  mesh.castShadow = shadows;
  mesh.receiveShadow = true;
  return mesh;
}

