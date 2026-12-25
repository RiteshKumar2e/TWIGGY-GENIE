/**
 * Buildings of the street scene from real footprints and heights (Overture Maps).
 *
 * What is mapped: the outline, and the height where Overture has one (a measured height or a floor
 * count); `stats` counts how many. Where neither exists the height is an estimate (1–4 floors spread by
 * the building's id, the same rule the overview map uses), so both views always show the same building.
 * What is simulated (no open data has it): windows, colours, balconies, shop fronts, generic signboards
 * (shop types only, never a business name), entrances and roof clutter, chosen per building from its id
 * so they never change. Entrances are estimated: placed on the wall facing the street (`Door.estimated`).
 */
import * as THREE from 'three';
import type { BuildingFoot } from './data.worker';
import { GeoBuilder, rng } from './builder';
import { pbr } from './materials';
import { footprintReachesLine, type Network, type V2 } from './network';
import { SolidGrid } from './scatter';

const BAY = 3; // metres per window bay
/** Walls start below the ground plane (y = -0.04), so no building ever shows a gap at its foot. */
const FOOT = -0.3;
/** Exterior paints (linear RGB): mostly whites and creams, with the pastel yellows, pinks, blues and
 * greens of Indian street houses. */
const PAINTS: Array<[number, number, number]> = [
  [0.95, 0.92, 0.85], [0.93, 0.88, 0.78], [0.97, 0.96, 0.93], [0.92, 0.84, 0.78], [0.86, 0.84, 0.8],
  [0.94, 0.87, 0.72], [0.8, 0.86, 0.88], [0.84, 0.88, 0.8], [0.9, 0.8, 0.77], [0.93, 0.87, 0.7], [0.86, 0.83, 0.88],
  [0.95, 0.84, 0.55], [0.93, 0.74, 0.72], [0.68, 0.8, 0.88], [0.74, 0.87, 0.74], [0.96, 0.78, 0.6], [0.8, 0.76, 0.88],
];
// Atlas cells (4 × 2): 0 sliding window + chajja, 1 balcony, 2 small windows, 3 vent only,
// 4 rolling shutter, 5 glass shop front, 6 door + window, 7 aluminium apartment window.
const CELL = { slide: 0, balcony: 1, small: 2, vent: 3, shutter: 4, glass: 5, door: 6, alu: 7 } as const;
/**
 * Generic shop types only (kind: 0 shop, 1 food, 2 market). The street is real, so its signboards must
 * never name a business that may not exist there; the restaurant's own board (engine) is real order data.
 */
const SIGNS: Array<{ text: string; kind: 0 | 1 | 2 }> = [
  { text: 'GENERAL STORE', kind: 0 }, { text: 'किराना स्टोर', kind: 2 }, { text: 'MOBILE REPAIR', kind: 0 }, { text: 'MEDICAL STORE', kind: 0 },
  { text: 'टेलर्स', kind: 0 }, { text: 'BAKERY', kind: 1 }, { text: 'HARDWARE', kind: 0 }, { text: 'STATIONERY & XEROX', kind: 0 },
  { text: 'FRUITS & VEGETABLES', kind: 2 }, { text: 'TEA & SNACKS', kind: 1 }, { text: 'TIFFIN CENTRE', kind: 1 }, { text: 'ELECTRICALS', kind: 0 },
];
const SIGN_COLOURS = ['#b3261e', '#1d4f91', '#0f6b3a', '#e0a000', '#5b2c83', '#c2410c', '#0e7490', '#7c2d12', '#1f2937', '#9d174d', '#365314', '#1e3a8a'];
const AWNINGS = [['#a83a32', '#eeeae4'], ['#2f5597', '#eeeae4'], ['#2e7048', '#f3f0e2'], ['#c0622d', '#f6efe6'], ['#4b5563', '#e5e7eb'], ['#6b4a8a', '#f3eef6']];

export interface Door {
  x: number;
  z: number;
  nx: number;
  nz: number;
  buildingTop: number;
  /** True: no open data maps where the entrance is; it is placed on the wall facing the street. */
  estimated?: boolean;
  /** Walking path from the kerb (first point) to just outside the door (last point), clear of buildings. */
  path?: V2[];
}
export type Solid = { ring: V2[]; top: number; minX: number; maxX: number; minZ: number; maxZ: number; estimated?: boolean };
export interface BuildingsResult {
  group: THREE.Group;
  /** Footprints for camera collision and scatter: per building [ring, top]. */
  solids: Solid[];
  /** Shop fronts: centre of the shop on the pavement side, wall normal, kind. */
  shopFronts: Array<{ x: number; z: number; nx: number; nz: number; width: number; kind: number }>;
  door: Door | null;
  /** The restaurant's entrance (the building nearest the start of the route), for the pickup. */
  pickupDoor: Door | null;
  /**
   * The customer's front door leaf, hinged on one jamb: call with 0 (closed) … 1 (open, swung out
   * onto the step). The doorway behind it is dark (the hallway), so the customer only appears once it opens.
   */
  setDoorOpen: (open: number) => void;
  /** Data honesty: where heights come from, and footprints left out because a road runs through them. */
  stats: { kept: number; heightMapped: number; heightFromFloors: number; heightEstimated: number; droppedInRoad: number };
  dispose: () => void;
}

function atlasTexture(): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = S * 4;
  c.height = S * 2;
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, c.width, c.height);
  const glass = (x: number, y: number, w: number, h: number) => {
    const grad = g.createLinearGradient(x, y, x + w * 0.6, y + h);
    grad.addColorStop(0, '#5d7486');
    grad.addColorStop(0.45, '#2c3a46');
    grad.addColorStop(1, '#1b232b');
    g.fillStyle = grad;
    g.fillRect(x, y, w, h);
    g.fillStyle = 'rgba(255,255,255,0.10)';
    g.beginPath();
    g.moveTo(x, y + h * 0.65);
    g.lineTo(x + w * 0.45, y);
    g.lineTo(x + w * 0.62, y);
    g.lineTo(x, y + h * 0.95);
    g.fill();
  };
  const frame = (x: number, y: number, w: number, h: number, col = '#e9e4da', t = 6) => {
    g.strokeStyle = col;
    g.lineWidth = t;
    g.strokeRect(x + t / 2, y + t / 2, w - t, h - t);
  };
  const grill = (x: number, y: number, w: number, h: number) => {
    g.strokeStyle = 'rgba(40,40,40,0.85)';
    g.lineWidth = 2;
    for (let i = 1; i < 6; i++) {
      g.beginPath();
      g.moveTo(x + (w * i) / 6, y);
      g.lineTo(x + (w * i) / 6, y + h);
      g.stroke();
    }
    g.beginPath();
    g.moveTo(x, y + h / 2);
    g.lineTo(x + w, y + h / 2);
    g.stroke();
  };
  const chajja = (x: number, y: number, w: number) => {
    g.fillStyle = 'rgba(60,55,50,0.35)';
    g.fillRect(x - 10, y + 10, w + 20, 10); // shadow
    g.fillStyle = '#d9d3c8';
    g.fillRect(x - 10, y, w + 20, 10);
  };
  const cell = (i: number) => [(i % 4) * S, Math.floor(i / 4) * S] as const;

  // 0 sliding window with grill and a sunshade.
  {
    const [x, y] = cell(0);
    glass(x + 58, y + 70, 140, 110);
    grill(x + 58, y + 70, 140, 110);
    frame(x + 52, y + 64, 152, 122);
    chajja(x + 52, y + 50, 152);
  }
  // 1 balcony: french door behind a railing.
  {
    const [x, y] = cell(1);
    glass(x + 70, y + 40, 116, 190);
    frame(x + 64, y + 34, 128, 202);
    g.fillStyle = '#cfc8bb';
    g.fillRect(x + 20, y + 170, 216, 12);
    g.fillRect(x + 20, y + 232, 216, 24);
    g.strokeStyle = '#3b3b3b';
    g.lineWidth = 4;
    for (let i = 0; i <= 12; i++) {
      g.beginPath();
      g.moveTo(x + 22 + i * 17.5, y + 182);
      g.lineTo(x + 22 + i * 17.5, y + 232);
      g.stroke();
    }
    chajja(x + 20, y + 22, 216);
  }
  // 2 two small windows.
  {
    const [x, y] = cell(2);
    for (const ox of [36, 150]) {
      glass(x + ox, y + 86, 70, 80);
      grill(x + ox, y + 86, 70, 80);
      frame(x + ox - 5, y + 81, 80, 90);
    }
  }
  // 3 a ventilator only (side walls).
  {
    const [x, y] = cell(3);
    g.fillStyle = '#4a4a4a';
    g.fillRect(x + 108, y + 60, 40, 26);
    frame(x + 104, y + 56, 48, 34, '#ddd6ca', 4);
    g.fillStyle = 'rgba(90,70,50,0.18)';
    g.fillRect(x + 112, y + 90, 3, 120); // rain streak
  }
  // 4 rolling shutter (half open) with a dark shop inside.
  {
    const [x, y] = cell(4);
    g.fillStyle = '#20201f';
    g.fillRect(x + 10, y + 40, 236, 216);
    g.fillStyle = '#6f675c';
    for (let i = 0; i < 8; i++) {
      g.fillStyle = i % 2 ? '#8a8478' : '#9b958a';
      g.fillRect(x + 10, y + 40 + i * 12, 236, 12);
    }
    // Shelves with goods.
    for (let r = 0; r < 3; r++) {
      g.fillStyle = '#5a4632';
      g.fillRect(x + 20, y + 150 + r * 34, 216, 5);
      for (let k = 0; k < 14; k++) {
        g.fillStyle = ['#d97706', '#2563eb', '#dc2626', '#16a34a', '#facc15', '#f5f5f4'][(k * 7 + r * 3) % 6]!;
        g.fillRect(x + 24 + k * 15, y + 130 + r * 34, 11, 20);
      }
    }
    frame(x + 6, y + 36, 244, 222, '#5e5a54', 8);
  }
  // 5 glass shop front.
  {
    const [x, y] = cell(5);
    glass(x + 14, y + 44, 228, 212);
    g.fillStyle = 'rgba(255,240,210,0.25)';
    g.fillRect(x + 14, y + 44, 228, 212);
    for (let r = 0; r < 3; r++) {
      g.fillStyle = 'rgba(80,60,40,0.7)';
      g.fillRect(x + 24, y + 120 + r * 40, 208, 4);
      for (let k = 0; k < 10; k++) {
        g.fillStyle = ['#fca5a5', '#fde68a', '#bbf7d0', '#bfdbfe', '#fbcfe8'][(k + r) % 5]!;
        g.fillRect(x + 30 + k * 20, y + 98 + r * 40, 13, 22);
      }
    }
    frame(x + 8, y + 38, 240, 218, '#9ca3af', 8);
    g.fillStyle = '#9ca3af';
    g.fillRect(x + 124, y + 44, 6, 212);
  }
  // 6 entrance door and a window (houses, ground floor).
  {
    const [x, y] = cell(6);
    g.fillStyle = '#6b3f22';
    g.fillRect(x + 30, y + 70, 82, 186);
    g.fillStyle = '#7d4b2a';
    g.fillRect(x + 38, y + 80, 30, 70);
    g.fillRect(x + 74, y + 80, 30, 70);
    g.fillRect(x + 38, y + 160, 30, 86);
    g.fillRect(x + 74, y + 160, 30, 86);
    frame(x + 24, y + 64, 94, 192, '#d8d0c2', 6);
    glass(x + 150, y + 100, 80, 90);
    grill(x + 150, y + 100, 80, 90);
    frame(x + 145, y + 95, 90, 100);
    chajja(x + 18, y + 52, 106);
  }
  // 7 aluminium-frame apartment window.
  {
    const [x, y] = cell(7);
    glass(x + 30, y + 60, 196, 130);
    frame(x + 26, y + 56, 204, 138, '#b8bcc0', 6);
    g.fillStyle = '#b8bcc0';
    g.fillRect(x + 126, y + 60, 5, 130);
    g.fillStyle = '#d6d0c4';
    g.fillRect(x + 16, y + 194, 224, 10);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function signTexture(): THREE.CanvasTexture {
  const W = 512;
  const H = 96;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H * SIGNS.length;
  const g = c.getContext('2d')!;
  SIGNS.forEach(({ text }, i) => {
    const y = i * H;
    g.fillStyle = SIGN_COLOURS[i % SIGN_COLOURS.length]!;
    g.fillRect(0, y, W, H);
    g.fillStyle = 'rgba(255,255,255,0.12)';
    g.fillRect(0, y, W, H * 0.45);
    g.fillStyle = i % 4 === 3 ? '#111' : '#fff';
    g.font = `bold ${text.length > 16 ? 40 : 48}px "Nirmala UI", "Noto Sans Devanagari", "Segoe UI", sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, W / 2, y + H / 2 + 2, W - 24);
    g.strokeStyle = 'rgba(0,0,0,0.35)';
    g.lineWidth = 6;
    g.strokeRect(3, y + 3, W - 6, H - 6);
  });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function awningTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64 * AWNINGS.length;
  const g = c.getContext('2d')!;
  AWNINGS.forEach(([a, b], i) => {
    for (let k = 0; k < 8; k++) {
      g.fillStyle = k % 2 ? b! : a!;
      g.fillRect(k * 32, i * 64, 32, 64);
    }
    g.fillStyle = 'rgba(0,0,0,0.12)';
    g.fillRect(0, i * 64 + 52, 256, 12);
  });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Wall material: tinted plaster with the window atlas composited on top (alpha), per-vertex cell. */
function facadeMaterial(anisotropy: number, atlas: THREE.Texture): THREE.MeshStandardMaterial {
  const m = pbr('white_plaster_rough_01', anisotropy, { vertexColors: true, normalScale: 0.8 });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.facadeAtlas = { value: atlas };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 extra;\nvarying vec4 vExtra;\nvarying vec2 vFacade;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvExtra = extra;\nvFacade = uv;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D facadeAtlas;\nvarying vec4 vExtra;\nvarying vec2 vFacade;')
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        // The plaster photo is a dirty brown (mean sRGB 124/113/87): keep only its light and dark detail
        // (stains, trowel marks; luminance over its mean 0.1714, softened), so each wall shows its paint.
        diffuseColor.rgb = diffuse * 0.8 * mix(1.0, dot(sampledDiffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722)) / 0.1714, 0.6);
        float glassMask = 0.0;
        if (vExtra.x >= 0.0) {
          vec2 cellXY = vec2(mod(vExtra.x, 4.0), floor(vExtra.x / 4.0));
          vec2 f = fract(vFacade);
          vec2 scale = vec2(0.25, 0.5);
          vec2 auv = (cellXY + f) * scale;
          auv.y = 1.0 - auv.y;
          vec4 w = textureGrad(facadeAtlas, auv, dFdx(vFacade) * scale, dFdy(vFacade) * scale);
          diffuseColor.rgb = mix(diffuseColor.rgb, w.rgb, w.a);
          glassMask = w.a * step(w.b, 0.55) * step(w.r, 0.45);
        }
        // Weathering: darker, damp-stained plinth.
        diffuseColor.rgb *= mix(0.82, 1.0, smoothstep(0.0, 0.35, vExtra.y));`,
      )
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.18, glassMask);');
  };
  m.customProgramCacheKey = () => 'street-facade-v2';
  return m;
}

/** Balcony railing: a painted mild-steel railing (top rail, bottom rail, balusters), alpha-cut. */
function railingTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 64;
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, 128, 64);
  g.fillStyle = '#3a3c3e';
  g.fillRect(0, 0, 128, 6);
  g.fillRect(0, 56, 128, 5);
  for (let x = 4; x < 128; x += 16) g.fillRect(x, 0, 4, 64);
  g.fillRect(0, 28, 128, 3);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  return t;
}

const area = (r: V2[]) => {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i]!;
    const q = r[(i + 1) % r.length]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};

interface Wall { p: V2; q: V2; dx: number; dz: number; nx: number; nz: number; len: number; front: boolean; shop: boolean }

/**
 * Choose an entrance on one of a building's walls for someone arriving at `target` (the kerb): the wall
 * nearest to it that faces it, with open ground in front (not against a neighbouring building).
 */
function pickDoor(walls: Wall[], target: V2, top: number, grid: SolidGrid): Door | null {
  let best: Door | null = null;
  let bestScore = Infinity;
  for (const w of walls) {
    if (w.len < 1.4) continue;
    const t = Math.max(0.7, Math.min(w.len - 0.7, (target[0] - w.p[0]) * w.dx + (target[1] - w.p[1]) * w.dz));
    const x = w.p[0] + w.dx * t;
    const z = w.p[1] + w.dz * t;
    const faces = (target[0] - x) * w.nx + (target[1] - z) * w.nz > 0;
    const blocked = grid.hit(x + w.nx * 1.1, z + w.nz * 1.1, 0.3) !== null;
    const score = Math.hypot(target[0] - x, target[1] - z) + (faces ? 0 : 40) + (blocked ? 100 : 0) + (w.front ? 0 : 8);
    if (score < bestScore) [best, bestScore] = [{ x: x + w.nx * 0.05, z: z + w.nz * 0.05, nx: w.nx, nz: w.nz, buildingTop: top, estimated: true }, score];
  }
  return best;
}

/** Is the straight walk from a to b clear of every building (with `pad` metres to spare)? */
function clear(grid: SolidGrid, a: V2, b: V2, pad = 0.25): boolean {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const n = Math.max(1, Math.ceil(len / 0.4));
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    if (grid.hit(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, pad) !== null) return false;
  }
  return true;
}

const pathCache = new WeakMap<object, Map<string, V2[]>>();
/**
 * A walking path from `from` (beside the parked scooter) to `to` (just outside an entrance whose wall
 * normal is n), around buildings: straight when clear; else out from the door along its normal first,
 * then across; else via a point to one side. Falls back to the straight line (logged by the debug
 * overlay audit) when nothing is clear. Memoised per grid and 0.5 m start cell.
 */
export function accessPath(from: V2, to: V2, n: V2, grid: SolidGrid): V2[] {
  let cache = pathCache.get(grid);
  if (!cache) pathCache.set(grid, (cache = new Map()));
  const key = `${Math.round(from[0] * 2)},${Math.round(from[1] * 2)}>${to[0].toFixed(1)},${to[1].toFixed(1)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  let path: V2[] = [from, to];
  if (!clear(grid, from, to)) {
    found: for (let k = 1.5; k <= 9; k += 0.75) {
      const w: V2 = [to[0] + n[0] * k, to[1] + n[1] * k];
      if (!clear(grid, to, w)) break;
      if (clear(grid, from, w)) {
        path = [from, w, to];
        break;
      }
      for (const side of [1, -1]) {
        for (let s = 2; s <= 10; s += 2) {
          const v: V2 = [w[0] - n[1] * side * s, w[1] + n[0] * side * s];
          if (clear(grid, w, v) && clear(grid, from, v)) {
            path = [from, v, w, to];
            break found;
          }
        }
      }
    }
  }
  if (cache.size > 64) cache.clear();
  cache.set(key, path);
  return path;
}

/** The leg of `path` at fraction u (by length): its endpoints, the fraction along it, and metres before it. */
export function pathLeg(path: V2[], u: number): { from: V2; to: V2; k: number; before: number } {
  const lens = path.slice(1).map((p, i) => Math.hypot(p[0] - path[i]![0], p[1] - path[i]![1]));
  const total = lens.reduce((a, b) => a + b, 0) || 1;
  let d = Math.max(0, Math.min(1, u)) * total;
  let before = 0;
  for (let i = 0; i < lens.length; i++) {
    const l = lens[i]!;
    if (d <= l || i === lens.length - 1) return { from: path[i]!, to: path[i + 1]!, k: u <= 0 ? 0 : u >= 1 ? 1 : l ? Math.min(1, d / l) : 1, before };
    d -= l;
    before += l;
  }
  return { from: path[0]!, to: path.at(-1)!, k: 1, before: 0 };
}

export function buildBuildings(foots: BuildingFoot[], net: Network, shops: number[], destination: V2, anisotropy: number, pickup?: V2): BuildingsResult {
  const atlas = atlasTexture();
  const signTex = signTexture();
  const awnTex = awningTexture();
  const railTex = railingTexture();
  const walls = new GeoBuilder();
  walls.defaultExtra = [-1, 1, 0, 0]; // plain plaster where no window cell is given
  const roofs = new GeoBuilder();
  const signs = new GeoBuilder();
  const awnings = new GeoBuilder();
  /** Concrete, wood and metal details (balcony slabs, doors, steps, shutter boxes): one merged mesh. */
  const trim = new GeoBuilder();
  const rails = new GeoBuilder();
  const tanks: Array<[number, number, number, number]> = [];
  const solids: BuildingsResult['solids'] = [];
  const shopFronts: BuildingsResult['shopFronts'] = [];
  const stats: BuildingsResult['stats'] = { kept: 0, heightMapped: 0, heightFromFloors: 0, heightEstimated: 0, droppedInRoad: 0 };
  const shopPts: V2[] = [];
  for (let i = 0; i + 2 < shops.length; i += 3) shopPts.push([shops[i]!, shops[i + 1]!]);

  const centre = (b: BuildingFoot): V2 => {
    let cx = 0;
    let cz = 0;
    const n = b.ring.length / 2;
    for (let k = 0; k < n; k++) {
      cx += b.ring[k * 2]!;
      cz += b.ring[k * 2 + 1]!;
    }
    return [cx / n, cz / n];
  };
  // The customer's building: the footprint nearest to the delivery point.
  let homeIdx = -1;
  let homeD = 30;
  foots.forEach((b, i) => {
    const [cx, cz] = centre(b);
    const d = Math.hypot(cx - destination[0], cz - destination[1]);
    if (d < homeD) [homeIdx, homeD] = [i, d];
  });
  // The restaurant: the building nearest the route's start (where the rider collects the order).
  let restIdx = -1;
  let restD = 40;
  if (pickup) {
    foots.forEach((b, i) => {
      if (i === homeIdx) return;
      const [cx, cz] = centre(b);
      const d = Math.hypot(cx - pickup[0], cz - pickup[1]);
      if (d < restD) [restIdx, restD] = [i, d];
    });
  }
  let homeWalls: Wall[] = [];
  let homeTop = 0;
  let restWalls: Wall[] = [];
  let restTop = 0;
  /** One street entrance per ordinary building (longest street-facing wall), placed after the doors are known. */
  const entrances: Array<{ w: Wall; top: number; solid: number }> = [];

  // Vertical box between two wall-aligned points (u along the wall, n out of it), into a GeoBuilder.
  const wallBox = (gb: GeoBuilder, w: Wall, u0: number, u1: number, y0: number, y1: number, n0: number, n1: number, col: [number, number, number]) => {
    const cu = (u0 + u1) / 2;
    const cn = (n0 + n1) / 2;
    const cx = w.p[0] + w.dx * cu + w.nx * cn;
    const cz = w.p[1] + w.dz * cu + w.nz * cn;
    // GeoBuilder.box: hz along the heading (the wall normal here), hx across it (along the wall).
    gb.box(cx, (y0 + y1) / 2, cz, (u1 - u0) / 2, (y1 - y0) / 2, (n1 - n0) / 2, w.nx, w.nz, 1, col);
  };
  const CONCRETE: [number, number, number] = [0.8, 0.78, 0.74];
  const WOOD: [number, number, number] = [0.36, 0.22, 0.13];
  const STEEL: [number, number, number] = [0.42, 0.43, 0.44];
  const DARK: [number, number, number] = [0.1, 0.1, 0.1];
  /** Room in front of a wall point for something `depth` deep: no road, no other building. */
  const roomOut = (x: number, z: number, nx: number, nz: number, depth: number, grid: SolidGrid | null) =>
    net.roadClearance(x + nx * depth, z + nz * depth) > 0.6 && (!grid || grid.hit(x + nx * (depth + 0.15), z + nz * (depth + 0.15), 0) === null);

  // The rider's road: no footprint may touch its carriageway (+ 0.6 m for the scooter at the kerb),
  // whichever road happens to be nearest, and none may contain it (a route that starts inside a
  // footprint, e.g. a campus or a mall forecourt, would have the rider ride out of a building).
  const onRiderRoad = footprintReachesLine(net.route.pts, net.route.hw + 0.6);
  foots.forEach((b, bi) => {
    let ring: V2[] = [];
    for (let k = 0; k + 1 < b.ring.length; k += 2) ring.push([b.ring[k]!, b.ring[k + 1]!]);
    if (area(ring) < 0) ring = ring.reverse(); // positive area: the left-hand normal of each edge points out
    if (ring.length >= 3 && onRiderRoad(ring)) {
      stats.droppedInRoad++;
      return;
    }
    // Never in a vehicle's way: drop a footprint that reaches a traffic lane (lane centre + a car's
    // half width) of any road, or the route's carriageway. The two data sets disagree by a few metres
    // here and there; where they do, the mapped road wins and the overview still shows the building.
    for (let k = 0; k < ring.length; k++) {
      const p = ring[k]!;
      const q = ring[(k + 1) % ring.length]!;
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      for (let s = 0; s <= len; s += 1.5) {
        const f = len ? s / len : 0;
        const n = net.nearest(p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f);
        if (n.road && (n.d < Math.max(1.2, n.road.hw * 0.5 + 1.0) || (n.road.isRoute && n.d < n.road.hw + 0.3))) {
          stats.droppedInRoad++;
          return;
        }
      }
    }
    const r = rng(Math.floor(b.seed * 1e9) + 7);
    const top = b.height;
    const floors = Math.max(1, Math.min(b.floors, Math.round(top / 2.8)));
    const storey = Math.min(4, Math.max(2.8, (top - 0.9) / floors));
    const isApartment = floors >= 4;
    const paint = PAINTS[Math.floor(r() * PAINTS.length)]!;
    // Apartment blocks: the same paints, toned halfway to a light grey (big blocks are rarely bright).
    const tone: [number, number, number] = isApartment ? [paint[0] * 0.5 + 0.44, paint[1] * 0.5 + 0.44, paint[2] * 0.5 + 0.43] : paint;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of ring) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    const hsrc = b.hsrc ?? 2;
    solids.push({ ring, top, minX, maxX, minZ, maxZ, estimated: hsrc === 2 });
    stats.kept++;
    if (hsrc === 0) stats.heightMapped++;
    else if (hsrc === 1) stats.heightFromFloors++;
    else stats.heightEstimated++;

    // Commercial: a mapped business in or right next to it, or a ground floor on a busy road.
    const cx = (minX + maxX) / 2;
    const cz = (minZ + maxZ) / 2;
    const near = shopPts.filter(([x, z]) => Math.abs(x - cx) < (maxX - minX) / 2 + 8 && Math.abs(z - cz) < (maxZ - minZ) / 2 + 8);
    const isHome = bi === homeIdx;
    const isRestaurant = bi === restIdx;
    let shopKind = isRestaurant ? 1 : near.length ? shops[shopPts.indexOf(near[0]!) * 3 + 2]! : -1;
    const myWalls: Wall[] = [];
    let longestFront: Wall | null = null;

    // Each wall: is it a street front? (faces a road within 14 m)
    for (let k = 0; k < ring.length; k++) {
      const p = ring[k]!;
      const q = ring[(k + 1) % ring.length]!;
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (len < 0.4) continue;
      const dx = (q[0] - p[0]) / len;
      const dz = (q[1] - p[1]) / len;
      // Outward normal for this winding (left of travel).
      const nx = dz;
      const nz = -dx;
      const mx = (p[0] + q[0]) / 2;
      const mz = (p[1] + q[1]) / 2;
      const ahead = net.roadClearance(mx + nx * 6, mz + nz * 6);
      const front = (len > 3.5 && ahead < 8) || (isRestaurant && len > 2.5 && ahead < 14);
      const bays = Math.max(1, Math.round(len / BAY));
      const busy = front && net.roadClearance(mx + nx * 2, mz + nz * 2) < 6;
      if (front && shopKind < 0 && !isHome && !isApartment && busy && r() < 0.35) shopKind = 0;
      const shopHere = front && shopKind >= 0 && !isHome;
      const wall: Wall = { p, q, dx, dz, nx, nz, len, front, shop: shopHere };
      myWalls.push(wall);
      if (front && !shopHere && len > 2.4 && (!longestFront || len > longestFront.len)) longestFront = wall;

      const upperCell = !front ? (r() < 0.7 ? CELL.vent : CELL.small) : isApartment ? CELL.alu : r() < 0.6 ? CELL.slide : CELL.small;
      // Ground floor: a shop front, else windows (the entrance is a real 3D door added below).
      const groundCell = shopHere ? (shopKind === 1 ? CELL.glass : CELL.shutter) : front ? (r() < 0.7 ? CELL.slide : CELL.small) : upperCell;
      // Quad helper with facade uv (bays × storeys).
      const quad = (y0: number, y1: number, v0: number, v1: number, cellIdx: number) => {
        const e0: [number, number, number, number] = [cellIdx, Math.max(0, y0), 0, 0];
        const e1: [number, number, number, number] = [cellIdx, y1, 0, 0];
        const a = walls.vertex(p[0], y0, p[1], nx, 0, nz, 0, v0, tone, e0);
        const bq = walls.vertex(q[0], y0, q[1], nx, 0, nz, bays, v0, tone, e0);
        const c = walls.vertex(q[0], y1, q[1], nx, 0, nz, bays, v1, tone, e1);
        const d = walls.vertex(p[0], y1, p[1], nx, 0, nz, 0, v1, tone, e1);
        walls.quad(a, d, c, bq);
      };
      const g1 = Math.min(top, storey);
      // The ground floor starts below ground level (FOOT) with the same cell layout scaled to fit.
      quad(FOOT, g1, (FOOT / g1) * 1, 1, groundCell);
      if (floors > 1) quad(g1, storey * floors, 1, floors, upperCell);
      // Parapet band (plain) above the top floor.
      if (top > storey * floors) quad(storey * floors, top, floors, floors + (top - storey * floors) / storey, -1);
      // Parapet inner face.
      {
        const a = walls.vertex(q[0], top - 0.9, q[1], -nx, 0, -nz, 0, 0, tone, [-1, 1, 0, 0]);
        const bq = walls.vertex(p[0], top - 0.9, p[1], -nx, 0, -nz, 1, 0, tone, [-1, 1, 0, 0]);
        const c = walls.vertex(p[0], top, p[1], -nx, 0, -nz, 1, 0.3, tone, [-1, 1, 0, 0]);
        const d = walls.vertex(q[0], top, q[1], -nx, 0, -nz, 0, 0.3, tone, [-1, 1, 0, 0]);
        walls.quad(a, d, c, bq);
      }

      // Balconies: real slabs with steel railings on street-facing upper floors (apartments: every
      // other bay on every floor; houses: one in the middle of the first floor), never over a road.
      if (front && floors >= 2 && len > 3.2 && !isRestaurant) {
        const bw = Math.min(2.6, len / bays - 0.4);
        const depth = isApartment ? 1.1 : 0.9;
        const slots: Array<[number, number]> = [];
        if (isApartment) {
          for (let f = 1; f < floors; f++) for (let k2 = f % 2; k2 < bays; k2 += 2) slots.push([f, (k2 + 0.5) * (len / bays)]);
        } else if (r() < 0.75) slots.push([1, len / 2]);
        for (const [f, u] of slots) {
          const bx = p[0] + dx * u;
          const bz = p[1] + dz * u;
          if (!roomOut(bx, bz, nx, nz, depth + 0.3, null)) continue;
          const y = storey * f;
          wallBox(trim, wall, u - bw / 2, u + bw / 2, y - 0.14, y, 0, depth, CONCRETE);
          // Railing panels: front and both ends, alpha-cut steel railing texture.
          const h = 1.0;
          const L: V2 = [bx - dx * (bw / 2) + nx * depth, bz - dz * (bw / 2) + nz * depth];
          const R: V2 = [bx + dx * (bw / 2) + nx * depth, bz + dz * (bw / 2) + nz * depth];
          const L0: V2 = [bx - dx * (bw / 2), bz - dz * (bw / 2)];
          const R0: V2 = [bx + dx * (bw / 2), bz + dz * (bw / 2)];
          const panel = (a: V2, c: V2, nnx: number, nnz: number) => {
            const ul = Math.hypot(c[0] - a[0], c[1] - a[1]) / 0.5;
            const v0 = rails.vertex(a[0], y, a[1], nnx, 0, nnz, 0, 0);
            const v1 = rails.vertex(c[0], y, c[1], nnx, 0, nnz, ul, 0);
            const v2 = rails.vertex(c[0], y + h, c[1], nnx, 0, nnz, ul, 1);
            const v3 = rails.vertex(a[0], y + h, a[1], nnx, 0, nnz, 0, 1);
            rails.quad(v0, v3, v2, v1);
          };
          panel(L, R, nx, nz);
          panel(L0, L, -dx, -dz);
          panel(R, R0, dx, dz);
        }
      }

      if (shopHere && len > 3) {
        // Signboard above the shutter (a generic shop type matching the mapped kind), an awning and
        // the rolled-up shutter's box over the opening.
        const choices = SIGNS.map((s, i) => [s, i] as const).filter(([s]) => s.kind === (shopKind as 0 | 1 | 2));
        const si = (choices.length ? choices[Math.floor(r() * choices.length)]![1] : Math.floor(r() * SIGNS.length));
        const v0 = 1 - (si + 1) / SIGNS.length;
        const v1 = 1 - si / SIGNS.length;
        const inset = Math.min(0.4, len * 0.05);
        const sx0 = p[0] + dx * inset + nx * 0.06;
        const sz0 = p[1] + dz * inset + nz * 0.06;
        const sx1 = q[0] - dx * inset + nx * 0.06;
        const sz1 = q[1] - dz * inset + nz * 0.06;
        const y0 = Math.min(g1 - 0.1, 2.75);
        const y1 = y0 + 0.75;
        // u runs from q to p so the text reads left to right for someone facing the wall.
        const a = signs.vertex(sx0, y0, sz0, nx, 0, nz, 1, v0);
        const bq = signs.vertex(sx1, y0, sz1, nx, 0, nz, 0, v0);
        const c = signs.vertex(sx1, y1, sz1, nx, 0, nz, 0, v1);
        const d = signs.vertex(sx0, y1, sz0, nx, 0, nz, 1, v1);
        // The restaurant carries its own (real) name board from the engine, never a generic one under it.
        if (!isRestaurant) signs.quad(a, d, c, bq);
        if (shopKind !== 1) wallBox(trim, wall, inset, len - inset, y0 - 0.32, y0 - 0.06, 0, 0.26, STEEL);
        const ai = Math.floor(r() * AWNINGS.length);
        const av0 = 1 - (ai + 1) / AWNINGS.length;
        const av1 = 1 - ai / AWNINGS.length;
        const depth = roomOut(mx, mz, nx, nz, 1.4, null) ? 1.1 : 0.6;
        const ay = y0 - 0.05;
        const ny = 0.9;
        const reps = Math.max(1, Math.round(len / 2));
        const w0 = awnings.vertex(sx0, ay, sz0, nx * 0.4, ny, nz * 0.4, 0, av1);
        const w1 = awnings.vertex(sx1, ay, sz1, nx * 0.4, ny, nz * 0.4, reps, av1);
        const w2 = awnings.vertex(sx1 + nx * depth, ay - 0.45, sz1 + nz * depth, nx * 0.4, ny, nz * 0.4, reps, av0);
        const w3 = awnings.vertex(sx0 + nx * depth, ay - 0.45, sz0 + nz * depth, nx * 0.4, ny, nz * 0.4, 0, av0);
        awnings.quad(w0, w3, w2, w1);
        shopFronts.push({ x: mx + nx * 1.6, z: mz + nz * 1.6, nx, nz, width: len, kind: shopKind });
      }
    }
    if (isHome) [homeWalls, homeTop] = [myWalls, top];
    if (isRestaurant) [restWalls, restTop] = [myWalls, top];
    if (!isHome && !isRestaurant && longestFront) entrances.push({ w: longestFront, top, solid: solids.length - 1 });

    // Roof slab.
    const contour = ring.map(([x, z]) => new THREE.Vector2(x, z));
    const tris = THREE.ShapeUtils.triangulateShape(contour, []);
    const base = roofs.pos.length / 3;
    const roofY = top - 0.9;
    for (const [x, z] of ring) roofs.vertex(x, roofY, z, 0, 1, 0, x / 4, z / 4);
    for (const [a, bq, c] of tris) {
      // Face up (+y) whatever winding the triangulator returns.
      const A = ring[a!]!;
      const B = ring[bq!]!;
      const C = ring[c!]!;
      const up = (B[1] - A[1]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[1] - A[1]);
      if (up > 0) roofs.tri(base + a!, base + bq!, base + c!);
      else roofs.tri(base + a!, base + c!, base + bq!);
    }
    // Parapet top.
    for (let k = 0; k < ring.length; k++) {
      const p = ring[k]!;
      const q = ring[(k + 1) % ring.length]!;
      const v0 = roofs.vertex(p[0], top, p[1], 0, 1, 0, p[0] / 4, p[1] / 4);
      const v1 = roofs.vertex(q[0], top, q[1], 0, 1, 0, q[0] / 4, q[1] / 4);
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      const ix = ((q[1] - p[1]) / len) * -0.2;
      const iz = (-(q[0] - p[0]) / len) * -0.2;
      const v2 = roofs.vertex(q[0] + ix, top, q[1] + iz, 0, 1, 0, q[0] / 4, q[1] / 4);
      const v3 = roofs.vertex(p[0] + ix, top, p[1] + iz, 0, 1, 0, p[0] / 4, p[1] / 4);
      roofs.quad(v0, v3, v2, v1);
    }
    // Rooftop water tank (black polyethylene) and a stair room on most houses.
    const w = maxX - minX;
    const d = maxZ - minZ;
    if (w > 5 && d > 5) {
      if (r() < 0.75) tanks.push([cx + (r() - 0.5) * w * 0.3, roofY, cz + (r() - 0.5) * d * 0.3, r() < 0.2 ? 1.5 : 1]);
      if (floors >= 2 && r() < 0.45 && w > 7 && d > 7) {
        const sx = cx - w * 0.2;
        const sz = cz + d * 0.15;
        walls.box(sx, roofY + 1.3, sz, 1.4, 1.3, 1.5, 1, 0, BAY, tone);
      }
    }
  });

  // Entrances. The customer's and the restaurant's face the kerb where the rider parks; the others
  // sit on each building's longest street wall. All are estimated (no open data maps entrances here).
  const grid = new SolidGrid(solids);
  const door = homeWalls.length ? pickDoor(homeWalls, destination, homeTop, grid) : null;
  const pickupDoor = restWalls.length && pickup ? pickDoor(restWalls.filter((w) => w.front).length ? restWalls.filter((w) => w.front) : restWalls, pickup, restTop, grid) : null;
  let leafSwing: THREE.Group | null = null;
  const leafMats: THREE.Material[] = [];
  /** A real door leaf (its own mesh) on a hinge at the doorway's u = 0.05 jamb, swinging out onto the step. */
  const doorLeaf = (w: Wall) => {
    const hinge = new THREE.Group();
    hinge.name = 'customer-door';
    hinge.position.set(w.p[0] + w.dx * 0.06, 0, w.p[1] + w.dz * 0.06);
    // Local +X along the wall (toward the other jamb), local +Z into the building (−normal).
    hinge.rotation.y = Math.atan2(-w.dz, w.dx);
    const swing = new THREE.Group();
    hinge.add(swing);
    const wood = new THREE.MeshStandardMaterial({ color: 0x6b4026, roughness: 0.6 });
    const brass = new THREE.MeshStandardMaterial({ color: 0xc9a34a, roughness: 0.35, metalness: 0.8 });
    leafMats.push(wood, brass);
    const leaf = new THREE.Mesh(new THREE.BoxGeometry(1.08, 2.12, 0.05), wood);
    leaf.position.set(0.54, 1.06, -0.06);
    leaf.castShadow = true;
    leaf.receiveShadow = true;
    swing.add(leaf);
    // Two recessed panels and a handle, so it reads as a door at a glance.
    for (const y of [0.6, 1.5]) {
      const panel = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.7, 0.012), wood);
      panel.position.set(0.54, y, -0.091);
      swing.add(panel);
    }
    const handle = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.03, 0.05), brass);
    handle.position.set(0.95, 1.02, -0.105);
    swing.add(handle);
    leafSwing = swing;
    return hinge;
  };
  const leafHinges: THREE.Object3D[] = [];
  const entrance = (x: number, z: number, nx: number, nz: number, porch: boolean, open = false, leaf = false) => {
    // The wall's direction for this outward normal (normal = (dz, -dx)), centred on the doorway.
    const dx = -nz;
    const dz = nx;
    const w: Wall = { p: [x - dx * 0.6, z - dz * 0.6], q: [x + dx * 0.6, z + dz * 0.6], dx, dz, nx, nz, len: 1.2, front: true, shop: false };
    // Leaf: closed wooden door, or a dark open doorway where someone comes out (customer, restaurant).
    if (open) {
      // The doorway: the dark hallway beyond it (the leaf, when there is one, closes it).
      wallBox(trim, w, 0.05, 1.15, FOOT, 2.15, -0.02, 0.035, DARK);
      if (leaf) leafHinges.push(doorLeaf(w));
    } else {
      wallBox(trim, w, 0.05, 1.15, 0, 2.15, 0.0, 0.07, WOOD);
      wallBox(trim, w, 0.95, 1.02, 1.0, 1.08, 0.07, 0.11, DARK); // handle
    }
    wallBox(trim, w, -0.05, 0.05, 0, 2.25, 0, 0.11, CONCRETE); // frame
    wallBox(trim, w, 1.15, 1.25, 0, 2.25, 0, 0.11, CONCRETE);
    wallBox(trim, w, -0.05, 1.25, 2.15, 2.27, 0, 0.11, CONCRETE);
    if (porch) {
      wallBox(trim, w, -0.25, 1.45, FOOT, 0.16, 0, 0.75, CONCRETE); // step
      wallBox(trim, w, -0.35, 1.55, 2.4, 2.5, 0, 0.8, CONCRETE); // sunshade (chajja)
    }
  };
  for (const d of [door, pickupDoor]) {
    if (!d) continue;
    entrance(d.x, d.z, d.nx, d.nz, d !== pickupDoor, true, d === door);
  }
  for (const e of entrances) {
    const w = e.w;
    const u = w.len / 2;
    const x = w.p[0] + w.dx * u;
    const z = w.p[1] + w.dz * u;
    if (!roomOut(x, z, w.nx, w.nz, 1.0, grid)) continue;
    entrance(x, z, w.nx, w.nz, roomOut(x, z, w.nx, w.nz, 1.4, grid));
  }

  const group = new THREE.Group();
  group.name = 'buildings';
  for (const hge of leafHinges) group.add(hge);
  const wallMat = facadeMaterial(anisotropy, atlas);
  // Closed from every side: a footprint drawn with the wrong winding still shows a wall, never a hole.
  wallMat.side = THREE.DoubleSide;
  // The heavy meshes are tiled, not city-wide: off-screen tiles are culled by the camera and by the
  // sun's 110 m shadow frustum (Mumbai's ~300k building triangles were all re-drawn in every shadow
  // pass). Tiles are large because each one is a draw call per pass; the light meshes stay whole.
  const TILE = 160;
  const add = (gb: GeoBuilder, mat: THREE.Material, name: string, cast: boolean, receive: boolean, tiled: boolean) => {
    if (gb.empty) return;
    for (const geo of tiled ? gb.buildTiles(TILE) : [gb.build()]) {
      const m = new THREE.Mesh(geo, mat);
      m.name = name;
      m.castShadow = cast;
      m.receiveShadow = receive;
      group.add(m);
    }
  };
  add(walls, wallMat, 'building-walls', true, true, true);
  const roofMat = pbr('dirty_concrete', anisotropy, { color: 0xc4beb4 });
  roofMat.side = THREE.DoubleSide;
  add(roofs, roofMat, 'building-roofs', true, true, true);
  const signMat = new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.55, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
  add(signs, signMat, 'shop-signs', false, false, false);
  const awnMat = new THREE.MeshStandardMaterial({ map: awnTex, roughness: 0.85, side: THREE.DoubleSide });
  add(awnings, awnMat, 'awnings', true, false, false);
  const trimMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0.05, side: THREE.DoubleSide });
  add(trim, trimMat, 'building-details', true, true, true);
  const railMat = new THREE.MeshStandardMaterial({ map: railTex, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.5, metalness: 0.4 });
  add(rails, railMat, 'railings', false, false, false);
  if (tanks.length) {
    const geo = new THREE.CylinderGeometry(0.62, 0.62, 1.3, 14, 2);
    // Moulded ribs of a Sintex-style tank.
    const pos = geo.attributes.position!;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const k = 1 + 0.025 * Math.cos(y * 14);
      pos.setX(i, pos.getX(i) * k);
      pos.setZ(i, pos.getZ(i) * k);
    }
    geo.computeVertexNormals();
    const tankMat = new THREE.MeshStandardMaterial({ color: 0x1c1c1c, roughness: 0.55 });
    const inst = new THREE.InstancedMesh(geo, tankMat, tanks.length);
    const m4 = new THREE.Matrix4();
    tanks.forEach(([x, y, z, s], i) => inst.setMatrixAt(i, m4.compose(new THREE.Vector3(x, y + 0.65 * s, z), new THREE.Quaternion(), new THREE.Vector3(s, s, s))));
    inst.castShadow = true;
    group.add(inst);
  }

  return {
    group,
    solids,
    shopFronts,
    door,
    pickupDoor,
    setDoorOpen: (o: number) => {
      if (leafSwing) leafSwing.rotation.y = 1.45 * Math.max(0, Math.min(1, o));
    },
    stats,
    dispose: () => {
      leafMats.forEach((m) => m.dispose());
      group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
      });
      [wallMat, roofMat, signMat, awnMat, trimMat, railMat].forEach((m) => m.dispose());
      [atlas, signTex, awnTex, railTex].forEach((t) => t.dispose());
    },
  };
}
