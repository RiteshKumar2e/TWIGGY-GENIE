import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { ReceiverKind } from '../lib/receiver';
import type { Human, Layer } from './humans';

/**
 * Procedural customer home for the tracking map: a two-storey Indian city house with a front yard,
 * compound wall and gate, plus the person who walks out to take the order from the rider.
 *
 * Frame (metres, Y up) is shared with the rider model: the rider stops at the origin facing −Z,
 * the road runs along Z, and the house stands on the rider's left (−X) with its front facing +X.
 * The map layer rotates the whole scene by 180° when the customer's pin is on the right instead.
 * Everything is built from primitives and canvas textures: no downloads, no external assets.
 */

/* ------------------------------------------------------------------------------------------ */
/* Layout                                                                                      */
/* ------------------------------------------------------------------------------------------ */

const PLINTH = 0.45; // ground-floor level above the yard
const GF_TOP = 3.35; // underside of the first-floor slab
const FF = 3.5; // first-floor level
const ROOF = 6.35; // underside of the roof slab
const FRONT = -6.0; // front facade (x)
const BACK = -14.0;
const HALF_W = 4.2;
const WALL_X = -2.2; // compound wall line (x)
const DOOR_Z = -1.6;
const DOOR_W = 1.1;
const DOOR_H = 2.2;
const GATE_Z0 = -1.7;
const GATE_Z1 = 0.5;

/** Height of the walkable ground at x: the porch is reached by three steps between x = −6.0 and −5.1. */
/** The house stands this far back (−x) from the rider's line, so the scooter parks at the kerb outside the gate. */
const SETBACK = -1.1;

const groundY = (x: number) => PLINTH * Math.min(1, Math.max(0, (-5.1 - x) / 0.9));

/* ------------------------------------------------------------------------------------------ */
/* Canvas textures                                                                             */
/* ------------------------------------------------------------------------------------------ */

function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void, repeat = false): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d')!);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** Small deterministic PRNG so every house looks the same on every load. */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

function speckle(g: CanvasRenderingContext2D, w: number, h: number, n: number, light: string, dark: string, seed: number) {
  const r = rng(seed);
  for (let i = 0; i < n; i++) {
    g.fillStyle = r() > 0.5 ? light : dark;
    g.globalAlpha = 0.05 + r() * 0.08;
    const s = 1 + r() * 3;
    g.fillRect(r() * w, r() * h, s, s);
  }
  g.globalAlpha = 1;
}

const plasterTex = (base: string, seed: number) =>
  canvasTexture(256, 256, (g) => {
    g.fillStyle = base;
    g.fillRect(0, 0, 256, 256);
    speckle(g, 256, 256, 2600, '#ffffff', '#5a5246', seed);
    // Faint rain streaks: Indian plaster weathers from the top down.
    const r = rng(seed + 7);
    for (let i = 0; i < 14; i++) {
      const x = r() * 256;
      const grad = g.createLinearGradient(0, 0, 0, 120 + r() * 120);
      grad.addColorStop(0, 'rgba(70,60,50,0.07)');
      grad.addColorStop(1, 'rgba(70,60,50,0)');
      g.fillStyle = grad;
      g.fillRect(x, 0, 2 + r() * 5, 256);
    }
  }, true);

const pavingTex = () =>
  canvasTexture(512, 512, (g) => {
    const r = rng(11);
    g.fillStyle = '#6f6a62';
    g.fillRect(0, 0, 512, 512);
    const n = 4;
    const s = 512 / n;
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) {
        const v = 160 + Math.floor(r() * 26);
        g.fillStyle = `rgb(${v},${v - 6},${v - 16})`;
        g.fillRect(i * s + 3, j * s + 3, s - 6, s - 6);
      }
    speckle(g, 512, 512, 5000, '#ffffff', '#3b362f', 12);
  }, true);

const grassTex = () =>
  canvasTexture(256, 256, (g) => {
    const r = rng(21);
    g.fillStyle = '#5d7a3a';
    g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 3800; i++) {
      const x = r() * 256;
      const y = r() * 256;
      g.strokeStyle = r() > 0.5 ? '#6f8f45' : r() > 0.5 ? '#4b6630' : '#85a356';
      g.globalAlpha = 0.55;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + (r() - 0.5) * 3, y - 3 - r() * 4);
      g.stroke();
    }
    g.globalAlpha = 1;
  }, true);

const brickTex = () =>
  canvasTexture(256, 512, (g) => {
    const r = rng(31);
    g.fillStyle = '#c9bfae';
    g.fillRect(0, 0, 256, 512);
    const bh = 32;
    for (let row = 0; row < 512 / bh; row++) {
      const off = row % 2 ? 0 : -64;
      for (let x = off; x < 256; x += 128) {
        const t = r();
        g.fillStyle = `rgb(${150 + t * 30},${78 + t * 18},${52 + t * 12})`;
        g.fillRect(x + 3, row * bh + 3, 122, bh - 6);
      }
    }
    speckle(g, 256, 512, 2500, '#e9c9a8', '#3c2216', 32);
  }, true);

const doorTex = () =>
  canvasTexture(256, 512, (g) => {
    const grad = g.createLinearGradient(0, 0, 256, 0);
    grad.addColorStop(0, '#5b341c');
    grad.addColorStop(0.5, '#6e4024');
    grad.addColorStop(1, '#55301a');
    g.fillStyle = grad;
    g.fillRect(0, 0, 256, 512);
    // Wood grain.
    const r = rng(41);
    for (let i = 0; i < 70; i++) {
      g.strokeStyle = r() > 0.5 ? 'rgba(30,14,6,0.25)' : 'rgba(150,95,55,0.18)';
      g.lineWidth = 0.6 + r() * 1.4;
      g.beginPath();
      const x0 = r() * 256;
      for (let y = 0; y <= 512; y += 16) g.lineTo(x0 + Math.sin(y / 40 + i) * 3, y);
      g.stroke();
    }
    // Six raised panels.
    for (let row = 0; row < 3; row++)
      for (let col = 0; col < 2; col++) {
        const x = 34 + col * 104;
        const y = 34 + row * 156;
        g.fillStyle = 'rgba(20,8,2,0.35)';
        g.fillRect(x, y, 84, 132);
        g.fillStyle = 'rgba(255,220,180,0.10)';
        g.fillRect(x + 6, y + 6, 72, 120);
        g.strokeStyle = 'rgba(0,0,0,0.35)';
        g.lineWidth = 2;
        g.strokeRect(x + 6, y + 6, 72, 120);
      }
  });

/** Glass with a sky reflection on top and a half-drawn curtain behind it. */
const glassTex = (curtain: string) =>
  canvasTexture(128, 128, (g) => {
    const sky = g.createLinearGradient(0, 0, 0, 128);
    sky.addColorStop(0, '#d7e6ee');
    sky.addColorStop(0.45, '#7e98a6');
    sky.addColorStop(1, '#2c3c46');
    g.fillStyle = sky;
    g.fillRect(0, 0, 128, 128);
    g.fillStyle = curtain;
    g.globalAlpha = 0.75;
    g.fillRect(0, 0, 44, 128);
    g.globalAlpha = 0.25;
    for (let x = 4; x < 44; x += 8) {
      g.fillStyle = '#000';
      g.fillRect(x, 0, 2, 128);
    }
    g.globalAlpha = 0.35;
    g.fillStyle = '#ffffff';
    g.beginPath();
    g.moveTo(60, 0);
    g.lineTo(84, 0);
    g.lineTo(40, 128);
    g.lineTo(16, 128);
    g.fill();
    g.globalAlpha = 1;
  });

const bagTex = () =>
  canvasTexture(256, 256, (g) => {
    g.fillStyle = '#b98b58';
    g.fillRect(0, 0, 256, 256);
    speckle(g, 256, 256, 1800, '#e2c193', '#6d4a26', 51);
    g.fillStyle = '#3D4B41';
    g.beginPath();
    g.arc(128, 112, 58, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#ffffff';
    g.font = '700 70px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('T', 128, 116);
    g.fillStyle = '#3D4B41';
    g.font = '700 36px system-ui, sans-serif';
    g.fillText('twiggy', 128, 210);
  });

function drawPlate(g: CanvasRenderingContext2D, name: string) {
  const grad = g.createLinearGradient(0, 0, 0, 96);
  grad.addColorStop(0, '#e6c77a');
  grad.addColorStop(0.5, '#c79a3e');
  grad.addColorStop(1, '#a87b2a');
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 96);
  g.strokeStyle = '#6e4f17';
  g.lineWidth = 6;
  g.strokeRect(6, 6, 244, 84);
  g.fillStyle = '#3a2a0c';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  let size = 40;
  g.font = `700 ${size}px Georgia, serif`;
  while (g.measureText(name).width > 220 && size > 16) g.font = `700 ${(size -= 2)}px Georgia, serif`;
  g.fillText(name, 128, 50);
}

/** Soft blob for fake contact shadows (no shadow maps: MapLibre owns this WebGL context). */
const shadowTex = (rect: boolean) =>
  canvasTexture(128, 128, (g) => {
    if (rect) {
      g.shadowColor = 'rgba(0,0,0,1)';
      g.shadowBlur = 22;
      g.shadowOffsetX = 400;
      g.fillStyle = '#000';
      g.fillRect(24 - 400, 24, 80, 80);
    } else {
      const r = g.createRadialGradient(64, 64, 4, 64, 64, 62);
      r.addColorStop(0, 'rgba(0,0,0,1)');
      r.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = r;
      g.fillRect(0, 0, 128, 128);
    }
  });

/* ------------------------------------------------------------------------------------------ */
/* Person                                                                                      */
/* ------------------------------------------------------------------------------------------ */

interface Limb {
  upper: THREE.Group;
  lower: THREE.Group;
  end: THREE.Object3D;
}
export interface PersonModel {
  root: THREE.Group;
  hips: THREE.Group;
  torso: THREE.Group;
  head: THREE.Group;
  legL: Limb;
  legR: Limb;
  armL: Limb;
  armR: Limb;
  hipHeight: number;
  dispose: () => void;
}

/** The customer's figure, or the delivery partner on foot (same uniform as the seated rider in riderModel.ts). */
export type PersonKind = ReceiverKind | 'partner';

const SKIN = ['#8d5a3b', '#a2673f', '#b97c55', '#9a6142'];
const PALETTE = {
  man: { top: ['#5b7fa6', '#e4e0d6', '#7a8f6a', '#a8473a', '#3f5c7a'], bottom: ['#2c3442', '#4a4238', '#22262a'] },
  woman: { top: ['#b8345a', '#2f7f6f', '#cf8426', '#5a4fa3', '#1f6aa5'], bottom: ['#efe9dd', '#e6d5bd', '#d9cfc2'] },
  neutral: { top: ['#6b7f6e', '#7d6a8a', '#8a6d52'], bottom: ['#2e3a4a', '#3b3b3b'] },
  partner: { top: ['#3D4B41'], bottom: ['#2b3a52'] },
};

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Revolve a side profile [radius, y] and squash it front-to-back: torsos, kurta, pelvis. */
function body(profile: Array<[number, number]>, depth: number): THREE.LatheGeometry {
  const g = new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), 28);
  g.scale(1, 1, depth);
  return g;
}

export function buildPerson(kind: PersonKind, seed: string): PersonModel {
  const disposables: Array<{ dispose: () => void }> = [];
  const track = <T extends { dispose: () => void }>(x: T) => (disposables.push(x), x);
  const h = hash(seed || kind);
  const pick = <T,>(a: T[], k: number) => a[(h >>> k) % a.length]!;
  const pal = PALETTE[kind];
  const skin = track(new THREE.MeshStandardMaterial({ color: pick(SKIN, 1), roughness: 0.62 }));
  const top = track(new THREE.MeshStandardMaterial({ color: pick(pal.top, 3), roughness: 0.85 }));
  const bottom = track(new THREE.MeshStandardMaterial({ color: pick(pal.bottom, 7), roughness: 0.9 }));
  const hair = track(new THREE.MeshStandardMaterial({ color: '#17110d', roughness: 0.55 }));
  const shoe = track(new THREE.MeshStandardMaterial({ color: kind === 'woman' ? '#8a5a35' : '#2a1d16', roughness: 0.6 }));
  const dark = track(new THREE.MeshStandardMaterial({ color: '#0c0b0a', roughness: 0.3 }));
  const white = track(new THREE.MeshStandardMaterial({ color: '#f3efe8', roughness: 0.4 }));

  const mesh = (geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D, x = 0, y = 0, z = 0) => {
    const m = new THREE.Mesh(track(geo), mat);
    m.position.set(x, y, z);
    parent.add(m);
    return m;
  };
  /** A limb segment hanging from its joint (local origin) down by `len`. */
  const segment = (parent: THREE.Object3D, len: number, r0: number, r1: number, mat: THREE.Material) => {
    const geo = new THREE.CylinderGeometry(r0, r1, len, 14, 1);
    mesh(geo, mat, parent, 0, -len / 2, 0);
    mesh(new THREE.SphereGeometry(r0, 14, 10), mat, parent); // rounded joint
  };

  const woman = kind === 'woman';
  const H = woman ? 0.84 : 0.9; // hip height
  const shoulderX = woman ? 0.17 : 0.2;
  const root = new THREE.Group();
  const hips = new THREE.Group();
  hips.position.y = H;
  root.add(hips);

  // Pelvis (trousers / leggings).
  mesh(body([[0.001, -0.13], [0.12, -0.125], [0.15, -0.06], [0.15, 0.04], [0.001, 0.05]], 0.7), bottom, hips);

  const torso = new THREE.Group();
  hips.add(torso);
  if (woman) {
    // Kurta: fitted at the chest, flaring to just below the knee.
    mesh(body([[0.001, -0.47], [0.24, -0.47], [0.2, -0.24], [0.16, -0.05], [0.135, 0.14], [0.15, 0.3], [0.155, 0.4], [0.14, 0.49], [0.11, 0.53], [0.05, 0.555], [0.001, 0.56]], 0.66), top, torso);
    // Dupatta draped over one shoulder.
    const dup = mesh(new THREE.BoxGeometry(0.1, 0.62, 0.012), track(new THREE.MeshStandardMaterial({ color: '#f0d9a8', roughness: 0.8, side: THREE.DoubleSide })), torso, -0.07, 0.24, 0.105);
    dup.rotation.z = -0.45;
  } else {
    // Shirt / t-shirt.
    mesh(body([[0.001, -0.02], [0.152, -0.02], [0.158, 0.08], [0.148, 0.2], [0.156, 0.32], [0.175, 0.43], [0.168, 0.5], [0.13, 0.55], [0.06, 0.575], [0.001, 0.58]], 0.64), top, torso);
    if (kind === 'partner') {
      // Delivery jacket: reflective band across the chest and a brand patch.
      const band = mesh(new THREE.TorusGeometry(0.163, 0.014, 6, 28), track(new THREE.MeshStandardMaterial({ color: '#e8eee6', roughness: 0.3, metalness: 0.4, emissive: new THREE.Color('#5d6a5f'), emissiveIntensity: 0.25 })), torso, 0, 0.36, 0);
      band.rotation.x = Math.PI / 2;
      band.scale.set(1.02, 0.66, 1);
      mesh(new THREE.BoxGeometry(0.07, 0.05, 0.005), track(new THREE.MeshStandardMaterial({ color: '#d9c27a', roughness: 0.5 })), torso, 0.07, 0.45, 0.106);
    } else if (kind === 'man') {
      // Collar and button placket.
      mesh(new THREE.TorusGeometry(0.06, 0.013, 6, 18), top, torso, 0, 0.565, 0.005).rotation.x = Math.PI / 2;
      mesh(new THREE.BoxGeometry(0.02, 0.5, 0.005), white, torso, 0, 0.3, 0.103);
    }
  }
  const neckY = woman ? 0.55 : 0.57;
  mesh(new THREE.CylinderGeometry(0.042, 0.048, 0.09, 12), skin, torso, 0, neckY + 0.03, 0);

  const head = new THREE.Group();
  head.position.set(0, neckY + 0.17, 0);
  torso.add(head);
  const skull = mesh(new THREE.SphereGeometry(0.1, 24, 18), skin, head);
  skull.scale.set(0.86, 1.08, 0.96);
  mesh(new THREE.SphereGeometry(0.022, 10, 8), skin, head, 0.086, 0, -0.005).scale.set(0.5, 1, 0.8); // ears
  mesh(new THREE.SphereGeometry(0.022, 10, 8), skin, head, -0.086, 0, -0.005).scale.set(0.5, 1, 0.8);
  const nose = mesh(new THREE.ConeGeometry(0.014, 0.035, 8), skin, head, 0, -0.005, 0.098);
  nose.rotation.x = Math.PI / 2;
  for (const x of [-0.033, 0.033]) {
    mesh(new THREE.SphereGeometry(0.011, 10, 8), white, head, x, 0.018, 0.084).scale.set(1.3, 0.8, 0.5);
    mesh(new THREE.SphereGeometry(0.0065, 8, 6), dark, head, x, 0.018, 0.09);
    mesh(new THREE.BoxGeometry(0.03, 0.006, 0.006), hair, head, x, 0.042, 0.088); // eyebrows
  }
  mesh(new THREE.BoxGeometry(0.032, 0.006, 0.006), track(new THREE.MeshStandardMaterial({ color: '#7a3d33', roughness: 0.5 })), head, 0, -0.05, 0.088); // mouth

  // Hair.
  const cap = mesh(new THREE.SphereGeometry(0.106, 24, 14, 0, Math.PI * 2, 0, woman ? 1.75 : kind === 'neutral' ? 1.55 : 1.2), hair, head, 0, 0.012, -0.008);
  cap.scale.set(0.9, 1.08, 1.0);
  cap.rotation.x = -0.42;
  if (woman) {
    // Centre parting and a long plait down the back.
    for (let i = 0; i < 9; i++) mesh(new THREE.SphereGeometry(0.03 - i * 0.0017, 10, 8), hair, head, 0, -0.08 - i * 0.045, -0.1 - Math.min(i, 2) * 0.012);
    mesh(new THREE.SphereGeometry(0.012, 8, 6), track(new THREE.MeshStandardMaterial({ color: '#c33b3b', roughness: 0.5 })), head, 0, -0.48, -0.12);
  } else if (kind === 'partner') {
    // Brand cap with a peak (the helmet stays on the scooter).
    const capMat = track(new THREE.MeshStandardMaterial({ color: '#3D4B41', roughness: 0.7 }));
    mesh(new THREE.SphereGeometry(0.112, 22, 10, 0, Math.PI * 2, 0, Math.PI / 2), capMat, head, 0, 0.02, -0.005).scale.set(0.92, 0.9, 1.02);
    const peak = mesh(new THREE.CylinderGeometry(0.095, 0.095, 0.01, 20, 1, false, 0, Math.PI), capMat, head, 0, 0.03, 0.06);
    peak.rotation.y = -Math.PI / 2;
    peak.scale.set(0.75, 1, 1); // local x points forward after the turn
  } else if (kind === 'man') {
    mesh(new THREE.SphereGeometry(0.104, 20, 10, 0, Math.PI * 2, 0, 0.5), hair, head, 0, 0.03, 0).scale.set(0.9, 1.25, 1.0); // a little volume on top
  }

  // Arms: shoulder → elbow → hand. Short sleeves for shirts, three-quarter for the kurta.
  const arm = (side: 1 | -1): Limb => {
    const upper = new THREE.Group();
    upper.position.set(side * shoulderX, woman ? 0.47 : 0.5, 0);
    torso.add(upper);
    const sleeve = mesh(new THREE.CylinderGeometry(0.056, 0.05, woman ? 0.27 : 0.15, 14), top, upper, 0, woman ? -0.135 : -0.075, 0);
    sleeve.scale.z = 0.95;
    segment(upper, 0.28, 0.043, 0.037, skin);
    const lower = new THREE.Group();
    lower.position.y = -0.28;
    upper.add(lower);
    segment(lower, 0.25, 0.037, 0.03, skin);
    if (woman) mesh(new THREE.CylinderGeometry(0.047, 0.044, 0.08, 14), top, lower, 0, -0.03, 0);
    const hand = mesh(new THREE.SphereGeometry(0.04, 12, 10), skin, lower, 0, -0.28, 0.005);
    hand.scale.set(0.75, 1.25, 0.55);
    if (woman && side === -1) mesh(new THREE.TorusGeometry(0.036, 0.006, 6, 16), track(new THREE.MeshStandardMaterial({ color: '#d7b24a', metalness: 0.9, roughness: 0.25 })), lower, 0, -0.23, 0).rotation.x = Math.PI / 2; // bangle
    return { upper, lower, end: hand };
  };

  // Legs: hip → knee → foot.
  const leg = (side: 1 | -1): Limb => {
    const upper = new THREE.Group();
    upper.position.set(side * 0.085, -0.04, 0);
    hips.add(upper);
    const thigh = (H - 0.06) * 0.5;
    const shin = H - 0.06 - thigh - 0.05;
    segment(upper, thigh, 0.072, 0.056, bottom);
    const lower = new THREE.Group();
    lower.position.y = -thigh;
    upper.add(lower);
    segment(lower, shin, 0.054, 0.04, bottom);
    const foot = mesh(new RoundedBoxGeometry(0.09, 0.055, 0.24, 2, 0.02), shoe, lower, 0, -shin - 0.03, 0.05);
    return { upper, lower, end: foot };
  };

  const model: PersonModel = {
    root,
    hips,
    torso,
    head,
    armL: arm(1),
    armR: arm(-1),
    legL: leg(1),
    legR: leg(-1),
    hipHeight: H,
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
  // Contact shadow under the feet.
  const sh = mesh(new THREE.PlaneGeometry(0.75, 0.75), track(new THREE.MeshBasicMaterial({ map: track(shadowTex(false)), transparent: true, opacity: 0.45, depthWrite: false })), root, 0, 0.06, 0);
  sh.rotation.x = -Math.PI / 2;
  return model;
}

/* ------------------------------------------------------------------------------------------ */
/* House                                                                                       */
/* ------------------------------------------------------------------------------------------ */

export interface HandoverPose {
  /** The rider sits on the scooter (false while the delivery partner is on foot). */
  riderSeated: boolean;
  /** Metres the scooter has moved on along the road as it leaves; Infinity once it has gone. */
  departed: number;
}

export interface HomeModel {
  root: THREE.Group;
  /**
   * Pose the doorstep scene `clock` seconds into the hand-over schedule (lib/handover.ts, on the
   * server's clock); null = the rider is not at the door. Returns what the rider layer must show.
   */
  update: (clock: number | null, flip: boolean) => HandoverPose;
  setName: (name: string) => void;
  setReceiver: (kind: ReceiverKind, seed: string) => void;
  /**
   * The rigged, motion-captured people (humans.ts) once loaded. They take over from the simple
   * built-in figures, which stay only as a stand-in while the models download or if they fail.
   */
  setActors: (partner: Human | null, customer: Human | null) => void;
  dispose: () => void;
}

export function buildHome(): HomeModel {
  const disposables: Array<{ dispose: () => void }> = [];
  const track = <T extends { dispose: () => void }>(x: T) => (disposables.push(x), x);
  const std = (p: THREE.MeshStandardMaterialParameters) => track(new THREE.MeshStandardMaterial(p));

  const plaster = std({ map: track(plasterTex('#efe4cf', 1)), roughness: 0.92 });
  const plasterAccent = std({ map: track(plasterTex('#cfd8cc', 2)), roughness: 0.9 });
  const compound = std({ map: track(plasterTex('#e8dcc4', 3)), roughness: 0.95 });
  const stone = std({ color: '#7f7b73', roughness: 0.85 });
  const granite = std({ color: '#8d918d', roughness: 0.45, metalness: 0.05 });
  const slab = std({ color: '#d8d1c3', roughness: 0.9 });
  const coping = std({ color: '#cfc5b3', roughness: 0.8 });
  const metal = std({ color: '#262a28', roughness: 0.45, metalness: 0.6 });
  const frame = std({ color: '#3a3330', roughness: 0.6 });
  const glass = std({ map: track(glassTex('#efe1c4')), roughness: 0.08, metalness: 0.35 });
  const glass2 = std({ map: track(glassTex('#c7d4cf')), roughness: 0.08, metalness: 0.35 });
  const door = std({ map: track(doorTex()), roughness: 0.55 });
  const brass = std({ color: '#c9a24a', metalness: 0.95, roughness: 0.25 });
  const interior = std({ color: '#4a3a2c', emissive: new THREE.Color('#ffcf8a'), emissiveIntensity: 0.22, roughness: 1 });
  const lamp = std({ color: '#fff6df', emissive: new THREE.Color('#ffd98a'), emissiveIntensity: 1.6, roughness: 0.2 });
  const bark = std({ color: '#5a4434', roughness: 0.95 });
  const leafA = std({ color: '#3f6b2f', roughness: 0.8 });
  const leafB = std({ color: '#557f37', roughness: 0.8 });
  const terracotta = std({ color: '#a4532f', roughness: 0.8 });
  const tank = std({ color: '#1d1f1e', roughness: 0.55 });
  const white = std({ color: '#f4f4f0', roughness: 0.5 });
  const paving = (() => {
    const t = track(pavingTex());
    t.repeat.set(3.2, 8);
    return std({ map: t, roughness: 0.85 });
  })();
  const grass = (() => {
    const t = track(grassTex());
    t.repeat.set(3, 4);
    return std({ map: t, roughness: 1 });
  })();
  const bricks = (() => {
    const t = track(brickTex());
    t.repeat.set(1, 5);
    return std({ map: t, roughness: 0.9 });
  })();

  // `root` is the rider's frame (origin on the road where the scooter stops); the plot, house and
  // yard sit in `lot`, set back from it. The people and the bag move in `root`.
  const root = new THREE.Group();
  const lot = new THREE.Group();
  lot.position.x = SETBACK;
  root.add(lot);
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material | THREE.Material[], parent: THREE.Object3D = lot) => {
    const m = new THREE.Mesh(track(geo), mat);
    parent.add(m);
    return m;
  };
  /** Axis-aligned box from min/max corners. */
  const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, mat: THREE.Material, parent: THREE.Object3D = lot) => {
    const m = add(new THREE.BoxGeometry(Math.abs(x1 - x0), y1 - y0, Math.abs(z1 - z0)), mat, parent);
    m.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    return m;
  };
  const flat = (w: number, d: number, mat: THREE.Material, x: number, y: number, z: number) => {
    const m = add(new THREE.PlaneGeometry(w, d), mat);
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, y, z);
    return m;
  };

  // Thin vertical bars (gate, railings, window grills) share one instanced mesh.
  const barMatrices: THREE.Matrix4[] = [];
  const bar = (x: number, y0: number, y1: number, z: number) =>
    barMatrices.push(new THREE.Matrix4().compose(new THREE.Vector3(x, (y0 + y1) / 2, z), new THREE.Quaternion(), new THREE.Vector3(1, y1 - y0, 1)));

  /* Ground: paved yard, lawn, driveway apron, soft shadows. */
  flat(Math.abs(FRONT - WALL_X) + 0.2, 10.2, paving, (FRONT + WALL_X) / 2, 0.02, 0);
  flat(3.0, 3.9, grass, -4.15, 0.035, 2.95);
  box(-5.72, -2.58, 0, 0.07, 0.95, 1.03, granite); // lawn kerb
  box(-5.72, -5.64, 0, 0.07, 0.95, 4.95, granite);
  flat(1.2, GATE_Z1 - GATE_Z0 + 0.4, std({ color: '#9b958a', roughness: 0.9 }), WALL_X + 0.55, 0.015, (GATE_Z0 + GATE_Z1) / 2);
  const houseShadow = flat(11.5, 11.2, track(new THREE.MeshBasicMaterial({ map: track(shadowTex(true)), transparent: true, opacity: 0.42, depthWrite: false })), (FRONT + BACK) / 2 + 1.6, 0.045, 1.0);
  houseShadow.renderOrder = 1;

  /* Plinth, ground floor, slab, first floor, roof. */
  box(BACK - 0.1, FRONT + 0.05, 0, PLINTH, -HALF_W - 0.1, HALF_W + 0.1, stone);
  box(BACK, FRONT - 0.6, PLINTH, GF_TOP, -HALF_W, HALF_W, plaster); // main mass, behind the door niche
  box(FRONT - 0.6, FRONT, PLINTH, GF_TOP, -HALF_W, DOOR_Z - DOOR_W / 2, plaster);
  box(FRONT - 0.6, FRONT, PLINTH, GF_TOP, DOOR_Z + DOOR_W / 2, HALF_W, plaster);
  box(FRONT - 0.6, FRONT, PLINTH + DOOR_H, GF_TOP, DOOR_Z - DOOR_W / 2, DOOR_Z + DOOR_W / 2, plaster);
  // Warm, dim hallway seen through the open door.
  const hall = add(new THREE.PlaneGeometry(DOOR_W, DOOR_H), interior);
  hall.position.set(FRONT - 0.595, PLINTH + DOOR_H / 2, DOOR_Z);
  hall.rotation.y = Math.PI / 2;
  // Door frame.
  box(FRONT - 0.02, FRONT + 0.05, PLINTH, PLINTH + DOOR_H + 0.08, DOOR_Z - DOOR_W / 2 - 0.08, DOOR_Z - DOOR_W / 2, frame);
  box(FRONT - 0.02, FRONT + 0.05, PLINTH, PLINTH + DOOR_H + 0.08, DOOR_Z + DOOR_W / 2, DOOR_Z + DOOR_W / 2 + 0.08, frame);
  box(FRONT - 0.02, FRONT + 0.05, PLINTH + DOOR_H, PLINTH + DOOR_H + 0.08, DOOR_Z - DOOR_W / 2 - 0.08, DOOR_Z + DOOR_W / 2 + 0.08, frame);
  // The door leaf swings out onto the porch around its hinge.
  const doorPivot = new THREE.Group();
  doorPivot.position.set(FRONT + 0.03, PLINTH, DOOR_Z - DOOR_W / 2);
  lot.add(doorPivot);
  const leaf = add(new THREE.BoxGeometry(0.05, DOOR_H, DOOR_W - 0.02), [door, door, door, door, door, door], doorPivot);
  leaf.position.set(0, DOOR_H / 2, DOOR_W / 2);
  const handle = add(new THREE.CylinderGeometry(0.012, 0.012, 0.18, 8), brass, doorPivot);
  handle.position.set(0.05, 1.0, DOOR_W - 0.12);
  // Steps up to the porch.
  box(-5.1, FRONT, 0, 0.15, DOOR_Z - 0.8, DOOR_Z + 0.8, granite);
  box(-5.4, FRONT, 0.15, 0.3, DOOR_Z - 0.8, DOOR_Z + 0.8, granite);
  box(-5.7, FRONT, 0.3, PLINTH, DOOR_Z - 0.8, DOOR_Z + 0.8, granite);
  // Porch lamp beside the door.
  box(FRONT + 0.01, FRONT + 0.09, 2.35, 2.6, DOOR_Z + 0.78, DOOR_Z + 0.9, lamp);

  // First-floor slab doubles as the balcony and the porch roof.
  box(BACK - 0.1, -5.0, GF_TOP, FF, -HALF_W - 0.12, HALF_W + 0.12, slab);
  box(BACK, FRONT, FF, ROOF, -HALF_W, HALF_W, plaster);
  box(FRONT, FRONT + 0.06, PLINTH, ROOF + 0.15, 2.9, HALF_W + 0.06, bricks); // brick cladding strip up both floors
  box(FRONT - 0.001, FRONT + 0.003, FF, ROOF, -HALF_W + 0.05, 2.9, plasterAccent); // first-floor accent paint
  box(BACK - 0.1, FRONT + 0.1, ROOF, ROOF + 0.15, -HALF_W - 0.1, HALF_W + 0.1, slab);
  // Parapet with coping.
  const PT = ROOF + 0.15;
  box(FRONT - 0.05, FRONT + 0.1, PT, PT + 0.85, -HALF_W - 0.1, HALF_W + 0.1, plaster);
  box(BACK - 0.1, BACK + 0.05, PT, PT + 0.85, -HALF_W - 0.1, HALF_W + 0.1, plaster);
  box(BACK - 0.1, FRONT + 0.1, PT, PT + 0.85, -HALF_W - 0.1, -HALF_W + 0.05, plaster);
  box(BACK - 0.1, FRONT + 0.1, PT, PT + 0.85, HALF_W - 0.05, HALF_W + 0.1, plaster);
  box(FRONT - 0.08, FRONT + 0.14, PT + 0.85, PT + 0.92, -HALF_W - 0.14, HALF_W + 0.14, coping);
  box(BACK - 0.14, BACK + 0.08, PT + 0.85, PT + 0.92, -HALF_W - 0.14, HALF_W + 0.14, coping);
  box(BACK - 0.14, FRONT + 0.14, PT + 0.85, PT + 0.92, -HALF_W - 0.14, -HALF_W + 0.08, coping);
  box(BACK - 0.14, FRONT + 0.14, PT + 0.85, PT + 0.92, HALF_W - 0.08, HALF_W + 0.14, coping);
  // Stair room on the terrace with the water tank on top.
  box(-13.8, -10.8, PT, PT + 2.4, -HALF_W + 0.1, -1.6, plaster);
  box(-13.9, -10.7, PT + 2.4, PT + 2.5, -HALF_W, -1.5, slab);
  box(-10.79, -10.76, PT, PT + 2.0, -3.4, -2.6, std({ color: '#3f5a4d', roughness: 0.6 }));
  const tankGroup = new THREE.Group();
  tankGroup.position.set(-12.4, PT + 2.5, -2.9);
  lot.add(tankGroup);
  add(new THREE.CylinderGeometry(0.55, 0.55, 1.1, 28), tank, tankGroup).position.y = 0.55;
  for (const y of [0.25, 0.55, 0.85]) {
    const rib = add(new THREE.TorusGeometry(0.556, 0.022, 6, 32), tank, tankGroup);
    rib.position.y = y;
    rib.rotation.x = Math.PI / 2;
  }
  add(new THREE.CylinderGeometry(0.22, 0.24, 0.07, 20), tank, tankGroup).position.y = 1.13;
  // Rain-water downpipe and an AC unit on the side wall.
  add(new THREE.CylinderGeometry(0.045, 0.045, PT + 0.8, 10), std({ color: '#8f8f88', roughness: 0.6 })).position.set(FRONT - 0.1, (PT + 0.8) / 2, -HALF_W - 0.06);
  box(-11.6, -10.6, 4.4, 5.05, HALF_W, HALF_W + 0.28, white);
  for (let i = 0; i < 6; i++) box(-11.5 + i * 0.15, -11.45 + i * 0.15, 4.5, 4.95, HALF_W + 0.281, HALF_W + 0.29, metal);

  /* Balcony railing. */
  const RX = -5.07;
  box(RX - 0.03, RX + 0.03, FF + 0.95, FF + 1.0, -HALF_W - 0.1, HALF_W + 0.1, metal);
  box(RX - 0.02, RX + 0.02, FF + 0.08, FF + 0.12, -HALF_W - 0.1, HALF_W + 0.1, metal);
  for (const z of [-HALF_W - 0.08, HALF_W + 0.08]) box(FRONT, RX, FF + 0.95, FF + 1.0, z - 0.025, z + 0.025, metal);
  for (let z = -HALF_W; z <= HALF_W + 0.001; z += 0.12) bar(RX, FF + 0.12, FF + 0.95, z);
  // Potted plants on the balcony.
  for (const z of [-3.6, 3.3]) {
    add(new THREE.CylinderGeometry(0.16, 0.12, 0.3, 16), terracotta).position.set(-5.35, FF + 0.15, z);
    const b = add(new THREE.IcosahedronGeometry(0.24, 1), leafB);
    b.position.set(-5.35, FF + 0.48, z);
    b.scale.set(1, 0.85, 1);
  }

  /* Windows: built facing local +Z on a wall, then turned to face outwards. */
  function windowAt(x: number, y: number, z: number, faceRot: number, w: number, h: number, alt = false, grill = true) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = faceRot;
    lot.add(g);
    const gl = add(new THREE.PlaneGeometry(w, h), alt ? glass2 : glass, g);
    gl.position.set(0, h / 2, 0.012);
    const t = 0.07;
    box(-w / 2 - t, w / 2 + t, h, h + t, 0, 0.09, frame, g);
    box(-w / 2 - t, w / 2 + t, -t, 0, 0, 0.09, frame, g);
    box(-w / 2 - t, -w / 2, 0, h, 0, 0.09, frame, g);
    box(w / 2, w / 2 + t, 0, h, 0, 0.09, frame, g);
    box(-0.025, 0.025, 0, h, 0.01, 0.07, frame, g); // mullion
    box(-w / 2 - 0.12, w / 2 + 0.12, -t - 0.05, -t, 0, 0.18, granite, g); // sill
    box(-w / 2 - 0.25, w / 2 + 0.25, h + 0.22, h + 0.3, 0, 0.5, slab, g); // sunshade (chajja)
    if (grill) {
      g.updateMatrix();
      for (let bx = -w / 2 + 0.1; bx < w / 2 - 0.05; bx += 0.13) {
        const p = new THREE.Vector3(bx, 0, 0.13).applyMatrix4(g.matrix);
        bar(p.x, y, y + h, p.z);
      }
    }
  }
  const faceX = Math.PI / 2; // local +Z → world +X
  windowAt(FRONT, PLINTH + 0.95, 1.4, faceX, 1.9, 1.45);
  windowAt(FRONT, FF + 0.9, 1.55, faceX, 1.5, 1.35, true);
  // French door onto the balcony.
  windowAt(FRONT, FF + 0.02, -1.9, faceX, 1.6, 2.15, false, false);
  windowAt(-9.6, PLINTH + 1.0, HALF_W, 0, 1.2, 1.3, true);
  windowAt(-9.6, FF + 0.9, HALF_W, 0, 1.2, 1.3);
  windowAt(-12.6, FF + 0.9, HALF_W, 0, 1.0, 1.3, true);
  windowAt(-11.0, PLINTH + 1.0, -HALF_W, Math.PI, 1.2, 1.3);
  windowAt(-8.6, FF + 0.9, -HALF_W, Math.PI, 1.2, 1.3, true);

  /* Compound wall, pillars, gate. */
  const WH = 1.35;
  box(WALL_X - 0.1, WALL_X + 0.1, 0, WH, -5.2, GATE_Z0 - 0.4, compound);
  box(WALL_X - 0.1, WALL_X + 0.1, 0, WH, GATE_Z1 + 0.4, 5.2, compound);
  box(WALL_X - 0.14, WALL_X + 0.14, WH, WH + 0.07, -5.24, GATE_Z0 - 0.4, coping);
  box(WALL_X - 0.14, WALL_X + 0.14, WH, WH + 0.07, GATE_Z1 + 0.4, 5.24, coping);
  for (const z of [-5.2, 5.2]) {
    box(BACK - 0.6, WALL_X + 0.1, 0, WH, z - 0.1, z + 0.1, compound);
    box(BACK - 0.6, WALL_X + 0.14, WH, WH + 0.07, z - 0.14, z + 0.14, coping);
  }
  box(BACK - 0.7, BACK - 0.5, 0, WH, -5.2, 5.2, compound);
  for (const zc of [GATE_Z0 - 0.2, GATE_Z1 + 0.2]) {
    box(WALL_X - 0.2, WALL_X + 0.2, 0, 1.75, zc - 0.2, zc + 0.2, plasterAccent);
    box(WALL_X - 0.25, WALL_X + 0.25, 1.75, 1.83, zc - 0.25, zc + 0.25, coping);
    const globe = add(new THREE.SphereGeometry(0.12, 16, 12), lamp);
    globe.position.set(WALL_X, 1.98, zc);
  }
  const plateTex = track(canvasTexture(256, 96, (g) => drawPlate(g, 'HOME')));
  const plate = add(new THREE.PlaneGeometry(0.36, 0.135), std({ map: plateTex, metalness: 0.6, roughness: 0.35 }));
  plate.position.set(WALL_X + 0.205, 1.2, GATE_Z0 - 0.2);
  plate.rotation.y = Math.PI / 2;
  // Two gate leaves, swung open into the yard.
  const leafW = (GATE_Z1 - GATE_Z0) / 2;
  const gate = (hingeZ: number, dir: 1 | -1, open: number) => {
    const p = new THREE.Group();
    p.position.set(WALL_X, 0.08, hingeZ);
    p.rotation.y = -dir * open;
    lot.add(p);
    const z0 = 0;
    const z1 = dir * leafW;
    box(-0.025, 0.025, 0, 0.05, Math.min(z0, z1), Math.max(z0, z1), metal, p);
    box(-0.025, 0.025, 1.17, 1.22, Math.min(z0, z1), Math.max(z0, z1), metal, p);
    box(-0.025, 0.025, 0.58, 0.62, Math.min(z0, z1), Math.max(z0, z1), metal, p);
    box(-0.025, 0.025, 0, 1.22, z1 - dir * 0.05 - 0.0, z1 + 0.0, metal, p);
    p.updateMatrix();
    for (let s = 0.12; s < leafW - 0.04; s += 0.11) {
      const q = new THREE.Vector3(0, 0, dir * s).applyMatrix4(p.matrix);
      bar(q.x, 0.08, 1.3, q.z);
    }
  };
  gate(GATE_Z0, 1, 1.35);
  gate(GATE_Z1, -1, 1.35);

  /* Tree on the lawn and pots by the steps. */
  const tree = new THREE.Group();
  tree.position.set(-3.9, 0, 3.3);
  lot.add(tree);
  add(new THREE.CylinderGeometry(0.09, 0.16, 2.6, 10), bark, tree).position.y = 1.3;
  const tr = rng(77);
  for (let i = 0; i < 9; i++) {
    // Weld the faces first so the canopy shades smoothly, then make it lumpy.
    const ico = new THREE.IcosahedronGeometry(0.75 + tr() * 0.45, 3);
    ico.deleteAttribute('normal');
    ico.deleteAttribute('uv');
    const geo = mergeVertices(ico);
    ico.dispose();
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let v = 0; v < pos.count; v++) {
      const k = 0.88 + tr() * 0.24;
      pos.setXYZ(v, pos.getX(v) * k, pos.getY(v) * k, pos.getZ(v) * k);
    }
    geo.computeVertexNormals();
    const a = (i / 9) * Math.PI * 2;
    const blob = add(geo, i % 2 ? leafA : leafB, tree);
    blob.position.set(Math.cos(a) * (i < 6 ? 0.75 : 0.2), 2.75 + (i < 6 ? tr() * 0.5 : 0.9), Math.sin(a) * (i < 6 ? 0.75 : 0.2));
  }
  const treeShadow = flat(3.6, 3.6, track(new THREE.MeshBasicMaterial({ map: track(shadowTex(false)), transparent: true, opacity: 0.38, depthWrite: false })), -3.9 + 0.9, 0.05, 3.3 + 0.6);
  treeShadow.renderOrder = 1;
  for (const z of [DOOR_Z - 1.15, DOOR_Z + 1.15]) {
    add(new THREE.CylinderGeometry(0.2, 0.14, 0.42, 18), terracotta).position.set(-5.55, 0.21, z);
    const b = add(new THREE.IcosahedronGeometry(0.3, 1), leafA);
    b.position.set(-5.55, 0.66, z);
  }

  // All bars at once.
  const barMesh = new THREE.InstancedMesh(track(new THREE.BoxGeometry(0.018, 1, 0.018)), metal, barMatrices.length);
  barMatrices.forEach((m, i) => barMesh.setMatrixAt(i, m));
  barMesh.instanceMatrix.needsUpdate = true;
  lot.add(barMesh);

  /* Delivery bag. Origin at its base. */
  const bag = new THREE.Group();
  const kraft = std({ color: '#b98b58', roughness: 0.9 });
  const printed = std({ map: track(bagTex()), roughness: 0.85 });
  const bagBody = add(new THREE.BoxGeometry(0.3, 0.3, 0.17), [kraft, kraft, kraft, kraft, printed, printed], bag);
  bagBody.position.y = 0.15;
  for (const z of [-0.06, 0.06]) {
    const hd = add(new THREE.TorusGeometry(0.06, 0.007, 6, 16, Math.PI), std({ color: '#e8dcc6', roughness: 0.8 }), bag);
    hd.position.set(0, 0.3, z);
  }
  bag.visible = false;
  root.add(bag);

  /*
   * The hand-over, timed to the server's phase schedule (lib/handover.ts, 36 s):
   *   parking 0–3          scooter stops; the partner gets off and takes the bag out of the box
   *   walking_to_door 3–10 partner walks through the gate to the steps and waits
   *   door_opening 10–12   the door opens
   *   customer_coming_out 12–17   the customer comes out of the house onto the porch
   *   handing_over 17–22   the partner holds the bag out; it passes into the customer's hands
   *   customer_going_in 22–27     the customer goes back inside; the partner walks back
   *   door_closing 27–29   the door closes
   *   rider_leaving 29–36  the partner gets back on and the scooter rides away
   */
  const K = {
    dismount: 1.8,
    pick0: 2.0,
    pick1: 2.8,
    walk0: 3.1,
    walk1: 9.3,
    door0: 10.2,
    door1: 11.7,
    out0: 12.3,
    out1: 14.9,
    offer0: 17.0,
    offer1: 17.8,
    reach0: 17.3,
    reach1: 18.1,
    pass0: 18.3,
    pass1: 19.3,
    in0: 22.4,
    in1: 25.0,
    back0: 22.6,
    back1: 28.6,
    shut0: 27.1,
    shut1: 28.8,
    mount: 29.0,
    leave0: 30.0,
    end: 36,
  };

  // Where in the motion-captured clips the reach and the offer happen, and how fast to play them
  // (tuned against the scene's timing; see humans.ts).
  const TAKE_AT = 0.6;
  const TAKE_RATE = 1.4;
  const OFFER_AT = 0.4;
  const OFFER_RATE = 1;

  let customer: PersonModel | null = null;
  const setReceiver = (kind: ReceiverKind, seed: string) => {
    if (customer) {
      root.remove(customer.root);
      customer.dispose();
    }
    customer = buildPerson(kind, seed);
    customer.root.visible = false;
    root.add(customer.root);
  };
  setReceiver('neutral', '');
  const partner = buildPerson('partner', 'rider');
  partner.root.visible = false;
  root.add(partner.root);

  let realPartner: Human | null = null;
  let realCustomer: Human | null = null;
  const setActors = (p: Human | null, c: Human | null) => {
    for (const old of [realPartner, realCustomer]) if (old && old !== p && old !== c) root.remove(old.root);
    realPartner = p;
    realCustomer = c;
    for (const h of [p, c]) {
      if (!h) continue;
      h.root.visible = false;
      root.add(h.root);
    }
  };

  // Positions in `root` (the rider's frame). X() moves a plot coordinate out of `lot`.
  const X = (lotX: number) => lotX + SETBACK;
  const groundAt = (x: number) => groundY(x - SETBACK);
  const GATE_MID = (GATE_Z0 + GATE_Z1) / 2;
  // The partner waits at the foot of the steps, to the side the door does not swing to.
  const PARTNER_DOOR = new THREE.Vector3(X(-5.0), 0, DOOR_Z + 0.2);
  // The customer comes from the hallway onto the top step.
  const CUSTOMER_IN = new THREE.Vector3(X(FRONT - 1.4), 0, DOOR_Z);
  const CUSTOMER_OUT = new THREE.Vector3(X(-5.72), 0, DOOR_Z + 0.12);
  const customerPath = new THREE.LineCurve3(CUSTOMER_IN, CUSTOMER_OUT);
  const customerLen = customerPath.getLength();

  // Scooter forward along z in this frame: −Z normally, +Z when the scene is turned for a pin on the right.
  const fwdZ = (flip: boolean) => (flip ? 1 : -1);
  const partnerPathFor = (flip: boolean) => {
    const back = -fwdZ(flip);
    return new THREE.CatmullRomCurve3(
      [
        new THREE.Vector3(-0.62, 0, back * 0.66), // beside the delivery box, kerb side
        new THREE.Vector3(-1.9, 0, (back * 0.66 + GATE_MID) / 2),
        new THREE.Vector3(X(WALL_X) + 0.5, 0, GATE_MID),
        new THREE.Vector3(X(WALL_X) - 0.9, 0, GATE_MID - 0.15),
        new THREE.Vector3(X(-4.35), 0, DOOR_Z + 0.22),
        PARTNER_DOOR.clone(),
      ],
      false,
      'centripetal',
    );
  };
  let partnerPath = partnerPathFor(false);
  let pathFlip = false;
  let partnerLen = partnerPath.getLength();

  const ease = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
  const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
  const span = (c: number, a: number, b: number) => clamp01((c - a) / (b - a));
  /** Walking progress with a gentle start and stop (half linear, half eased, so the pace stays even). */
  const stroll = (c: number, a: number, b: number) => {
    const x = span(c, a, b);
    return 0.5 * x + 0.5 * ease(x);
  };
  /** 0..1 how much the legs are stepping: ramps in and out over the first and last 0.4 s of a walk. */
  const stepping = (c: number, a: number, b: number) => (c <= a || c >= b ? 0 : Math.min(1, (c - a) / 0.4, (b - c) / 0.4));
  const angleTo = (a: number, b: number, t: number) => a + ((((b - a) % (Math.PI * 2)) + Math.PI * 3) % (Math.PI * 2) - Math.PI) * t;
  const yawTowards = (from: THREE.Vector3, to: THREE.Vector3) => Math.atan2(to.x - from.x, to.z - from.z);

  type ArmPose = { sh: number; el: number; in: number };
  const RECEIVE: ArmPose = { sh: -0.95, el: -0.62, in: 0.16 };
  const CARRY: ArmPose = { sh: -0.38, el: -1.18, in: 0.2 };
  const OFFER: ArmPose = { sh: -1.12, el: -0.32, in: 0.14 };
  const mixPose = (a: ArmPose, b: ArmPose, k: number): ArmPose => ({ sh: a.sh + (b.sh - a.sh) * k, el: a.el + (b.el - a.el) * k, in: a.in + (b.in - a.in) * k });

  /** Walk cycle for the legs and body; the arms swing naturally, blended (by `b`) into a held pose. */
  function poseLimbs(p: PersonModel, phase: number, walking: number, target: ArmPose | null, b: number) {
    const s = Math.sin(phase);
    const c = Math.cos(phase);
    p.legL.upper.rotation.x = -0.42 * s * walking;
    p.legR.upper.rotation.x = 0.42 * s * walking;
    p.legL.lower.rotation.x = 0.7 * Math.max(0, c) * walking;
    p.legR.lower.rotation.x = 0.7 * Math.max(0, -c) * walking;
    p.legL.end.rotation.x = -0.25 * Math.max(0, -s) * walking;
    p.legR.end.rotation.x = -0.25 * Math.max(0, s) * walking;
    p.hips.position.y = p.hipHeight - walking * (0.018 - 0.018 * Math.cos(2 * phase));
    p.hips.rotation.y = -0.07 * s * walking;
    p.torso.rotation.y = 0.12 * s * walking;
    p.torso.rotation.x = 0.04 * walking;
    const swingL = 0.38 * s * walking;
    if (!target) {
      target = RECEIVE;
      b = 0;
    }
    p.armL.upper.rotation.x = swingL * (1 - b) + target.sh * b;
    p.armR.upper.rotation.x = -swingL * (1 - b) + target.sh * b;
    p.armL.upper.rotation.z = 0.06 * (1 - b) - target.in * b;
    p.armR.upper.rotation.z = -0.06 * (1 - b) + target.in * b;
    p.armL.lower.rotation.x = -0.2 - 0.15 * Math.max(0, -s) * walking * (1 - b) + (target.el + 0.2) * b;
    p.armR.lower.rotation.x = -0.2 - 0.15 * Math.max(0, s) * walking * (1 - b) + (target.el + 0.2) * b;
  }

  const tmpA = new THREE.Vector3();
  const tmpB = new THREE.Vector3();
  /** Where a person holds the bag (between the hands, bag hanging below), in `root` coordinates. */
  function heldAt(p: PersonModel, out: THREE.Vector3) {
    root.updateMatrixWorld(true);
    p.armL.end.getWorldPosition(tmpA);
    p.armR.end.getWorldPosition(tmpB);
    out.addVectors(tmpA, tmpB).multiplyScalar(0.5);
    root.worldToLocal(out);
    out.y -= 0.15;
    return out;
  }

  const boxTop = new THREE.Vector3();
  const fromP = new THREE.Vector3();
  const toC = new THREE.Vector3();
  const SEATED: HandoverPose = { riderSeated: true, departed: 0 };

  function hideAll() {
    doorPivot.rotation.y = 0;
    partner.root.visible = false;
    if (customer) customer.root.visible = false;
    if (realPartner) realPartner.root.visible = false;
    if (realCustomer) realCustomer.root.visible = false;
    bag.visible = false;
  }

  function update(clock: number | null, flip: boolean): HandoverPose {
    if (flip !== pathFlip) {
      partnerPath = partnerPathFor(flip);
      pathFlip = flip;
      partnerLen = partnerPath.getLength();
    }
    const c = clock;
    if (c === null || c < 0) {
      hideAll();
      return SEATED;
    }
    if (c >= K.end) {
      hideAll();
      return { riderSeated: true, departed: Infinity };
    }
    const cu = customer!;
    const pa = partner;
    // Top of the delivery box on the scooter's rack, in this frame.
    boxTop.set(0, 1.42, -fwdZ(flip) * 0.76);

    // Door: opens for the customer, closes once they are back in.
    doorPivot.rotation.y = 1.5 * ease(span(c, K.door0, K.door1)) * (1 - ease(span(c, K.shut0, K.shut1)));

    /* Delivery partner: off the scooter, to the door, back. */
    pa.root.visible = c >= K.dismount && c < K.mount;
    const goingBack = c >= K.back0;
    const u = goingBack ? 1 - stroll(c, K.back0, K.back1) : stroll(c, K.walk0, K.walk1);
    const pt = partnerPath.getPointAt(u);
    const tan = partnerPath.getTangentAt(Math.min(0.999, Math.max(0.001, u)));
    pa.root.position.set(pt.x, groundAt(pt.x), pt.z);
    const walkOut = stepping(c, K.walk0, K.walk1);
    const walkBack = stepping(c, K.back0, K.back1);
    const paPhase = ((goingBack ? (2 - u) * partnerLen : u * partnerLen) / 0.68) * Math.PI;
    const alongOut = Math.atan2(tan.x, tan.z);
    const alongBack = Math.atan2(-tan.x, -tan.z);
    const faceBox = yawTowards(pa.root.position, boxTop);
    const faceDoor = -Math.PI / 2; // towards −x, the house
    if (c < K.walk0) pa.root.rotation.y = angleTo(faceBox, alongOut, ease(span(c, K.pick1, K.walk0 + 0.3)));
    else if (c < K.walk1) pa.root.rotation.y = alongOut;
    else if (c < K.back0) pa.root.rotation.y = angleTo(alongOut, faceDoor, ease(span(c, K.walk1 - 0.2, K.walk1 + 0.5)));
    else pa.root.rotation.y = angleTo(faceDoor, alongBack, ease(span(c, K.back0, K.back0 + 0.45)));
    // Arms: reach into the box, carry the bag to the door, hold it out, then walk back empty-handed.
    if (c < K.walk0) poseLimbs(pa, 0, 0, mixPose(RECEIVE, CARRY, ease(span(c, K.pick0 + 0.3, K.pick1 + 0.1))), ease(span(c, K.dismount, K.pick0 + 0.2)));
    else if (c < K.offer0) poseLimbs(pa, paPhase, walkOut, CARRY, 1);
    else if (c < K.back0) {
      const offer = ease(span(c, K.offer0, K.offer1));
      const release = ease(span(c, K.pass1 + 0.2, K.pass1 + 0.9));
      poseLimbs(pa, 0, 0, mixPose(CARRY, OFFER, offer), 1 - release);
    } else poseLimbs(pa, paPhase, walkBack, null, 0);
    // A nod of thanks after the hand-over.
    pa.head.rotation.x = 0.18 * Math.sin(Math.PI * span(c, K.pass1 + 0.6, K.pass1 + 1.3));

    /* Customer: out of the door, takes the bag, back inside. */
    cu.root.visible = c >= K.out0 - 0.05 && c < K.in1;
    const goingIn = c >= K.in0;
    const v = goingIn ? 1 - stroll(c, K.in0, K.in1) : stroll(c, K.out0, K.out1);
    const cp = customerPath.getPointAt(v);
    cu.root.position.set(cp.x, groundAt(cp.x), cp.z);
    const cuPhase = ((goingIn ? (2 - v) * customerLen : v * customerLen) / 0.62) * Math.PI;
    const facePartner = yawTowards(cu.root.position, PARTNER_DOOR);
    const outYaw = yawTowards(CUSTOMER_IN, CUSTOMER_OUT);
    const inYaw = outYaw + Math.PI;
    if (c < K.out1 - 0.3) cu.root.rotation.y = outYaw;
    else if (c < K.in0) cu.root.rotation.y = angleTo(outYaw, facePartner, ease(span(c, K.out1 - 0.3, K.out1 + 0.4)));
    else cu.root.rotation.y = angleTo(facePartner, inYaw, ease(span(c, K.in0, K.in0 + 0.5)));
    if (c < K.reach0) poseLimbs(cu, cuPhase, stepping(c, K.out0, K.out1), null, 0);
    else if (c < K.in0) {
      const reach = ease(span(c, K.reach0, K.reach1));
      const toCarry = ease(span(c, K.pass1 + 0.2, K.pass1 + 0.9));
      poseLimbs(cu, 0, 0, mixPose(RECEIVE, CARRY, toCarry), reach);
    } else poseLimbs(cu, cuPhase, stepping(c, K.in0, K.in1), CARRY, 1);
    cu.head.rotation.x = 0.2 * Math.sin(Math.PI * span(c, K.pass1 + 0.3, K.pass1 + 1.0));

    /* Rigged people: same place and heading as the figures above, posed from motion-captured clips. */
    const rp = realPartner;
    const rc = realCustomer;
    if (rp) {
      rp.root.visible = pa.root.visible;
      pa.root.visible = false;
      rp.root.position.copy(pa.root.position);
      rp.root.rotation.y = pa.root.rotation.y;
      const metres = goingBack ? (2 - u) * partnerLen : u * partnerLen;
      const layers: Layer[] = [];
      if (c < K.walk0) {
        // Off the scooter, a reach into the box for the bag.
        const take = ease(span(c, K.pick0 - 0.3, K.pick0)) * (1 - ease(span(c, K.pick1 + 0.1, K.walk0)));
        layers.push({ clip: 'documents_take', time: TAKE_AT + (c - K.pick0) * TAKE_RATE, weight: take }, { clip: 'idle_neutral', time: c, weight: 1 - take });
      } else if (c < K.walk1 + 0.4) {
        const w = walkOut;
        layers.push({ clip: 'walk_neutral', time: rp.walkTime('walk_neutral', metres), weight: w }, { clip: 'hold_bag_idle', time: c, weight: 1 - w });
      } else if (c < K.back0) {
        const offer = ease(span(c, K.offer0 - 0.4, K.offer0 + 0.3)) * (1 - ease(span(c, K.pass1 + 0.3, K.pass1 + 1.2)));
        layers.push({ clip: 'gestic_presentation_right', time: OFFER_AT + (c - K.offer0) * OFFER_RATE, weight: offer }, { clip: c < K.pass1 ? 'hold_bag_idle' : 'idle_neutral', time: c, weight: 1 - offer });
      } else {
        const w = walkBack;
        layers.push({ clip: 'walk_neutral', time: rp.walkTime('walk_neutral', metres), weight: w }, { clip: 'idle_neutral', time: c, weight: 1 - w });
      }
      rp.pose(layers);
    }
    if (rc) {
      rc.root.visible = cu.root.visible;
      cu.root.visible = false;
      rc.root.position.copy(cu.root.position);
      rc.root.rotation.y = cu.root.rotation.y;
      const metres = goingIn ? (2 - v) * customerLen : v * customerLen;
      const layers: Layer[] = [];
      if (c < K.reach0 - 0.4) {
        const w = stepping(c, K.out0, K.out1);
        layers.push({ clip: 'walk_neutral', time: rc.walkTime('walk_neutral', metres), weight: w }, { clip: 'idle_neutral', time: c, weight: 1 - w });
      } else if (c < K.in0) {
        const take = ease(span(c, K.reach0 - 0.4, K.reach0 + 0.2)) * (1 - ease(span(c, K.pass1 + 0.4, K.pass1 + 1.3)));
        layers.push({ clip: 'documents_take', time: TAKE_AT + (c - K.reach0) * TAKE_RATE, weight: take }, { clip: 'hold_bag_idle', time: c, weight: 1 - take });
      } else {
        const w = stepping(c, K.in0, K.in1);
        layers.push({ clip: 'walk_neutral', time: rc.walkTime('walk_neutral', metres), weight: w }, { clip: 'hold_bag_idle', time: c, weight: 1 - w });
      }
      rc.pose(layers);
    }
    const holdAt = (who: 'pa' | 'cu', out: THREE.Vector3) => {
      const h = who === 'pa' ? rp : rc;
      if (!h) return heldAt(who === 'pa' ? pa : cu, out);
      // The bag hangs from the right hand by its handles.
      root.updateMatrixWorld(true);
      h.handR.getWorldPosition(out);
      root.worldToLocal(out);
      out.y -= 0.24;
      return out;
    };
    const shownPa = rp ? rp.root.visible : pa.root.visible;
    const shownCu = rc ? rc.root.visible : cu.root.visible;

    /* The bag: out of the box into the partner's hands, carried to the door, passed over, taken in. */
    if (c < K.pick0) bag.visible = false;
    else {
      bag.visible = c < K.pass1 ? shownPa : shownCu;
      if (c < K.pass0) {
        holdAt('pa', fromP);
        const k = ease(span(c, K.pick0, K.pick1));
        if (k < 1) {
          bag.position.lerpVectors(boxTop, fromP, k);
          bag.position.y += Math.sin(Math.PI * k) * 0.25;
        } else bag.position.copy(fromP);
        bag.rotation.y = pa.root.rotation.y;
      } else if (c < K.pass1) {
        holdAt('pa', fromP);
        holdAt('cu', toC);
        bag.position.lerpVectors(fromP, toC, ease(span(c, K.pass0, K.pass1)));
        bag.rotation.y = angleTo(pa.root.rotation.y, cu.root.rotation.y, ease(span(c, K.pass0, K.pass1)));
      } else {
        bag.position.copy(holdAt('cu', toC));
        bag.rotation.y = cu.root.rotation.y;
      }
    }

    // The scooter pulls away: steady acceleration, about 30 m by the end of the schedule.
    const t = Math.max(0, c - K.leave0);
    return { riderSeated: !shownPa, departed: (30 / ((K.end - K.leave0) ** 2)) * t * t };
  }

  return {
    root,
    update,
    setName: (name: string) => {
      const c = plateTex.image as HTMLCanvasElement;
      drawPlate(c.getContext('2d')!, name || 'HOME');
      plateTex.needsUpdate = true;
    },
    setReceiver,
    setActors,
    dispose: () => {
      customer?.dispose();
      partner.dispose();
      disposables.forEach((d) => d.dispose());
    },
  };
}
