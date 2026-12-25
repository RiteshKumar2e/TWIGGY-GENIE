import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

/**
 * Street-scene models: optimised GLB copies of CC0 assets (Poly Haven, Kenney, Quaternius) hosted with
 * the app in public/models/city. Licences, sources and sizes: public/models/city/manifest.json and
 * public/models/city/CREDITS.md.
 */
export type AssetId =
  | 'island_tree_01' | 'island_tree_02' | 'shrub_01' | 'shrub_02' | 'shrub_04' | 'grass_medium_01'
  | 'street_lamp_01' | 'modular_electricity_poles' | 'metal_trash_can' | 'plastic_crate_01' | 'planter_box_01'
  | 'car-sedan' | 'car-hatchback-sports' | 'car-suv' | 'car-taxi' | 'car-van' | 'car-truck' | 'car-delivery' | 'car-garbage-truck'
  | 'bus' | 'traffic-light' | 'streetlight';

/** A model file: the asset itself, or one of its simplified far-distance levels of detail
 * (`<id>_lod1.glb`, `<id>_lod2.glb`, made from the same CC0 source; see CREDITS.md). */
export type AssetFile = AssetId | `${AssetId}_lod1` | `${AssetId}_lod2`;

const BASE = `${import.meta.env.BASE_URL}models/city/`;
let loader: GLTFLoader | null = null;
const cache = new Map<AssetFile, Promise<GLTF>>();

export function loadAsset(id: AssetFile): Promise<GLTF> {
  loader ??= new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  let p = cache.get(id);
  if (!p) {
    p = loader.loadAsync(`${BASE}${id}.glb`);
    p.catch(() => cache.delete(id));
    cache.set(id, p);
  }
  return p;
}

/** A loaded model normalised to sit on y = 0 and face +z, with its size in metres. */
export interface Prepared {
  object: THREE.Object3D;
  size: THREE.Vector3;
}

export async function prepare(id: AssetFile, opts: { height?: number; length?: number; faceZ?: boolean; shadows?: boolean } = {}): Promise<Prepared> {
  const gltf = await loadAsset(id);
  const src = gltf.scene.clone(true);
  const box = new THREE.Box3().setFromObject(src);
  const size = box.getSize(new THREE.Vector3());
  const holder = new THREE.Group();
  const inner = new THREE.Group();
  inner.add(src);
  // Long axis along z (vehicles drive along +z).
  if (opts.faceZ && size.x > size.z) {
    inner.rotation.y = Math.PI / 2;
  }
  holder.add(inner);
  holder.updateMatrixWorld(true);
  const b2 = new THREE.Box3().setFromObject(holder);
  const s2 = b2.getSize(new THREE.Vector3());
  let scale = 1;
  if (opts.height) scale = opts.height / s2.y;
  else if (opts.length) scale = opts.length / Math.max(s2.x, s2.z);
  inner.scale.setScalar(scale);
  holder.updateMatrixWorld(true);
  const b3 = new THREE.Box3().setFromObject(holder);
  const c = b3.getCenter(new THREE.Vector3());
  inner.position.set(-c.x, -b3.min.y, -c.z);
  holder.updateMatrixWorld(true);
  const shadows = opts.shadows ?? true;
  holder.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.castShadow = shadows;
      m.receiveShadow = true;
      for (const mat of ([] as THREE.Material[]).concat(m.material)) cutoutFoliage(mat);
    }
  });
  return { object: holder, size: new THREE.Box3().setFromObject(holder).getSize(new THREE.Vector3()) };
}

/**
 * Leaf cards exported as alpha BLEND are drawn as a cut-out instead: blended leaves write no depth,
 * so every card behind another is shaded again (and drawn in a sorted, transparent pass), and their
 * shadows ignore the alpha (whole square cards). Measured (street lab, 2026-12-25, Vega 3, 1280×720):
 * 3.2 ms a frame in Mumbai, 2.3 ms in Bengaluru, about all the trees cost. With MSAA,
 * alpha-to-coverage keeps the leaf edges soft.
 */
export function cutoutFoliage(mat: THREE.Material) {
  if (!mat.transparent || !/lea(f|ves)|foliage/i.test(mat.name) || !(mat as THREE.MeshStandardMaterial).map) return;
  mat.transparent = false;
  mat.depthWrite = true;
  // Below 0.5: the soft edges of the leaf texture still count, so the canopy keeps its fill.
  mat.alphaTest = 0.4;
  mat.alphaToCoverage = true;
  mat.needsUpdate = true;
}

/**
 * A level of detail placed exactly like its full model: the same scale and offset, not fitted to
 * its own bounds (a thinned canopy is smaller, so fitting it would grow and shift the tree).
 */
export async function prepareLevel(id: AssetFile, full: Prepared, shadows: boolean): Promise<Prepared> {
  const gltf = await loadAsset(id);
  const src = gltf.scene.clone(true);
  const fullInner = full.object.children[0]!;
  const holder = new THREE.Group();
  const inner = new THREE.Group();
  inner.add(src);
  inner.position.copy(fullInner.position);
  inner.rotation.copy(fullInner.rotation);
  inner.scale.copy(fullInner.scale);
  holder.add(inner);
  holder.updateMatrixWorld(true);
  holder.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.castShadow = shadows;
      m.receiveShadow = true;
      for (const mat of ([] as THREE.Material[]).concat(m.material)) cutoutFoliage(mat);
    }
  });
  return { object: holder, size: full.size.clone() };
}

/**
 * Many copies of one model as instanced meshes (one per mesh part), each placed by a matrix.
 * Used for trees, bushes, poles and street furniture: one draw call per part, whatever the count.
 */
export function instanced(p: Prepared, matrices: THREE.Matrix4[], opts: { castShadow?: boolean } = {}): THREE.Group {
  const out = new THREE.Group();
  if (!matrices.length) return out;
  p.object.updateMatrixWorld(true);
  p.object.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const inst = new THREE.InstancedMesh(mesh.geometry, mesh.material, matrices.length);
    const local = mesh.matrixWorld.clone();
    const m = new THREE.Matrix4();
    matrices.forEach((w, i) => inst.setMatrixAt(i, m.multiplyMatrices(w, local)));
    inst.instanceMatrix.needsUpdate = true;
    inst.castShadow = opts.castShadow ?? true;
    inst.receiveShadow = true;
    inst.computeBoundingSphere();
    out.add(inst);
  });
  return out;
}

export function disposeAssets() {
  for (const p of cache.values()) {
    p.then((g) =>
      g.scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        m.geometry.dispose();
        for (const mat of ([] as THREE.Material[]).concat(m.material)) {
          for (const v of Object.values(mat)) if ((v as THREE.Texture)?.isTexture) (v as THREE.Texture).dispose();
          mat.dispose();
        }
      }),
    ).catch(() => {});
  }
  cache.clear();
}
