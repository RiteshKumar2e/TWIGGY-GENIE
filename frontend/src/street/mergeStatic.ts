/**
 * Draw-call reduction for procedural models: inside each parent, unnamed leaf meshes that share one
 * material instance (and shadow flags) are merged into a single mesh with their local transforms
 * baked in. Parents are kept, so moving sub-assemblies (wheels, steering, lid) still move as before;
 * named meshes (looked up or tinted by name elsewhere) and mirrored transforms are never merged, and
 * material instances are kept, so runtime material changes (brake light, per-vehicle paint) still apply.
 *
 * Measured (street lab, 2026-12-24): the hero scooter was 76 meshes and each procedural traffic
 * two-wheeler 19–21, about a third of all draw calls (each drawn again in the shadow pass).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Merge in place under `root`. Returns the new geometries (the caller owns and disposes them). */
export function mergeStaticMeshes(root: THREE.Object3D): THREE.BufferGeometry[] {
  const created: THREE.BufferGeometry[] = [];
  const parents: THREE.Object3D[] = [];
  root.traverse((o) => parents.push(o));
  for (const parent of parents) {
    const groups = new Map<string, THREE.Mesh[]>();
    const ids = new Map<THREE.Material, number>();
    for (const c of parent.children) {
      const m = c as THREE.Mesh;
      if (!m.isMesh || (m as THREE.SkinnedMesh).isSkinnedMesh || (m as THREE.InstancedMesh).isInstancedMesh) continue;
      if (m.name || m.children.length || Array.isArray(m.material) || m.morphTargetInfluences) continue;
      if (!m.visible || m.matrixAutoUpdate === false) continue;
      m.updateMatrix();
      if (m.matrix.determinant() <= 0) continue;
      const g = m.geometry;
      const attrs = Object.keys(g.attributes).sort().map((k) => `${k}:${g.attributes[k]!.itemSize}`).join(',');
      if (!ids.has(m.material)) ids.set(m.material, ids.size);
      const key = `${ids.get(m.material)}|${m.castShadow}|${m.receiveShadow}|${m.renderOrder}|${g.index ? 'i' : 'n'}|${attrs}`;
      const list = groups.get(key);
      if (list) list.push(m);
      else groups.set(key, [m]);
    }
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      const geos = list.map((m) => {
        const g = m.geometry.clone();
        g.applyMatrix4(m.matrix);
        for (const k of Object.keys(g.morphAttributes)) delete g.morphAttributes[k];
        return g;
      });
      const merged = mergeGeometries(geos, false);
      geos.forEach((g) => g.dispose());
      if (!merged) continue;
      const first = list[0]!;
      const out = new THREE.Mesh(merged, first.material);
      out.castShadow = first.castShadow;
      out.receiveShadow = first.receiveShadow;
      out.renderOrder = first.renderOrder;
      out.frustumCulled = first.frustumCulled;
      for (const m of list) parent.remove(m);
      parent.add(out);
      created.push(merged);
    }
  }
  return created;
}
