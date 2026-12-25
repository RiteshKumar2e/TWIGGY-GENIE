/**
 * A far version of a vehicle for when it is a few dozen pixels tall: all its parts merged into as few
 * meshes as possible. Plain untextured parts (each its own colour material: frame, seat, lamps,
 * glass, skin...) become one mesh with the colours baked into vertex colours; textured parts and
 * per-vehicle paint (body, shirt, helmet) keep their own material, one merged mesh each.
 *
 * Measured (street lab, Mumbai, 2026-12-25): traffic was the largest cost, about 5.6 ms a frame and
 * 285 draw calls; a procedural scooter or auto is 16–17 meshes, and 129 of the main pass's draw
 * calls were vehicles over 100 m away. Wheels are baked where they are (they cannot be seen turning
 * from that far).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Merged geometry for one kind, and which of the vehicle's meshes lends each part its material
 * (`-1`: the shared vertex-colour material). The same for every vehicle of that kind. */
export interface ProxyPlan {
  parts: Array<{ geo: THREE.BufferGeometry; from: number }>;
}

const vcMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0.1 });
vcMat.name = 'far-proxy';

function meshesOf(obj: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  obj.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && !Array.isArray(m.material)) out.push(m);
  });
  return out;
}

/** Parts that can share the vertex-colour material: one plain colour, no texture, not repainted per vehicle. */
function plain(mat: THREE.Material): mat is THREE.MeshStandardMaterial {
  const m = mat as THREE.MeshStandardMaterial;
  return !!m.color && !m.map && !m.vertexColors && !mat.userData.perVehicle && !/shirt|helmet/.test(mat.name);
}

/** The geometry in the vehicle's own frame, with only the attributes its merged part keeps. */
function bake(mesh: THREE.Mesh, toObj: THREE.Matrix4, keep: string[], color?: THREE.Color): THREE.BufferGeometry {
  const src = mesh.geometry;
  let g = new THREE.BufferGeometry();
  for (const k of keep) {
    const a = src.getAttribute(k);
    if (a) g.setAttribute(k, a.clone());
  }
  if (src.index) g.setIndex(src.index.clone());
  if (!g.getAttribute('normal')) g.computeVertexNormals();
  if (keep.includes('uv') && !g.getAttribute('uv')) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.getAttribute('position')!.count * 2), 2));
  g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(toObj, mesh.matrixWorld));
  if (!g.index) g = indexed(g);
  if (color) {
    const n = g.getAttribute('position')!.count;
    const c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) color.toArray(c, i * 3);
    g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
  }
  return g;
}

function indexed(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.getAttribute('position')!.count;
  g.setIndex(Array.from({ length: n }, (_, i) => i));
  return g;
}

/** Plan the far version from one vehicle (after its per-vehicle materials are assigned). */
export function planProxy(obj: THREE.Object3D): ProxyPlan {
  obj.updateMatrixWorld(true);
  const toObj = obj.matrixWorld.clone().invert();
  const meshes = meshesOf(obj);
  const plainGeos: THREE.BufferGeometry[] = [];
  const byMat = new Map<THREE.Material, { from: number; geos: THREE.BufferGeometry[] }>();
  meshes.forEach((m, i) => {
    const mat = m.material as THREE.Material;
    if (plain(mat)) {
      plainGeos.push(bake(m, toObj, ['position', 'normal'], (mat as THREE.MeshStandardMaterial).color.clone()));
      return;
    }
    let e = byMat.get(mat);
    if (!e) byMat.set(mat, (e = { from: i, geos: [] }));
    e.geos.push(bake(m, toObj, ['position', 'normal', 'uv']));
  });
  const parts: ProxyPlan['parts'] = [];
  const merge = (geos: THREE.BufferGeometry[], from: number) => {
    const geo = geos.length === 1 ? geos[0]! : mergeGeometries(geos, false);
    if (geos.length > 1) geos.forEach((g) => g.dispose());
    if (geo) {
      geo.computeBoundingSphere();
      parts.push({ geo, from });
    }
  };
  if (plainGeos.length) merge(plainGeos, -1);
  for (const e of byMat.values()) merge(e.geos, e.from);
  return { parts };
}

/** The far version of one vehicle of the planned kind, using that vehicle's own materials. */
export function buildProxy(obj: THREE.Object3D, plan: ProxyPlan): THREE.Group {
  const meshes = meshesOf(obj);
  const g = new THREE.Group();
  g.name = 'far';
  for (const p of plan.parts) {
    const mat = p.from < 0 ? vcMat : (meshes[p.from]?.material as THREE.Material | undefined) ?? vcMat;
    const m = new THREE.Mesh(p.geo, mat);
    m.receiveShadow = true;
    g.add(m);
  }
  return g;
}

/** Near/far switch with a band, so a vehicle at the boundary does not flicker between the two. */
export function farAt(d: number, wasFar: boolean, near = 62, far = 70): boolean {
  return wasFar ? d > near : d > far;
}
