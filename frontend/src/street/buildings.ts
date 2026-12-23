/**
 * Buildings of the street scene from real footprints and heights (Overture Maps). What is real: the
 * outline, the height and the floor count. What is simulated (no open data has it): windows, colours,
 * shop fronts, signboards and roof clutter, chosen per building from its id so they never change.
 */
import * as THREE from 'three';
import type { BuildingFoot } from './data.worker';
import { GeoBuilder, rng } from './builder';
import { pbr } from './materials';
import type { Network, V2 } from './network';

const BAY = 3; // metres per window bay
const PAINTS: Array<[number, number, number]> = [
  [0.95, 0.92, 0.85], [0.93, 0.88, 0.78], [0.97, 0.96, 0.93], [0.92, 0.84, 0.78], [0.86, 0.84, 0.8],
  [0.94, 0.87, 0.72], [0.72, 0.83, 0.88], [0.78, 0.86, 0.76], [0.9, 0.74, 0.72], [0.93, 0.86, 0.62], [0.82, 0.78, 0.88],
];
// Atlas cells (4 × 2): 0 sliding window + chajja, 1 balcony, 2 small windows, 3 vent only,
// 4 rolling shutter, 5 glass shop front, 6 door + window, 7 aluminium apartment window.
const CELL = { slide: 0, balcony: 1, small: 2, vent: 3, shutter: 4, glass: 5, door: 6, alu: 7 } as const;
const SIGNS = ['SHARMA GENERAL STORE', 'श्री गणेश स्वीट्स', 'NEW MOBILE POINT', 'MEDICAL & GENERAL', 'राजू टेलर्स', 'FRESH BAKERY', 'GUPTA HARDWARE', 'STATIONERY & XEROX', 'SAI KIRANA STORE', 'PAN INDIA FASHION', 'ANNAPURNA TIFFIN', 'BALAJI ELECTRICALS'];
const SIGN_COLOURS = ['#b3261e', '#1d4f91', '#0f6b3a', '#e0a000', '#5b2c83', '#c2410c', '#0e7490', '#7c2d12', '#1f2937', '#9d174d', '#365314', '#1e3a8a'];
const AWNINGS = [['#b91c1c', '#f5f5f4'], ['#1d4ed8', '#f5f5f4'], ['#15803d', '#fefce8'], ['#ea580c', '#fff7ed'], ['#374151', '#e5e7eb'], ['#7e22ce', '#faf5ff']];

export interface Door { x: number; z: number; nx: number; nz: number; buildingTop: number }
export interface BuildingsResult {
  group: THREE.Group;
  /** Footprints for camera collision and scatter: per building [ring, top]. */
  solids: Array<{ ring: V2[]; top: number; minX: number; maxX: number; minZ: number; maxZ: number }>;
  /** Shop fronts: centre of the shop on the pavement side, wall normal, kind. */
  shopFronts: Array<{ x: number; z: number; nx: number; nz: number; width: number; kind: number }>;
  door: Door | null;
  /** The restaurant's entrance (the building nearest the start of the route), for the pickup. */
  pickupDoor: Door | null;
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
  SIGNS.forEach((text, i) => {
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
  m.customProgramCacheKey = () => 'street-facade-v1';
  return m;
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

export function buildBuildings(foots: BuildingFoot[], net: Network, shops: number[], destination: V2, anisotropy: number, pickup?: V2): BuildingsResult {
  const atlas = atlasTexture();
  const signTex = signTexture();
  const awnTex = awningTexture();
  const walls = new GeoBuilder();
  walls.defaultExtra = [-1, 1, 0, 0]; // plain plaster where no window cell is given
  const roofs = new GeoBuilder();
  const signs = new GeoBuilder();
  const awnings = new GeoBuilder();
  const tanks: Array<[number, number, number, number]> = [];
  const solids: BuildingsResult['solids'] = [];
  const shopFronts: BuildingsResult['shopFronts'] = [];
  const shopPts: V2[] = [];
  for (let i = 0; i + 2 < shops.length; i += 3) shopPts.push([shops[i]!, shops[i + 1]!]);

  // The customer's building: the footprint containing (or nearest to) the delivery point.
  let homeIdx = -1;
  let homeD = 30;
  foots.forEach((b, i) => {
    let cx = 0;
    let cz = 0;
    const n = b.ring.length / 2;
    for (let k = 0; k < n; k++) {
      cx += b.ring[k * 2]!;
      cz += b.ring[k * 2 + 1]!;
    }
    const d = Math.hypot(cx / n - destination[0], cz / n - destination[1]);
    if (d < homeD) [homeIdx, homeD] = [i, d];
  });
  let door: Door | null = null;
  // The restaurant: the building nearest the route's start (where the rider collects the order).
  let restIdx = -1;
  let restD = 40;
  if (pickup) {
    foots.forEach((b, i) => {
      if (i === homeIdx) return;
      let cx = 0;
      let cz = 0;
      const n = b.ring.length / 2;
      for (let k = 0; k < n; k++) {
        cx += b.ring[k * 2]!;
        cz += b.ring[k * 2 + 1]!;
      }
      const d = Math.hypot(cx / n - pickup[0], cz / n - pickup[1]);
      if (d < restD) [restIdx, restD] = [i, d];
    });
  }
  let pickupDoor: Door | null = null;
  let pickupDoorD = Infinity;

  foots.forEach((b, bi) => {
    let ring: V2[] = [];
    for (let k = 0; k + 1 < b.ring.length; k += 2) ring.push([b.ring[k]!, b.ring[k + 1]!]);
    if (area(ring) < 0) ring = ring.reverse(); // positive area: the left-hand normal of each edge points out
    // Never in the rider's way: drop a footprint that reaches into the route's carriageway or that a
    // road centreline runs through (the two data sets disagree by a few metres here and there).
    for (let k = 0; k < ring.length; k++) {
      const p = ring[k]!;
      const q = ring[(k + 1) % ring.length]!;
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      for (let s = 0; s <= len; s += 1.5) {
        const f = len ? s / len : 0;
        const n = net.nearest(p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f);
        if (n.road && (n.d < 1.2 || (n.road.isRoute && n.d < n.road.hw + 0.3))) return;
      }
    }
    const r = rng(Math.floor(b.seed * 1e9) + 7);
    const top = b.height;
    const floors = Math.max(1, Math.min(b.floors, Math.round(top / 2.8)));
    const storey = Math.min(4, Math.max(2.8, (top - 0.9) / floors));
    const isApartment = floors >= 4;
    const paint = PAINTS[Math.floor(r() * PAINTS.length)]!;
    const tone: [number, number, number] = isApartment ? [0.9, 0.89, 0.86] : paint;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of ring) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    solids.push({ ring, top, minX, maxX, minZ, maxZ });

    // Commercial: a mapped business in or right next to it, or a ground floor on a busy road.
    const cx = (minX + maxX) / 2;
    const cz = (minZ + maxZ) / 2;
    const near = shopPts.filter(([x, z]) => Math.abs(x - cx) < (maxX - minX) / 2 + 8 && Math.abs(z - cz) < (maxZ - minZ) / 2 + 8);
    const isHome = bi === homeIdx;
    const isRestaurant = bi === restIdx;
    let shopKind = isRestaurant ? 1 : near.length ? shops[shopPts.indexOf(near[0]!) * 3 + 2]! : -1;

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

      const upperCell = !front ? (r() < 0.7 ? CELL.vent : CELL.small) : isApartment ? (r() < 0.5 ? CELL.alu : CELL.balcony) : r() < 0.5 ? CELL.slide : CELL.balcony;
      const groundCell = shopHere ? (shopKind === 1 ? CELL.glass : CELL.shutter) : front ? (isHome || r() < 0.5 ? CELL.door : CELL.slide) : upperCell;
      // Quad helper with facade uv (bays × storeys).
      const quad = (y0: number, y1: number, v0: number, v1: number, cellIdx: number) => {
        const e0: [number, number, number, number] = [cellIdx, y0, 0, 0];
        const e1: [number, number, number, number] = [cellIdx, y1, 0, 0];
        const a = walls.vertex(p[0], y0, p[1], nx, 0, nz, 0, v0, tone, e0);
        const bq = walls.vertex(q[0], y0, q[1], nx, 0, nz, bays, v0, tone, e0);
        const c = walls.vertex(q[0], y1, q[1], nx, 0, nz, bays, v1, tone, e1);
        const d = walls.vertex(p[0], y1, p[1], nx, 0, nz, 0, v1, tone, e1);
        walls.quad(a, d, c, bq);
      };
      const g1 = Math.min(top, storey);
      quad(0, g1, 0, 1, groundCell);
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

      if (shopHere && len > 3) {
        // Signboard above the shutter, and an awning over the shop front.
        const si = Math.floor(r() * SIGNS.length);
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
        signs.quad(a, d, c, bq);
        const ai = Math.floor(r() * AWNINGS.length);
        const av0 = 1 - (ai + 1) / AWNINGS.length;
        const av1 = 1 - ai / AWNINGS.length;
        const depth = 1.1;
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
      if (isHome && front && !door) door = { x: mx + nx * 0.05, z: mz + nz * 0.05, nx, nz, buildingTop: top };
      if (isRestaurant && front && pickup) {
        const d = Math.hypot(mx - pickup[0], mz - pickup[1]);
        if (d < pickupDoorD) [pickupDoor, pickupDoorD] = [{ x: mx + nx * 0.05, z: mz + nz * 0.05, nx, nz, buildingTop: top }, d];
      }
    }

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

  const group = new THREE.Group();
  group.name = 'buildings';
  const wallMat = facadeMaterial(anisotropy, atlas);
  const wallMesh = new THREE.Mesh(walls.build(), wallMat);
  wallMesh.castShadow = true;
  wallMesh.receiveShadow = true;
  group.add(wallMesh);
  if (!roofs.empty) {
    const roofMesh = new THREE.Mesh(roofs.build(), pbr('dirty_concrete', anisotropy, { color: 0xbdb7ad }));
    roofMesh.receiveShadow = true;
    roofMesh.castShadow = true;
    group.add(roofMesh);
  }
  const signMat = new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.55, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
  if (!signs.empty) group.add(new THREE.Mesh(signs.build(), signMat));
  const awnMat = new THREE.MeshStandardMaterial({ map: awnTex, roughness: 0.85, side: THREE.DoubleSide });
  if (!awnings.empty) {
    const m = new THREE.Mesh(awnings.build(), awnMat);
    m.castShadow = true;
    group.add(m);
  }
  if (tanks.length) {
    const geo = new THREE.CylinderGeometry(0.62, 0.62, 1.3, 20, 4);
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
    dispose: () => {
      group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
      });
      [wallMat, signMat, awnMat].forEach((m) => m.dispose());
      [atlas, signTex, awnTex].forEach((t) => t.dispose());
    },
  };
}
