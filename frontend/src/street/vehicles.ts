/**
 * Procedural Indian street vehicles: scooter and motorcycle (each with a rider) and an auto-rickshaw.
 * No free (CC0) models of these exist, so they are built here from simple shapes: original geometry,
 * no licence questions. Each faces +Z, wheels are meshes named "wheel" spinning about X, and tintable
 * panels are named "body" (traffic.ts gives each vehicle its own colour).
 *
 * Geometry and materials are built once per kind and shared by every vehicle of that kind.
 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeStaticMeshes } from './mergeStatic';

export type ProcKind = 'proc-scooter' | 'proc-motorcycle' | 'proc-auto';

const mat = (color: number, roughness = 0.6, metalness = 0) => new THREE.MeshStandardMaterial({ color, roughness, metalness });
const M = {
  tyre: mat(0x1b1b1b, 0.9),
  rim: mat(0x9aa0a6, 0.35, 0.6),
  dark: mat(0x26262a, 0.7),
  chrome: mat(0xc9ccd1, 0.25, 0.9),
  seat: mat(0x2a1f1a, 0.65),
  glass: new THREE.MeshStandardMaterial({ color: 0x9fb7c4, roughness: 0.1, metalness: 0.2, transparent: true, opacity: 0.45 }),
  skin: mat(0x8d5a3c, 0.8),
  pants: mat(0x2f3440, 0.85),
  lamp: new THREE.MeshStandardMaterial({ color: 0xfff6d8, emissive: 0xfff2c0, emissiveIntensity: 0.6 }),
  autoGreen: mat(0x1f7a3a, 0.55),
  autoYellow: mat(0xf2c230, 0.5),
  canopy: mat(0x141414, 0.85),
};

const wheelGeo = (r: number, w: number) => {
  const g = new THREE.CylinderGeometry(r, r, w, 18);
  g.rotateZ(Math.PI / 2); // axis along X, so rotation.x spins it
  return g;
};
const hubGeo = (r: number, w: number) => {
  const g = new THREE.CylinderGeometry(r * 0.55, r * 0.55, w * 1.08, 12);
  g.rotateZ(Math.PI / 2);
  return g;
};

function part(parent: THREE.Object3D, geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, name = '') {
  const mesh = new THREE.Mesh(geo, m);
  mesh.position.set(x, y, z);
  mesh.rotation.set(rx, ry, rz);
  mesh.castShadow = true;
  if (name) mesh.name = name;
  parent.add(mesh);
  return mesh;
}

function wheel(parent: THREE.Object3D, r: number, w: number, x: number, z: number) {
  const g = new THREE.Group();
  g.name = 'wheel';
  g.position.set(x, r, z);
  part(g, wheelGeo(r, w), M.tyre, 0, 0, 0);
  part(g, hubGeo(r, w), M.rim, 0, 0, 0);
  parent.add(g);
}

/** A seated rider for a two-wheeler: torso leaning forward, hands on the bars, helmet on. */
function riderFigure(parent: THREE.Object3D, seatY: number, seatZ: number, barZ: number, lean: number) {
  const shirt = new THREE.MeshStandardMaterial({ color: 0x3d6fb5, roughness: 0.8 });
  shirt.name = 'shirt';
  const helmet = new THREE.MeshStandardMaterial({ color: 0xd8d8d8, roughness: 0.35, metalness: 0.1 });
  helmet.name = 'helmet';
  const torso = new THREE.Group();
  torso.position.set(0, seatY + 0.05, seatZ);
  torso.rotation.x = lean;
  parent.add(torso);
  part(torso, new THREE.CapsuleGeometry(0.17, 0.36, 4, 10), shirt, 0, 0.3, 0, 0, 0, 0, 'shirt');
  part(torso, new THREE.SphereGeometry(0.115, 14, 10), M.skin, 0, 0.72, 0.02);
  part(torso, new THREE.SphereGeometry(0.15, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.62), helmet, 0, 0.75, 0, 0, 0, 0, 'helmet');
  // Arms reaching to the handlebar.
  const shoulderY = seatY + 0.5;
  for (const sx of [-1, 1]) {
    const from = new THREE.Vector3(sx * 0.19, shoulderY, seatZ + 0.08);
    const to = new THREE.Vector3(sx * 0.3, seatY + 0.22, barZ);
    const len = from.distanceTo(to);
    const arm = part(parent, new THREE.CapsuleGeometry(0.05, len - 0.1, 3, 6), shirt, (from.x + to.x) / 2, (from.y + to.y) / 2, (from.z + to.z) / 2, 0, 0, 0, 'shirt');
    arm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize());
  }
  // Thighs forward, shins down to the footboard / pegs.
  for (const sx of [-1, 1]) {
    part(parent, new THREE.CapsuleGeometry(0.075, 0.32, 3, 6), M.pants, sx * 0.13, seatY + 0.02, seatZ + 0.22, Math.PI / 2 - 0.15);
    part(parent, new THREE.CapsuleGeometry(0.06, 0.32, 3, 6), M.pants, sx * 0.15, seatY - 0.22, seatZ + 0.42, 0.2);
  }
}

function scooter(): THREE.Group {
  const g = new THREE.Group();
  const body = mat(0xb0283a, 0.45, 0.15);
  wheel(g, 0.24, 0.11, 0, 0.62);
  wheel(g, 0.24, 0.12, 0, -0.6);
  part(g, new RoundedBoxGeometry(0.4, 0.42, 0.78, 3, 0.12), body, 0, 0.52, -0.38, 0, 0, 0, 'body'); // rear body
  part(g, new RoundedBoxGeometry(0.34, 0.06, 0.5, 2, 0.02), M.dark, 0, 0.3, 0.14); // floorboard
  part(g, new RoundedBoxGeometry(0.42, 0.62, 0.12, 3, 0.05), body, 0, 0.62, 0.48, -0.25, 0, 0, 'body'); // leg shield
  part(g, new THREE.CylinderGeometry(0.03, 0.03, 0.55, 8), M.chrome, 0, 0.72, 0.62, -0.35); // steering column
  part(g, new THREE.CylinderGeometry(0.022, 0.022, 0.62, 8), M.dark, 0, 1.0, 0.56, 0, 0, Math.PI / 2); // handlebar
  part(g, new THREE.SphereGeometry(0.07, 10, 8), M.lamp, 0, 0.98, 0.66);
  part(g, new RoundedBoxGeometry(0.34, 0.1, 0.62, 2, 0.04), M.seat, 0, 0.78, -0.32); // seat
  riderFigure(g, 0.83, -0.3, 0.56, 0.12);
  return g;
}

function motorcycle(): THREE.Group {
  const g = new THREE.Group();
  const tank = mat(0x1c1c22, 0.35, 0.3);
  wheel(g, 0.3, 0.1, 0, 0.72);
  wheel(g, 0.3, 0.12, 0, -0.66);
  part(g, new RoundedBoxGeometry(0.3, 0.26, 0.5, 3, 0.1), tank, 0, 0.85, 0.2, 0.1, 0, 0, 'body'); // tank
  part(g, new RoundedBoxGeometry(0.26, 0.3, 0.46, 2, 0.05), M.dark, 0, 0.5, 0.02); // engine
  part(g, new THREE.CylinderGeometry(0.035, 0.035, 0.75, 8), M.chrome, 0, 0.58, -0.4, Math.PI / 2 - 0.25); // exhaust
  part(g, new THREE.CylinderGeometry(0.028, 0.028, 0.6, 8), M.chrome, 0, 0.72, 0.62, -0.42); // fork
  part(g, new THREE.CylinderGeometry(0.022, 0.022, 0.66, 8), M.dark, 0, 1.03, 0.5, 0, 0, Math.PI / 2); // handlebar
  part(g, new THREE.SphereGeometry(0.09, 10, 8), M.lamp, 0, 0.95, 0.68);
  part(g, new RoundedBoxGeometry(0.28, 0.1, 0.6, 2, 0.04), M.seat, 0, 0.86, -0.32); // seat
  part(g, new RoundedBoxGeometry(0.22, 0.05, 0.4, 2, 0.02), tank, 0, 0.7, -0.75, 0, 0, 0, 'body'); // rear mudguard
  riderFigure(g, 0.92, -0.26, 0.5, 0.28);
  return g;
}

function autoRickshaw(): THREE.Group {
  const g = new THREE.Group();
  // One front wheel, two at the back.
  wheel(g, 0.22, 0.12, 0, 0.95);
  wheel(g, 0.22, 0.14, -0.58, -0.72);
  wheel(g, 0.22, 0.14, 0.58, -0.72);
  // Lower body: green tub, yellow upper bands (the usual livery), black canopy.
  part(g, new RoundedBoxGeometry(1.3, 0.55, 1.75, 3, 0.12), M.autoGreen, 0, 0.62, -0.25, 0, 0, 0, 'body');
  part(g, new RoundedBoxGeometry(0.9, 0.7, 0.55, 3, 0.15), M.autoGreen, 0, 0.72, 0.78, 0, 0, 0, 'body'); // front nose
  part(g, new RoundedBoxGeometry(1.34, 0.16, 1.8, 2, 0.05), M.autoYellow, 0, 0.95, -0.25);
  part(g, new RoundedBoxGeometry(1.36, 0.12, 2.0, 3, 0.06), M.canopy, 0, 1.78, -0.15); // roof
  part(g, new RoundedBoxGeometry(1.32, 0.75, 0.08, 2, 0.03), M.canopy, 0, 1.4, -1.12); // back panel
  for (const sx of [-1, 1]) part(g, new THREE.BoxGeometry(0.05, 0.8, 0.05), M.dark, sx * 0.63, 1.38, 0.6); // front pillars
  part(g, new THREE.BoxGeometry(1.2, 0.5, 0.03), M.glass, 0, 1.42, 0.62, -0.08); // windscreen
  part(g, new THREE.SphereGeometry(0.09, 10, 8), M.lamp, 0, 0.95, 1.06);
  part(g, new THREE.CylinderGeometry(0.02, 0.02, 0.7, 8), M.dark, 0, 1.08, 0.42, 0, 0, Math.PI / 2); // handlebar
  part(g, new RoundedBoxGeometry(1.1, 0.12, 0.5, 2, 0.04), M.seat, 0, 0.98, -0.6); // passenger bench
  // Driver: seated at the front, centred.
  const shirt = new THREE.MeshStandardMaterial({ color: 0x8a7a55, roughness: 0.85 });
  shirt.name = 'shirt';
  part(g, new THREE.CapsuleGeometry(0.17, 0.34, 4, 10), shirt, 0, 1.3, 0.05, 0, 0, 0, 'shirt');
  part(g, new THREE.SphereGeometry(0.115, 14, 10), M.skin, 0, 1.72, 0.08);
  return g;
}

const BUILDERS: Record<ProcKind, () => THREE.Group> = { 'proc-scooter': scooter, 'proc-motorcycle': motorcycle, 'proc-auto': autoRickshaw };
const cache = new Map<ProcKind, THREE.Group>();

/** The shared template for a kind (clone it per vehicle). */
export function procVehicle(kind: ProcKind): THREE.Group {
  let g = cache.get(kind);
  if (!g) {
    g = BUILDERS[kind]();
    // Fewer draw calls per vehicle (the template is cloned for every vehicle of this kind; clones
    // share these geometries, which live as long as the page, like the template itself).
    mergeStaticMeshes(g);
    cache.set(kind, g);
  }
  return g;
}

/** Per-vehicle variety: a body colour, and for two-wheelers the rider's shirt and helmet. */
export function varyProc(obj: THREE.Object3D, kind: ProcKind, r: () => number) {
  const body = kind === 'proc-auto' ? null : new THREE.Color().setHSL(r(), 0.35 + r() * 0.45, 0.25 + r() * 0.4);
  const shirt = new THREE.Color().setHSL(r(), 0.3 + r() * 0.4, 0.3 + r() * 0.35);
  const helmet = new THREE.Color().setHSL(r(), r() < 0.5 ? 0 : 0.6, r() < 0.4 ? 0.12 : 0.55 + r() * 0.3);
  const swapped = new Map<THREE.Material, THREE.MeshStandardMaterial>();
  obj.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const src = m.material as THREE.MeshStandardMaterial;
    const want = m.name === 'body' && body ? body : src.name === 'shirt' ? shirt : src.name === 'helmet' ? helmet : null;
    if (!want) return;
    let c = swapped.get(src);
    if (!c) {
      c = src.clone();
      c.color.copy(want);
      c.userData.perVehicle = true;
      swapped.set(src, c);
    }
    m.material = c;
  });
}

/** Real-world size of each kind in metres (length along Z, width along X, height), for colliders. */
export const PROC_DIMENSIONS: Record<ProcKind, { length: number; width: number; height: number }> = {
  'proc-scooter': { length: 1.6, width: 0.6, height: 1.5 },
  'proc-motorcycle': { length: 1.8, width: 0.66, height: 1.6 },
  'proc-auto': { length: 2.6, width: 1.4, height: 1.85 },
};
