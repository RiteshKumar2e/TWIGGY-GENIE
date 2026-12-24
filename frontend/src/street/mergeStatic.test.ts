import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { mergeStaticMeshes } from './mergeStatic';
import { buildScooter, type ScooterMaterials } from './scooter';
import { procVehicle } from './vehicles';

const meshes = (o: THREE.Object3D) => {
  let n = 0;
  o.traverse((c) => {
    if ((c as THREE.Mesh).isMesh) n++;
  });
  return n;
};
const worldBox = (o: THREE.Object3D) => {
  o.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(o);
};
const near = (a: THREE.Box3, b: THREE.Box3) => {
  for (const k of ['min', 'max'] as const) for (const ax of ['x', 'y', 'z'] as const) expect(a[k][ax]).toBeCloseTo(b[k][ax], 5);
};

describe('mergeStaticMeshes (draw-call reduction)', () => {
  it('merges same-material siblings with their transforms baked, keeping named meshes and moving groups', () => {
    const red = new THREE.MeshStandardMaterial();
    const blue = new THREE.MeshStandardMaterial();
    const root = new THREE.Group();
    const add = (parent: THREE.Object3D, m: THREE.Material, x: number, name = '') => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.3, 0.4), m);
      mesh.position.set(x, 0.5, -x);
      mesh.rotation.set(0.3, x, 0);
      mesh.name = name;
      parent.add(mesh);
      return mesh;
    };
    for (let i = 0; i < 4; i++) add(root, red, i);
    add(root, blue, 5);
    add(root, blue, 6);
    const body = add(root, red, 7, 'body');
    const wheel = new THREE.Group();
    wheel.name = 'wheel';
    wheel.position.set(0, 0.3, 1);
    root.add(wheel);
    add(wheel, red, 0.1);
    add(wheel, red, 0.2);
    const before = worldBox(root);
    const created = mergeStaticMeshes(root);
    // root: 4 red → 1, 2 blue → 1, body kept; wheel: 2 red → 1 (still inside the wheel group).
    expect(created).toHaveLength(3);
    expect(meshes(root)).toBe(4);
    expect(root.getObjectByName('body')).toBe(body);
    expect(wheel.parent).toBe(root);
    expect(meshes(wheel)).toBe(1);
    near(worldBox(root), before);
  });

  it('never merges a mirrored mesh (its winding would flip)', () => {
    const m = new THREE.MeshStandardMaterial();
    const root = new THREE.Group();
    const a = new THREE.Mesh(new THREE.BoxGeometry(), m);
    const b = new THREE.Mesh(new THREE.BoxGeometry(), m);
    b.scale.x = -1;
    root.add(a, b);
    expect(mergeStaticMeshes(root)).toHaveLength(0);
    expect(meshes(root)).toBe(2);
  });

  it('the hero scooter keeps its shape, grips, wheels, steering and lid, with far fewer meshes', () => {
    const mat = () => new THREE.MeshStandardMaterial();
    const M: ScooterMaterials = { paint: mat(), plastic: mat(), rubber: mat(), chrome: mat(), alloy: mat(), seat: mat(), headlight: mat(), brakeLight: mat(), amber: mat(), glass: mat(), boxBody: mat(), boxLid: mat(), plate: mat() };
    const sc = buildScooter(M, { box: true, detail: 'hero' });
    const n0 = meshes(sc.group);
    const before = worldBox(sc.group);
    mergeStaticMeshes(sc.group);
    const n1 = meshes(sc.group);
    expect(n1).toBeLessThan(n0 / 2);
    near(worldBox(sc.group), before);
    for (const part of [sc.steer, sc.frontWheel, sc.rearWheel, sc.lid!, sc.gripL, sc.gripR, sc.boxInside!]) {
      let p: THREE.Object3D | null = part;
      while (p && p !== sc.group) p = p.parent;
      expect(p).toBe(sc.group);
    }
    // The brake light is still drawn with the shared material the engine toggles.
    let brake = false;
    sc.group.traverse((o) => {
      if ((o as THREE.Mesh).material === M.brakeLight) brake = true;
    });
    expect(brake).toBe(true);
  });

  it('traffic templates keep the named parts that per-vehicle variety tints (body, shirt, helmet)', () => {
    const scooter = procVehicle('proc-scooter');
    let shirt = false;
    scooter.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (m?.name === 'shirt') shirt = true;
    });
    expect(shirt).toBe(true);
    expect(scooter.getObjectByName('wheel')).toBeTruthy();
  });
});
