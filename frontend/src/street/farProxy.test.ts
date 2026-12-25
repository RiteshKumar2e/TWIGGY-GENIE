import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildProxy, farAt, planProxy } from './farProxy';

const tris = (g: THREE.BufferGeometry) => (g.index ? g.index.count : g.getAttribute('position')!.count) / 3;

/** A small vehicle: a repainted body, three plain parts (one a turned wheel), one textured part. */
function vehicle(bodyColor: number) {
  const g = new THREE.Group();
  const body = new THREE.MeshStandardMaterial({ color: bodyColor });
  body.userData.perVehicle = true;
  const b = new THREE.Mesh(new THREE.BoxGeometry(1, 0.5, 2), body);
  b.name = 'body';
  b.position.y = 0.6;
  g.add(b);
  g.add(new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.1, 0.6), new THREE.MeshStandardMaterial({ color: 0x222222 })));
  g.add(new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 6), new THREE.MeshStandardMaterial({ color: 0xffffcc })));
  const hub = new THREE.Group();
  hub.position.set(0, 0.3, 0.9);
  const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.1, 12), new THREE.MeshStandardMaterial({ color: 0x111111 }));
  wheel.rotation.z = Math.PI / 2;
  wheel.name = 'wheel';
  hub.add(wheel);
  g.add(hub);
  const tex = new THREE.MeshStandardMaterial({ map: new THREE.Texture() });
  g.add(new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.2), tex));
  g.scale.x = 0.9; // the template's own transform (width fit) must not be applied twice
  return g;
}

describe('far vehicle proxy', () => {
  it('merges plain parts into one vertex-colour mesh and keeps every triangle', () => {
    const v = vehicle(0xff0000);
    const plan = planProxy(v);
    // plain (3 parts) + body + textured
    expect(plan.parts).toHaveLength(3);
    let src = 0;
    v.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) src += tris((o as THREE.Mesh).geometry);
    });
    expect(plan.parts.reduce((n, p) => n + tris(p.geo), 0)).toBe(src);
    const plain = plan.parts.find((p) => p.from < 0)!;
    expect(plain.geo.getAttribute('color')).toBeTruthy();
  });

  it('occupies the same space as the full model', () => {
    const v = vehicle(0xff0000);
    const far = buildProxy(v, planProxy(v));
    v.updateMatrixWorld(true);
    const full = new THREE.Box3().setFromObject(v);
    v.add(far);
    v.children.forEach((c) => (c.visible = c === far));
    v.updateMatrixWorld(true);
    const box = new THREE.Box3();
    far.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) box.expandByObject(o);
    });
    expect(box.min.distanceTo(full.min)).toBeLessThan(1e-4);
    expect(box.max.distanceTo(full.max)).toBeLessThan(1e-4);
  });

  it('uses each vehicle’s own paint with the plan of its kind', () => {
    const plan = planProxy(vehicle(0xff0000));
    const other = vehicle(0x0000ff);
    const far = buildProxy(other, plan);
    const colours = far.children.map((m) => ((m as THREE.Mesh).material as THREE.MeshStandardMaterial).color?.getHex());
    expect(colours).toContain(0x0000ff);
    expect(colours).not.toContain(0xff0000);
  });

  it('switches with a band, not at one distance', () => {
    expect(farAt(65, false)).toBe(false);
    expect(farAt(71, false)).toBe(true);
    expect(farAt(65, true)).toBe(true);
    expect(farAt(61, true)).toBe(false);
  });
});
