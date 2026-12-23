/// <reference lib="webworker" />
/**
 * Builds close-range detail for the real (Overture Maps) buildings around a point, off the main thread:
 * window and shop-front panels for every wall, a parapet and a concrete roof slab on every roof, and
 * the usual rooftop clutter of an Indian city (water tanks, stair rooms).
 *
 * It reads the same PMTiles archive the map draws its buildings from, at zoom 14, and works out each
 * building's height with the same rules as the map layer (lib/buildings.ts), so the detail sits exactly
 * on the map's own walls and roofs. Geometry is returned in local metres around the requested point:
 * x east, y up, z south (mercator y), scaled by that point's meter-in-mercator factor.
 *
 * What is real: footprints, mapped heights and floor counts. What is made up: where windows, shops,
 * tanks and stair rooms are (Overture has no facade or roof data), chosen per building from its id.
 */
import { PMTiles } from 'pmtiles';
import { VectorTile } from '@mapbox/vector-tile';
import Pbf from 'pbf';
import { ShapeUtils, Vector2 } from 'three';

export type DetailRequest = {
  id: number;
  url: string;
  lng: number;
  lat: number;
  radius: number;
  evening: boolean;
  /** Mapped roads and paths near the area (the map's own road layer): lng, lat pairs, NaN between lines. */
  roads: Float32Array;
  /** Mapped shops, restaurants and other businesses: lng, lat pairs. */
  shops: Float32Array;
  /** Building ids to leave out (those on the customer's house plot, where the 3D house stands). */
  exclude: string[];
};
export type DetailResult = {
  id: number;
  lng: number;
  lat: number;
  buildings: number;
  /**
   * Façades: position (xyz), a (u along wall, v up the wall, wall length, wall height),
   * b (storey, seed, light, kind: 0 side wall, 1 front with entrance, 2 front with shops),
   * c (wall colour rgb, finish: 0 plaster, 1 paint, 2 exposed brick, 3 concrete).
   */
  walls: { position: Float32Array; a: Float32Array; b: Float32Array; c: Float32Array; index: Uint32Array };
  /** Building outlines for camera collision: per building [n, top, x0, z0, … x(n−1), z(n−1)]. */
  footprints: Float32Array;
  /** Parapets and roof slabs, lit: position, normal, color. */
  solid: { position: Float32Array; normal: Float32Array; color: Float32Array; index: Uint32Array };
  /** Water tanks: x, y, z, variant per tank. */
  tanks: Float32Array;
  /** Stair rooms: x, y, z, rotation, width, depth, height, r, g, b per room. */
  cabins: Float32Array;
};

const Z = 14;
const N = 2 ** Z;
const EARTH_CIRCUMFERENCE = 2 * Math.PI * 6371008.8; // MapLibre's
const HEX = '0123456789abcdef';
// The map layer's plaster tones (lib/buildings.ts TONES), for the parapets to match the walls below.
const TONES = ['#efe6d6', '#e8dcc6', '#f3efe8', '#e9d3c2', '#dcd6cc', '#f0e2c4', '#d9c8b4', '#e6e1d8'].map(hexRgb);
// Painted Indian house colours (pastels), and how a finish is picked: mostly plaster in the map's own tone.
const PAINTS = ['#a9c7d8', '#b9d8c0', '#e3b7b5', '#ecd99a', '#c8bddb', '#efc6a0', '#d6e3e8'].map(hexRgb);
const BRICK = hexRgb('#9c5a44');
const CONCRETE = hexRgb('#a9a69f');
const ROOFS = [[0.73, 0.71, 0.67], [0.66, 0.65, 0.61], [0.78, 0.77, 0.74], [0.62, 0.6, 0.57], [0.71, 0.55, 0.45], [0.86, 0.85, 0.82]];
// Sun direction of the map's three.js lights (DeliveryMap addLights), for the window panels' shading.
const SUN = norm([-4, 9, -3]);

function hexRgb(h: string): [number, number, number] {
  const n = parseInt(h.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
function norm(v: number[]): number[] {
  const l = Math.hypot(...v);
  return v.map((x) => x / l);
}
/** The map layer's `idDigit`: the i-th character of the id read as a hex digit (0 if not one). */
const idDigit = (id: string, i: number) => Math.max(0, HEX.indexOf(id.toLowerCase().slice(i, i + 1)));
const num = (v: unknown, fallback: number) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
};
/** A stable 0–1 number from a string. */
function hash(s: string, salt = 0): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h >>> 0) % 100000) / 100000;
}

const NAMED: Record<string, string> = { red: '#b5543c', brown: '#7d5a44', grey: '#8f8f8a', gray: '#8f8f8a', white: '#ecebe6', black: '#3a3a3a', blue: '#4f6f8f', green: '#5f7f5a', yellow: '#d8c27a', orange: '#c9814f', silver: '#b9bbbd' };
function roofColour(v: unknown): number[] | null {
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  const hex = NAMED[s] ?? (/^#[0-9a-f]{6}$/.test(s) ? s : null);
  return hex ? hexRgb(hex) : null;
}

const archives = new Map<string, PMTiles>();
const tiles = new Map<string, Promise<VectorTile | null>>();
function tile(url: string, x: number, y: number): Promise<VectorTile | null> {
  const key = `${url}|${x}|${y}`;
  let t = tiles.get(key);
  if (!t) {
    let pm = archives.get(url);
    if (!pm) archives.set(url, (pm = new PMTiles(url)));
    t = pm
      .getZxy(Z, x, y)
      .then((r) => (r?.data ? new VectorTile(new Pbf(new Uint8Array(r.data))) : null))
      .catch(() => {
        tiles.delete(key); // retry on a later request
        return null;
      });
    tiles.set(key, t);
    // Keep the last few tiles only.
    if (tiles.size > 8) tiles.delete(tiles.keys().next().value!);
  }
  return t;
}

class Builder {
  pos: number[] = [];
  a: number[] = [];
  b: number[] = [];
  c: number[] = [];
  foot: number[] = [];
  idx: number[] = [];
  sPos: number[] = [];
  sNor: number[] = [];
  sCol: number[] = [];
  sIdx: number[] = [];
  tanks: number[] = [];
  cabins: number[] = [];

  wall(x0: number, z0: number, x1: number, z1: number, nx: number, nz: number, base: number, top: number, len: number, storey: number, seed: number, kind: number, col: number[], finish: number) {
    const o = 0.05; // just in front of the map's wall: the façade covers it completely
    const light = 0.62 + 0.38 * Math.max(0, nx * SUN[0]! + nz * SUN[2]!) / Math.hypot(SUN[0]!, SUN[2]!);
    const i = this.pos.length / 3;
    const h = top - base;
    for (const [x, z, u] of [[x0, z0, 0], [x1, z1, len]] as const) {
      for (const v of [0, h]) {
        this.pos.push(x + nx * o, base + v, z + nz * o);
        this.a.push(u, v, len, h);
        this.b.push(storey, seed, light, kind);
        this.c.push(col[0]!, col[1]!, col[2]!, finish);
      }
    }
    this.idx.push(i, i + 2, i + 1, i + 1, i + 2, i + 3);
  }

  quad(p: number[][], n: number[], c: number[]) {
    const i = this.sPos.length / 3;
    for (const v of p) {
      this.sPos.push(v[0]!, v[1]!, v[2]!);
      this.sNor.push(n[0]!, n[1]!, n[2]!);
      this.sCol.push(c[0]!, c[1]!, c[2]!);
    }
    this.idx2(i, i + 1, i + 2);
    this.idx2(i, i + 2, i + 3);
  }

  idx2(a: number, b: number, c: number) {
    this.sIdx.push(a, b, c, a, c, b); // both sides: winding varies with the source ring's direction
  }

  result(id: number, lng: number, lat: number, buildings: number): DetailResult {
    return {
      id,
      lng,
      lat,
      buildings,
      walls: { position: new Float32Array(this.pos), a: new Float32Array(this.a), b: new Float32Array(this.b), c: new Float32Array(this.c), index: new Uint32Array(this.idx) },
      footprints: new Float32Array(this.foot),
      solid: { position: new Float32Array(this.sPos), normal: new Float32Array(this.sNor), color: new Float32Array(this.sCol), index: new Uint32Array(this.sIdx) },
      tanks: new Float32Array(this.tanks),
      cabins: new Float32Array(this.cabins),
    };
  }
}

const area = (r: number[][]) => {
  let s = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i]!;
    const q = r[(i + 1) % r.length]!;
    s += p[0]! * q[1]! - q[0]! * p[1]!;
  }
  return s / 2;
};
function inside(r: number[][], x: number, z: number): boolean {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, zi] = r[i] as [number, number];
    const [xj, zj] = r[j] as [number, number];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}
/** Distance from a point to the ring's edges. */
function edgeDistance(r: number[][], x: number, z: number): number {
  let d = Infinity;
  for (let i = 0; i < r.length; i++) {
    const [ax, az] = r[i] as [number, number];
    const [bx, bz] = r[(i + 1) % r.length] as [number, number];
    const dx = bx - ax;
    const dz = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    d = Math.min(d, Math.hypot(x - ax - t * dx, z - az - t * dz));
  }
  return d;
}

async function build(req: DetailRequest): Promise<DetailResult> {
  const m0x = (req.lng + 180) / 360;
  const m0y = (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (req.lat * Math.PI) / 360))) / 360;
  const k = 1 / EARTH_CIRCUMFERENCE / Math.cos((req.lat * Math.PI) / 180); // MapLibre's meterInMercatorCoordinateUnits
  const reach = req.radius * k;
  const tx0 = Math.floor((m0x - reach) * N);
  const tx1 = Math.floor((m0x + reach) * N);
  const ty0 = Math.floor((m0y - reach) * N);
  const ty1 = Math.floor((m0y + reach) * N);
  const out = new Builder();
  const seen = new Set<string>();
  const excluded = new Set(req.exclude);
  let count = 0;
  const lngLatLocal = (lng: number, lat: number): [number, number] => {
    const mx = (lng + 180) / 360;
    const my = (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))) / 360;
    return [(mx - m0x) / k, (my - m0y) / k];
  };
  // Road segments in a 20 m grid, to find which wall of a building faces a street.
  const CELL = 20;
  const roadGrid = new Map<string, number[]>();
  const segs: number[] = [];
  {
    let prev: [number, number] | null = null;
    for (let i = 0; i + 1 < req.roads.length; i += 2) {
      const lng = req.roads[i]!;
      if (Number.isNaN(lng)) {
        prev = null;
        continue;
      }
      const p = lngLatLocal(lng, req.roads[i + 1]!);
      if (prev && Math.hypot(p[0], p[1]) < req.radius + 60) {
        const si = segs.length / 4;
        segs.push(prev[0], prev[1], p[0], p[1]);
        // Register the segment in every cell its bounding box touches.
        for (let cx = Math.floor(Math.min(prev[0], p[0]) / CELL); cx <= Math.floor(Math.max(prev[0], p[0]) / CELL); cx++) {
          for (let cz = Math.floor(Math.min(prev[1], p[1]) / CELL); cz <= Math.floor(Math.max(prev[1], p[1]) / CELL); cz++) {
            const key = `${cx},${cz}`;
            const list = roadGrid.get(key);
            if (list) list.push(si);
            else roadGrid.set(key, [si]);
          }
        }
      }
      prev = p;
    }
  }
  /** Nearest road in front of a wall (within 25 m), or Infinity. */
  const roadAhead = (mx: number, mz: number, nx: number, nz: number): number => {
    let best = Infinity;
    const done = new Set<number>();
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const list = roadGrid.get(`${Math.floor(mx / CELL) + dx},${Math.floor(mz / CELL) + dz}`);
        if (!list) continue;
        for (const si of list) {
          if (done.has(si)) continue;
          done.add(si);
          const [ax, az, bx, bz] = segs.slice(si * 4, si * 4 + 4) as [number, number, number, number];
          const ex = bx - ax;
          const ez = bz - az;
          const t = Math.max(0, Math.min(1, ((mx - ax) * ex + (mz - az) * ez) / (ex * ex + ez * ez || 1)));
          const px = ax + t * ex - mx;
          const pz = az + t * ez - mz;
          const d = Math.hypot(px, pz);
          // The road must lie on this wall's outer side.
          if (d < best && d < 25 && px * nx + pz * nz > 0.4 * d) best = d;
        }
      }
    }
    return best;
  };
  const shopPts: Array<[number, number]> = [];
  for (let i = 0; i + 1 < req.shops.length; i += 2) shopPts.push(lngLatLocal(req.shops[i]!, req.shops[i + 1]!));

  for (let tx = tx0; tx <= tx1; tx++) {
    for (let ty = ty0; ty <= ty1; ty++) {
      const vt = await tile(req.url, tx, ty);
      const layer = vt?.layers['building'];
      if (!layer) continue;
      const ext = layer.extent;
      const toLocal = (p: { x: number; y: number }) => [((tx + p.x / ext) / N - m0x) / k, ((ty + p.y / ext) / N - m0y) / k];
      // An edge along the tile's border is where the tile cut a building, not a wall.
      const cut = (p: { x: number; y: number }, q: { x: number; y: number }) =>
        (p.x <= 0 && q.x <= 0) || (p.x >= ext && q.x >= ext) || (p.y <= 0 && q.y <= 0) || (p.y >= ext && q.y >= ext);
      for (let f = 0; f < layer.length; f++) {
        const feat = layer.feature(f);
        if (feat.type !== 3) continue;
        const props = feat.properties;
        if (props['is_underground'] === true) continue;
        const id = String(props['id'] ?? `${tx}/${ty}/${f}`);
        if (seen.has(id) || excluded.has(id)) continue;
        const rings = feat.loadGeometry();
        const first = rings[0]?.[0];
        if (!first) continue;
        const [fx, fz] = toLocal(first) as [number, number];
        if (Math.hypot(fx, fz) > req.radius) continue;
        seen.add(id);

        // Same height rules as the map layer.
        const floorsTag = props['num_floors'];
        const top = props['height'] !== undefined ? num(props['height'], 6) : floorsTag !== undefined ? 3.2 * num(floorsTag, 2) : 3.4 + 0.62 * idDigit(id, 1);
        const base = props['min_height'] !== undefined ? num(props['min_height'], 0) : 0;
        const h = top - base;
        if (h < 2.6) continue;
        count++;
        const floors = floorsTag !== undefined ? Math.max(1, Math.round(num(floorsTag, 1))) : Math.max(1, Math.round(h / 3.2));
        const storey = Math.min(4.2, Math.max(2.7, h / floors));
        const seed = hash(id);
        const tone = TONES[idDigit(id, 2) % TONES.length]!;

        // Outer rings (the sign of the first ring), each with its own outward side; holes are courtyards.
        const outerSign = Math.sign(area(rings[0]!.map(toLocal)));
        const outers: number[][][] = [];
        const outerRings: Array<Array<{ x: number; y: number }>> = [];
        const holes: number[][][] = [];
        for (const ring of rings) {
          const pts = ring.map(toLocal);
          if (Math.sign(area(pts)) !== outerSign) holes.push(pts);
          else {
            outers.push(pts);
            outerRings.push(ring);
          }
        }
        const main = outers[0]!;
        // A business mapped in or right next to the building: its street side gets shop fronts.
        const commercial = shopPts.some(([x, z]) => inside(main, x, z) || edgeDistance(main, x, z) < 4);
        // Finish: mostly plaster in the map's own tone (so the far view and the close view agree).
        const pick = hash(id, 11);
        const finish = pick < 0.58 ? 0 : pick < 0.78 ? 1 : pick < 0.88 && floors <= 3 ? 2 : 3;
        const col = finish === 0 ? tone : finish === 1 ? PAINTS[Math.floor(hash(id, 12) * PAINTS.length)]! : finish === 2 ? BRICK : CONCRETE;

        // The front: the wall that faces the nearest mapped road (none if no road is close).
        type Wall = { x0: number; z0: number; x1: number; z1: number; nx: number; nz: number; len: number };
        const walls: Wall[] = [];
        let front = -1;
        let frontDist = Infinity;
        for (let r = 0; r < outers.length; r++) {
          const pts = outers[r]!;
          const ring = outerRings[r]!;
          const sgn = Math.sign(area(pts));
          for (let i = 0; i + 1 < pts.length; i++) {
            if (cut(ring[i]!, ring[i + 1]!)) continue;
            const [x0, z0] = pts[i] as [number, number];
            const [x1, z1] = pts[i + 1] as [number, number];
            const len = Math.hypot(x1 - x0, z1 - z0);
            if (len < 0.2) continue;
            // Outward normal: (dz, −dx) for a ring with positive area in x/z.
            const w = { x0, z0, x1, z1, nx: (sgn * (z1 - z0)) / len, nz: (sgn * -(x1 - x0)) / len, len };
            if (len >= 2.4 && r === 0) {
              const d = roadAhead((x0 + x1) / 2, (z0 + z1) / 2, w.nx, w.nz);
              if (d < frontDist - 0.5 || (Math.abs(d - frontDist) <= 0.5 && len > walls[front]!.len)) {
                frontDist = d;
                front = walls.length;
              }
            }
            walls.push(w);
          }
        }
        // Courtyard walls face inward (the hole's own outward side is the courtyard).
        for (const pts of holes) {
          const sgn = -Math.sign(area(pts));
          for (let i = 0; i + 1 < pts.length; i++) {
            const [x0, z0] = pts[i] as [number, number];
            const [x1, z1] = pts[i + 1] as [number, number];
            const len = Math.hypot(x1 - x0, z1 - z0);
            if (len >= 0.2) walls.push({ x0, z0, x1, z1, nx: (sgn * (z1 - z0)) / len, nz: (sgn * -(x1 - x0)) / len, len });
          }
        }

        const balconies = front >= 0 && floors >= 2 && hash(id, 8) < 0.6;
        const parapetCol = finish === 2 ? CONCRETE : col;
        walls.forEach((w, wi) => {
          const kind = wi === front ? (commercial ? 2 : 1) : 0;
          out.wall(w.x0, w.z0, w.x1, w.z1, w.nx, w.nz, base, top, w.len, storey, seed, kind, col, finish);
          // Parapet: 0.9 m of wall above the roof, 0.15 m thick, with a cap.
          const p = 0.9;
          const t = 0.15;
          const ix0 = w.x0 - w.nx * t;
          const iz0 = w.z0 - w.nz * t;
          const ix1 = w.x1 - w.nx * t;
          const iz1 = w.z1 - w.nz * t;
          out.quad([[w.x0, top, w.z0], [w.x1, top, w.z1], [w.x1, top + p, w.z1], [w.x0, top + p, w.z0]], [w.nx, 0, w.nz], parapetCol.map((c) => c * 0.97));
          out.quad([[ix0, top, iz0], [ix1, top, iz1], [ix1, top + p, iz1], [ix0, top + p, iz0]], [-w.nx, 0, -w.nz], parapetCol.map((c) => c * 0.88));
          out.quad([[w.x0, top + p, w.z0], [w.x1, top + p, w.z1], [ix1, top + p, iz1], [ix0, top + p, iz0]], [0, 1, 0], [0.9, 0.89, 0.86]);
          // Balconies on the upper floors of the front: a slab with a solid parapet rail.
          if (balconies && wi === front && w.len >= 3.4) {
            const bw = Math.min(3.4, w.len - 1.2);
            const along = [(w.x1 - w.x0) / w.len, (w.z1 - w.z0) / w.len];
            const cx = (w.x0 + w.x1) / 2;
            const cz = (w.z0 + w.z1) / 2;
            const ax = cx - along[0]! * bw * 0.5;
            const az = cz - along[1]! * bw * 0.5;
            const bx = cx + along[0]! * bw * 0.5;
            const bz = cz + along[1]! * bw * 0.5;
            const d = 0.95;
            const [ox, oz] = [w.nx * d, w.nz * d];
            for (let fl = 1; fl < floors; fl++) {
              const y = base + fl * storey - 0.02;
              if (y + 1.2 > top) break;
              const slab = [0.86, 0.85, 0.82];
              out.quad([[ax, y + 0.14, az], [bx, y + 0.14, bz], [bx + ox, y + 0.14, bz + oz], [ax + ox, y + 0.14, az + oz]], [0, 1, 0], slab);
              out.quad([[ax, y, az], [bx, y, bz], [bx + ox, y, bz + oz], [ax + ox, y, az + oz]], [0, -1, 0], slab.map((c) => c * 0.7));
              const rail = parapetCol.map((c) => c * 0.95);
              out.quad([[ax + ox, y, az + oz], [bx + ox, y, bz + oz], [bx + ox, y + 1.05, bz + oz], [ax + ox, y + 1.05, az + oz]], [w.nx, 0, w.nz], rail);
              out.quad([[ax, y, az], [ax + ox, y, az + oz], [ax + ox, y + 1.05, az + oz], [ax, y + 1.05, az]], [-along[0]!, 0, -along[1]!], rail.map((c) => c * 0.9));
              out.quad([[bx, y, bz], [bx + ox, y, bz + oz], [bx + ox, y + 1.05, bz + oz], [bx, y + 1.05, bz]], [along[0]!, 0, along[1]!], rail.map((c) => c * 0.9));
              out.quad([[ax + ox, y + 1.05, az + oz], [bx + ox, y + 1.05, bz + oz], [bx + ox * 0.88, y + 1.05, bz + oz * 0.88], [ax + ox * 0.88, y + 1.05, az + oz * 0.88]], [0, 1, 0], slab);
            }
          }
        });
        // Outline for camera collision.
        out.foot.push(main.length - 1, top + 0.9);
        for (const [x, z] of main.slice(0, -1)) out.foot.push(x!, z!);

        // Roof slab: weathered concrete (some terracotta-tiled, some painted white against the heat).
        const mapped = roofColour(props['roof_color']);
        // A mapped roof colour is used, softened toward concrete (tags are often pure 'red' or 'blue').
        const roof = mapped ? mapped.map((c, i) => (c * 0.4 + [0.66, 0.64, 0.6][i]! * 0.6) * 0.92) : ROOFS[Math.floor(hash(id, 7) * ROOFS.length)]!;
        for (const pts of outers) {
          const contour = pts.slice(0, -1).map(([x, z]) => new Vector2(x, z));
          const hs = holes.filter((hl) => inside(pts, hl[0]![0]!, hl[0]![1]!)).map((hl) => hl.slice(0, -1).map(([x, z]) => new Vector2(x, z)));
          const all = [...contour, ...hs.flat()];
          let faces: number[][] = [];
          try {
            faces = ShapeUtils.triangulateShape(contour, hs);
          } catch {
            continue;
          }
          const i0 = out.sPos.length / 3;
          for (const v of all) {
            out.sPos.push(v.x, top + 0.04, v.y);
            out.sNor.push(0, 1, 0);
            out.sCol.push(roof[0]!, roof[1]!, roof[2]!);
          }
          for (const [a, b, c] of faces) out.idx2(i0 + a!, i0 + b!, i0 + c!);
        }

        // Rooftop clutter, on the main outline only, kept clear of the parapet.
        const outline = outers[0];
        if (!outline || outline.length < 4) continue;
        const roofArea = Math.abs(area(outline));
        let cx = 0;
        let cz = 0;
        for (const [x, z] of outline.slice(0, -1)) {
          cx += x!;
          cz += z!;
        }
        cx /= outline.length - 1;
        cz /= outline.length - 1;
        // A water tank near a corner (most houses have one), on a short stand.
        if (roofArea > 22 && hash(id, 3) < 0.8) {
          const c = Math.floor(hash(id, 4) * (outline.length - 1));
          const [vx, vz] = outline[c] as [number, number];
          for (const s of [0.25, 0.4, 0.55]) {
            const x = vx + (cx - vx) * s;
            const z = vz + (cz - vz) * s;
            if (inside(outline, x, z) && edgeDistance(outline, x, z) > 0.9) {
              out.tanks.push(x, top, z, hash(id, 5) < 0.82 ? 0 : 1);
              break;
            }
          }
        }
        // A stair room (mumty) where the roof is big enough.
        if (roofArea > 60 && floors >= 2 && hash(id, 6) < 0.55) {
          const w = 2.4;
          const d = 2.8;
          const hgt = 2.5;
          if (inside(outline, cx, cz) && edgeDistance(outline, cx, cz) > 2.2) {
            // Square to the longest wall.
            let rot = 0;
            let best = 0;
            for (let i = 0; i + 1 < outline.length; i++) {
              const dx = outline[i + 1]![0]! - outline[i]![0]!;
              const dz = outline[i + 1]![1]! - outline[i]![1]!;
              const l = Math.hypot(dx, dz);
              if (l > best) {
                best = l;
                rot = Math.atan2(-dz, dx);
              }
            }
            out.cabins.push(cx, top, cz, rot, w, d, hgt, tone[0]!, tone[1]!, tone[2]!);
          }
        }
      }
    }
  }
  return out.result(req.id, req.lng, req.lat, count);
}

let latest = 0;
self.onmessage = async (e: MessageEvent<DetailRequest>) => {
  latest = e.data.id;
  try {
    const res = await build(e.data);
    if (res.id !== latest) return; // a newer request came in meanwhile
    const r = res;
    (self as unknown as DedicatedWorkerGlobalScope).postMessage(r, [
      r.walls.position.buffer,
      r.walls.a.buffer,
      r.walls.b.buffer,
      r.walls.c.buffer,
      r.walls.index.buffer,
      r.footprints.buffer,
      r.solid.position.buffer,
      r.solid.normal.buffer,
      r.solid.color.buffer,
      r.solid.index.buffer,
      r.tanks.buffer,
      r.cabins.buffer,
    ]);
  } catch (err) {
    (self as unknown as DedicatedWorkerGlobalScope).postMessage({ id: e.data.id, error: String(err) });
  }
};
