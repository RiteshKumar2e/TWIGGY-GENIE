/**
 * The delivery scooter: an Indian step-through scooter (Activa-class proportions) with a flat footboard,
 * leg shield, under-seat body, long seat, handlebar cowl with headlight and mirrors, 12"/10" wheels and a
 * delivery box on a rear rack. Original procedural geometry (no third-party asset, no licence terms).
 *
 * Frame: metres, Y up, the scooter faces −Z, its left side is −X, origin on the ground midway between the
 * tyre contact patches' projection (between the axles). Real dimensions (Honda Activa 6G):
 * length 1.83 m, width 0.70 m, height 1.16 m, wheelbase 1.26 m, seat height ≈ 0.70–0.77 m.
 *
 * Everything that steers sits under `steer`, a group whose local Y is the (raked) steering axis through
 * the front axle; its `rotation.y` is the steering angle (positive turns left, like a heading increase).
 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

/** Key dimensions and attachment points, scooter-local (see the file comment for the frame). */
export const SCOOTER = {
  rFront: 0.235,
  rRear: 0.225,
  frontAxle: new THREE.Vector3(0, 0.235, -0.66),
  rearAxle: new THREE.Vector3(0, 0.225, 0.6),
  wheelbase: 1.26,
  /** Handlebar centre (on the steering axis). */
  bar: new THREE.Vector3(0, 1.03, -0.45),
  /** Grip centres are at ±gripX on the bar. */
  gripX: 0.345,
  floorTop: 0.335,
  floor: { x: 0.2, z0: -0.4, z1: 0.0 },
  seatTop: 0.765,
  seat: { z0: -0.03, z1: 0.72, halfWidth: 0.16 },
  box: { x: 0.22, y0: 0.835, y1: 1.235, z0: 0.57, z1: 0.99 },
  length: 1.93,
  width: 0.72,
  height: 1.32,
};

export interface ScooterMaterials {
  paint: THREE.Material;
  plastic: THREE.Material;
  rubber: THREE.Material;
  chrome: THREE.Material;
  alloy: THREE.Material;
  seat: THREE.Material;
  headlight: THREE.Material;
  brakeLight: THREE.MeshStandardMaterial;
  amber: THREE.Material;
  glass: THREE.Material;
  boxBody?: THREE.Material;
  boxLid?: THREE.Material;
  plate?: THREE.Material;
}

export interface ScooterParts {
  /** The whole scooter (put it under the group that leans). */
  group: THREE.Group;
  steer: THREE.Group;
  frontWheel: THREE.Group;
  rearWheel: THREE.Group;
  /** Box lid, hinged at the back: rotation.x > 0 opens it (≈1.9 fully open). Null without a box. */
  lid: THREE.Group | null;
  /** Centre stand: rotation.x = 0 down (parked), STAND_UP folded. */
  stand: THREE.Group;
  /** Grip centres; children of `steer`, so they follow the steering. */
  gripL: THREE.Object3D;
  gripR: THREE.Object3D;
  /** A point inside the box, on its floor (the parcel sits here). Null without a box. */
  boxInside: THREE.Object3D | null;
  geometries: THREE.BufferGeometry[];
}
export const STAND_UP = -1.25;

/** Extrude a side profile (z, y pairs) across the width, centred on x = 0, then shape the cross-section. */
export function sidePanel(points: Array<[number, number]>, width: number, bevel: number, shape?: (z: number, y: number) => number): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(points[0]![0], points[0]![1]);
  for (let i = 1; i < points.length; i++) {
    const [z, y] = points[i]!;
    const [pz, py] = points[i - 1]!;
    s.quadraticCurveTo(pz, py, (pz + z) / 2, (py + y) / 2);
    s.lineTo(z, y);
  }
  s.closePath();
  const geo = new THREE.ExtrudeGeometry(s, { depth: width - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3, curveSegments: 8, steps: 4 });
  // Shape x → model z, extrusion → model x.
  geo.rotateY(-Math.PI / 2);
  geo.translate((width - bevel * 2) / 2, 0, 0);
  if (shape) {
    const p = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) p.setX(i, p.getX(i) * shape(p.getZ(i), p.getY(i)));
  }
  geo.computeVertexNormals();
  return geo;
}

const sm = THREE.MathUtils.smoothstep;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

export function buildScooter(M: ScooterMaterials, opts: { box?: boolean; detail?: 'hero' | 'traffic' } = {}): ScooterParts {
  const hero = (opts.detail ?? 'hero') === 'hero';
  const seg = (n: number) => (hero ? n : Math.max(6, Math.round(n / 2)));
  const geometries: THREE.BufferGeometry[] = [];
  const group = new THREE.Group();
  group.name = 'scooter';
  const mesh = (geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, name = '') => {
    geometries.push(geo);
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    m.castShadow = true;
    m.receiveShadow = true;
    if (name) m.name = name;
    parent.add(m);
    return m;
  };
  const tube = (from: THREE.Vector3, to: THREE.Vector3, r: number, mat: THREE.Material, parent: THREE.Object3D) => {
    const dir = new THREE.Vector3().subVectors(to, from);
    const m = mesh(new THREE.CylinderGeometry(r, r, dir.length(), seg(10)), mat, parent);
    m.position.copy(from).addScaledVector(dir, 0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    return m;
  };
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

  // ── Wheels: tyre (torus), alloy rim with spokes, hub, brake disc or drum. Axle along X. ──
  const wheel = (r: number, section: number, disc: boolean) => {
    const g = new THREE.Group();
    g.name = 'wheel';
    const tyre = new THREE.TorusGeometry(r - section, section, seg(12), seg(36));
    tyre.rotateY(Math.PI / 2);
    tyre.scale(1.25, 1, 1); // a wider, flatter section than a round torus
    mesh(tyre, M.rubber, g);
    const rimR = r - section * 1.75;
    const rim = new THREE.CylinderGeometry(rimR, rimR, 0.075, seg(28), 1, true);
    rim.rotateZ(Math.PI / 2);
    mesh(rim, M.alloy, g);
    const face = new THREE.RingGeometry(rimR * 0.3, rimR, seg(28));
    face.rotateY(Math.PI / 2);
    for (const sx of [-1, 1]) mesh(face.clone(), M.alloy, g, sx * 0.037, 0, 0, 0, sx < 0 ? Math.PI : 0, 0);
    geometries.push(face);
    const spokes = hero ? 5 : 0;
    for (let i = 0; i < spokes; i++) {
      const a = (i / spokes) * Math.PI * 2;
      mesh(new THREE.BoxGeometry(0.03, rimR * 0.95, 0.03), M.chrome, g, 0.041, Math.cos(a) * rimR * 0.5, Math.sin(a) * rimR * 0.5, a, 0, 0);
    }
    const hub = new THREE.CylinderGeometry(0.035, 0.035, 0.12, seg(12));
    hub.rotateZ(Math.PI / 2);
    mesh(hub, M.chrome, g);
    if (disc) {
      const d = new THREE.CylinderGeometry(0.1, 0.1, 0.006, seg(24));
      d.rotateZ(Math.PI / 2);
      mesh(d, M.chrome, g, -0.052, 0, 0);
    } else {
      const d = new THREE.CylinderGeometry(0.085, 0.085, 0.04, seg(20));
      d.rotateZ(Math.PI / 2);
      mesh(d, M.alloy, g, 0.055, 0, 0);
    }
    return g;
  };

  // ── Steering assembly: pivot at the front axle, tilted back by the rake. ──
  const A = SCOOTER.frontAxle;
  const H = SCOOTER.bar;
  const rake = Math.atan2(H.z - A.z, H.y - A.y);
  const pivot = new THREE.Group();
  pivot.position.copy(A);
  pivot.rotation.x = rake;
  group.add(pivot);
  const steer = new THREE.Group();
  steer.name = 'steer';
  pivot.add(steer);
  const L = H.distanceTo(A);

  const frontWheel = wheel(SCOOTER.rFront, 0.046, true);
  steer.add(frontWheel);
  // Telescopic fork legs, from the axle up into the leg shield.
  for (const sx of [-1, 1]) {
    tube(v(sx * 0.068, 0, 0), v(sx * 0.06, 0.5, 0), 0.022, M.chrome, steer);
    tube(v(sx * 0.068, 0, 0), v(sx * 0.068, 0.2, 0), 0.03, M.alloy, steer);
  }
  // Front mudguard: an arc over the tyre, from in front of it to its top rear.
  {
    const r = SCOOTER.rFront + 0.035;
    const guard = new THREE.TorusGeometry(r, 0.028, seg(6), seg(20), Math.PI * 0.8);
    guard.scale(1, 1, 2.4); // flat, wide band
    guard.rotateY(Math.PI / 2);
    // Arc starts at local −Z (front) after the Y turn; lift the start a little above the axle line.
    guard.rotateX(-0.25);
    mesh(guard, M.paint, steer, 0, 0, 0, 0, 0, 0, 'body');
  }
  // Handlebar: cowl with the headlight, bar, grips, levers, mirrors.
  const cowl = new RoundedBoxGeometry(0.34, 0.11, 0.2, seg(3), 0.045);
  mesh(cowl, M.paint, steer, 0, L - 0.005, -0.02, 0, 0, 0, 'body');
  const cowlTop = new RoundedBoxGeometry(0.2, 0.04, 0.12, 2, 0.015);
  mesh(cowlTop, M.plastic, steer, 0, L + 0.055, 0.03); // speedometer housing
  const bar = new THREE.CylinderGeometry(0.014, 0.014, SCOOTER.gripX * 2 + 0.1, seg(10));
  bar.rotateZ(Math.PI / 2);
  mesh(bar, M.chrome, steer, 0, L, 0.02);
  const gripL = new THREE.Object3D();
  const gripR = new THREE.Object3D();
  gripL.name = 'gripL';
  gripR.name = 'gripR';
  for (const [sx, o] of [[-1, gripL], [1, gripR]] as const) {
    const g = new THREE.CylinderGeometry(0.019, 0.019, 0.12, seg(12));
    g.rotateZ(Math.PI / 2);
    mesh(g, M.rubber, steer, sx * SCOOTER.gripX, L, 0.02);
    const end = new THREE.SphereGeometry(0.021, seg(10), seg(8));
    mesh(end, M.chrome, steer, sx * (SCOOTER.gripX + 0.065), L, 0.02);
    o.position.set(sx * SCOOTER.gripX, L, 0.02);
    steer.add(o);
    // Brake lever in front of the grip.
    mesh(new THREE.BoxGeometry(0.15, 0.012, 0.018), M.alloy, steer, sx * (SCOOTER.gripX - 0.02), L + 0.005, -0.065, 0, sx * 0.15, 0);
    // Mirror: stalk and head.
    tube(v(sx * 0.2, L + 0.04, 0), v(sx * 0.29, L + 0.27, 0.03), 0.008, M.chrome, steer);
    const head = new THREE.SphereGeometry(0.065, seg(14), seg(10));
    head.scale(1.15, 0.7, 0.32);
    mesh(head, M.plastic, steer, sx * 0.3, L + 0.29, 0.03);
  }
  // Headlight on the front of the cowl, with an indicator on each side.
  {
    const hl = new THREE.SphereGeometry(0.075, seg(20), seg(12));
    hl.scale(1.35, 0.6, 0.45);
    mesh(hl, M.headlight, steer, 0, L - 0.01, -0.118);
    for (const sx of [-1, 1]) {
      const ind = new THREE.SphereGeometry(0.025, 8, 6);
      ind.scale(1.4, 0.8, 0.8);
      mesh(ind, M.amber, steer, sx * 0.15, L - 0.02, -0.11);
    }
  }

  // ── Static body ──
  // Front apron and leg shield, one piece around the steering column.
  mesh(
    sidePanel(
      [[-0.36, 0.335], [-0.45, 0.35], [-0.53, 0.47], [-0.575, 0.66], [-0.6, 0.88], [-0.58, 0.985], [-0.5, 1.0], [-0.435, 0.97], [-0.415, 0.8], [-0.4, 0.56], [-0.37, 0.4]],
      0.46,
      0.04,
      (z, y) => (0.6 + 0.4 * sm(y, 0.34, 0.8)) * (1 - 0.28 * sm(-z, 0.5, 0.6)),
    ),
    M.paint,
    group,
    0, 0, 0, 0, 0, 0, 'body',
  );
  // Inner leg-shield panel (dark plastic, the side the rider's knees face).
  mesh(new RoundedBoxGeometry(0.4, 0.5, 0.02, 2, 0.008), M.plastic, group, 0, 0.66, -0.408, 0.06);
  // DRL strip on the apron.
  mesh(new RoundedBoxGeometry(0.16, 0.025, 0.02, 2, 0.008), M.headlight, group, 0, 0.82, -0.595, -0.12);
  // Floorboard: painted edge, rubber mat on top, skirt below.
  const fl = SCOOTER.floor;
  const flLen = fl.z1 - fl.z0 + 0.04;
  mesh(new RoundedBoxGeometry(0.42, 0.05, flLen, 2, 0.015), M.paint, group, 0, SCOOTER.floorTop - 0.025, (fl.z0 + fl.z1) / 2, 0, 0, 0, 'body');
  mesh(new RoundedBoxGeometry(0.36, 0.008, flLen - 0.06, 1, 0.003), M.rubber, group, 0, SCOOTER.floorTop + 0.002, (fl.z0 + fl.z1) / 2);
  mesh(new RoundedBoxGeometry(0.32, 0.15, flLen + 0.04, 2, 0.04), M.plastic, group, 0, 0.235, (fl.z0 + fl.z1) / 2);
  // Under-seat body, clear of the rear wheel, tapering to the tail.
  mesh(
    sidePanel(
      [[-0.06, 0.335], [0.3, 0.335], [0.37, 0.48], [0.62, 0.5], [0.84, 0.55], [0.93, 0.63], [0.88, 0.705], [0.6, 0.73], [0.2, 0.73], [0.0, 0.715], [-0.08, 0.55]],
      0.42,
      0.05,
      (z, y) => (0.78 + 0.22 * Math.sin(Math.PI * clamp01((y - 0.33) / 0.42))) * (1 - 0.34 * sm(z, 0.5, 0.94)),
    ),
    M.paint,
    group,
    0, 0, 0, 0, 0, 0, 'body',
  );
  // Seat: long, rounded on top, a little wider at the back.
  mesh(
    sidePanel(
      [[-0.03, 0.7], [0.02, 0.752], [0.2, SCOOTER.seatTop], [0.5, 0.775], [0.68, 0.77], [0.72, 0.73], [0.66, 0.7]],
      0.33,
      0.035,
      (z, y) => (1 - 0.32 * Math.pow(clamp01((y - 0.71) / 0.07), 2)) * (0.9 + 0.1 * sm(z, 0.1, 0.5)),
    ),
    M.seat,
    group,
  );
  // Rear wheel and its hugger, engine / CVT case on the left, silencer on the right.
  const rearWheel = wheel(SCOOTER.rRear, 0.05, false);
  rearWheel.position.copy(SCOOTER.rearAxle);
  group.add(rearWheel);
  {
    const r = SCOOTER.rRear + 0.03;
    const hug = new THREE.TorusGeometry(r, 0.024, seg(6), seg(16), Math.PI * 0.55);
    hug.scale(1, 1, 2.2);
    hug.rotateY(Math.PI / 2);
    hug.rotateX(Math.PI * 0.42);
    mesh(hug, M.plastic, group, 0, SCOOTER.rearAxle.y, SCOOTER.rearAxle.z);
  }
  mesh(new RoundedBoxGeometry(0.1, 0.17, 0.48, 2, 0.04), M.alloy, group, -0.12, 0.27, 0.4); // CVT case
  mesh(new RoundedBoxGeometry(0.14, 0.15, 0.2, 2, 0.05), M.plastic, group, -0.05, 0.3, 0.2); // engine block
  tube(v(-0.12, 0.3, 0.6), v(-0.12, 0.56, 0.42), 0.02, M.chrome, group); // shock absorber
  {
    const muffler = new THREE.CylinderGeometry(0.05, 0.045, 0.42, seg(14));
    muffler.rotateX(Math.PI / 2 - 0.12);
    mesh(muffler, M.plastic, group, 0.15, 0.27, 0.6);
    const tip = new THREE.CylinderGeometry(0.022, 0.022, 0.05, seg(10));
    tip.rotateX(Math.PI / 2);
    mesh(tip, M.chrome, group, 0.15, 0.29, 0.83);
    tube(v(0.06, 0.2, 0.25), v(0.14, 0.25, 0.42), 0.02, M.chrome, group); // header pipe
  }
  // Tail lamp (brake light), rear indicators, number plate.
  mesh(new RoundedBoxGeometry(0.2, 0.05, 0.05, 2, 0.015), M.brakeLight, group, 0, 0.655, 0.91, -0.35, 0, 0, 'brake');
  for (const sx of [-1, 1]) {
    const ind = new THREE.SphereGeometry(0.022, 8, 6);
    ind.scale(1.4, 0.8, 0.9);
    mesh(ind, M.amber, group, sx * 0.13, 0.6, 0.9);
  }
  mesh(new THREE.BoxGeometry(0.19, 0.1, 0.008), M.plate ?? M.chrome, group, 0, 0.52, 0.925, -0.15);
  mesh(new THREE.BoxGeometry(0.16, 0.12, 0.012), M.plastic, group, 0, 0.53, 0.915, -0.15); // plate holder

  // Centre stand (down when parked).
  const stand = new THREE.Group();
  stand.position.set(0, 0.2, 0.12);
  group.add(stand);
  for (const sx of [-1, 1]) tube(v(sx * 0.12, 0, 0), v(sx * 0.14, -0.195, 0.07), 0.013, M.plastic, stand);
  tube(v(-0.14, -0.19, 0.07), v(0.14, -0.19, 0.07), 0.013, M.plastic, stand);

  // ── Delivery box on a rack over the tail ──
  let lid: THREE.Group | null = null;
  let boxInside: THREE.Object3D | null = null;
  if (opts.box !== false) {
    const b = SCOOTER.box;
    const zc = (b.z0 + b.z1) / 2;
    mesh(new RoundedBoxGeometry(0.36, 0.022, 0.4, 2, 0.008), M.plastic, group, 0, b.y0 - 0.012, zc); // rack plate
    for (const sx of [-1, 1]) {
      tube(v(sx * 0.15, 0.7, 0.6), v(sx * 0.15, b.y0 - 0.02, 0.62), 0.011, M.plastic, group);
      tube(v(sx * 0.14, 0.66, 0.88), v(sx * 0.15, b.y0 - 0.02, 0.95), 0.011, M.plastic, group);
    }
    const bodyH = b.y1 - b.y0 - 0.06;
    mesh(new RoundedBoxGeometry(b.x * 2, bodyH, b.z1 - b.z0, seg(3), 0.035), M.boxBody ?? M.paint, group, 0, b.y0 + bodyH / 2, zc, 0, 0, 0, 'box');
    lid = new THREE.Group();
    lid.name = 'lid';
    lid.position.set(0, b.y0 + bodyH, b.z1);
    group.add(lid);
    mesh(new RoundedBoxGeometry(b.x * 2 + 0.01, 0.07, b.z1 - b.z0 + 0.01, seg(3), 0.03), M.boxLid ?? M.plastic, lid, 0, 0.03, -(b.z1 - b.z0) / 2);
    boxInside = new THREE.Object3D();
    boxInside.name = 'boxInside';
    boxInside.position.set(0, b.y0 + 0.02, zc);
    group.add(boxInside);
  }
  return { group, steer, frontWheel, rearWheel, lid, stand, gripL, gripR, boxInside, geometries };
}
