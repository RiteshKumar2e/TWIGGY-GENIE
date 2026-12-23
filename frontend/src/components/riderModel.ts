import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { Human } from './humans';

/**
 * Procedural delivery scooter and rider for the tracking map. Real-world proportions in metres,
 * facing −Z, Y up. Everything that leans in a turn sits under `lean`; the shadow and ring stay flat.
 */
export interface RiderModel {
  root: THREE.Group;
  lean: THREE.Group;
  wheels: THREE.Group[];
  torso: THREE.Group;
  /** The seated rider (not the scooter): hidden while the rider is off the scooter at a door. */
  body: THREE.Group;
  ring: THREE.Mesh;
  brakeLight: THREE.MeshStandardMaterial;
  /**
   * Seat a rigged person (humans.ts) on the scooter in place of the simple built-in rider: hands on
   * the grips, feet on the footboard, a helmet on. Null brings the built-in rider back.
   */
  seat: (h: Human | null) => void;
  /** Pose the seated person; `seconds` drives their idle breathing and small movements. */
  /** `detailed` false keeps the last pose: at overview zoom the hands are a few pixels and the IK is wasted. */
  poseSeated: (seconds: number, detailed?: boolean) => void;
  dispose: () => void;
}

const BRAND = '#3D4B41';

function logoTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = c.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#F5B544');
  grad.addColorStop(1, '#E39A2B');
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 256);
  g.fillStyle = 'rgba(255,255,255,0.92)';
  g.beginPath();
  g.arc(128, 104, 56, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = BRAND;
  g.font = '700 64px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('T', 128, 108);
  g.fillStyle = '#ffffff';
  g.font = '700 34px system-ui, sans-serif';
  g.fillText('twiggy', 128, 200);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Extrude a side profile (z, y pairs) across the vehicle's width, centred on x = 0. */
function sideBody(points: Array<[number, number]>, width: number, bevel: number): THREE.ExtrudeGeometry {
  const s = new THREE.Shape();
  s.moveTo(points[0]![0], points[0]![1]);
  for (let i = 1; i < points.length; i++) {
    const [z, y] = points[i]!;
    const [pz, py] = points[i - 1]!;
    s.quadraticCurveTo(pz, py, (pz + z) / 2, (py + y) / 2);
    s.lineTo(z, y);
  }
  s.closePath();
  const geo = new THREE.ExtrudeGeometry(s, { depth: width - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 4, curveSegments: 10 });
  // Shape x → model z, extrusion → model x.
  geo.rotateY(-Math.PI / 2);
  geo.translate((width - bevel * 2) / 2, 0, 0);
  geo.computeVertexNormals();
  return geo;
}

export function buildRider(): RiderModel {
  const disposables: Array<{ dispose: () => void }> = [];
  const track = <T extends { dispose: () => void }>(x: T) => (disposables.push(x), x);

  const paint = track(new THREE.MeshPhysicalMaterial({ color: '#2F6F57', metalness: 0.35, roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.12 }));
  const plastic = track(new THREE.MeshStandardMaterial({ color: '#202422', roughness: 0.75, metalness: 0.05 }));
  const rubber = track(new THREE.MeshStandardMaterial({ color: '#141615', roughness: 0.95 }));
  const chrome = track(new THREE.MeshStandardMaterial({ color: '#d9dde0', metalness: 1, roughness: 0.18 }));
  const alloy = track(new THREE.MeshStandardMaterial({ color: '#9aa1a6', metalness: 0.9, roughness: 0.32 }));
  const seatMat = track(new THREE.MeshStandardMaterial({ color: '#2a1f1a', roughness: 0.62 }));
  const jacket = track(new THREE.MeshStandardMaterial({ color: BRAND, roughness: 0.78 }));
  const reflective = track(new THREE.MeshStandardMaterial({ color: '#e8eee6', roughness: 0.3, metalness: 0.4, emissive: new THREE.Color('#5d6a5f'), emissiveIntensity: 0.25 }));
  const denim = track(new THREE.MeshStandardMaterial({ color: '#2b3a52', roughness: 0.85 }));
  const shoe = track(new THREE.MeshStandardMaterial({ color: '#1b1b1b', roughness: 0.6 }));
  const glove = track(new THREE.MeshStandardMaterial({ color: '#111', roughness: 0.7 }));
  const helmet = track(new THREE.MeshPhysicalMaterial({ color: '#f4f5f0', metalness: 0.1, roughness: 0.2, clearcoat: 1, clearcoatRoughness: 0.05 }));
  const visor = track(new THREE.MeshPhysicalMaterial({ color: '#0d1114', metalness: 0.6, roughness: 0.05, clearcoat: 1, transparent: true, opacity: 0.92 }));
  const headlight = track(new THREE.MeshStandardMaterial({ color: '#fffbe8', emissive: new THREE.Color('#fff1b8'), emissiveIntensity: 2.2, roughness: 0.1 }));
  const brakeLight = track(new THREE.MeshStandardMaterial({ color: '#7a0c0c', emissive: new THREE.Color('#ff2a1a'), emissiveIntensity: 0.6, roughness: 0.3 }));
  const logo = track(logoTexture());
  const boxMat = track(new THREE.MeshStandardMaterial({ map: logo, roughness: 0.55, metalness: 0.05 }));

  const root = new THREE.Group();
  const lean = new THREE.Group();
  root.add(lean);
  const mesh = (geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D = lean) => {
    track(geo);
    const m = new THREE.Mesh(geo, mat);
    parent.add(m);
    return m;
  };
  const at = (m: THREE.Object3D, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    return m;
  };
  /** A capsule spanning two points: limbs, fork legs. */
  const limb = (from: THREE.Vector3, to: THREE.Vector3, r: number, mat: THREE.Material, parent: THREE.Object3D = lean) => {
    const dir = new THREE.Vector3().subVectors(to, from);
    const len = dir.length();
    const m = mesh(new THREE.CapsuleGeometry(r, Math.max(0.001, len - r * 2 + r * 0.6), 6, 12), mat, parent);
    m.position.copy(from).addScaledVector(dir, 0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    return m;
  };
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

  // Ground contact shadow and pulsing locator ring (do not lean).
  const shadowMat = track(new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.28, depthWrite: false }));
  at(mesh(new THREE.CircleGeometry(1, 40), shadowMat, root), 0, 0.01, 0, -Math.PI / 2).scale.set(0.55, 1.05, 1);
  const ringMat = track(new THREE.MeshBasicMaterial({ color: BRAND, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false }));
  const ring = at(mesh(new THREE.RingGeometry(1.15, 1.3, 64), ringMat, root), 0, 0.02, 0, -Math.PI / 2) as THREE.Mesh;

  // Wheels: tyre, alloy rim with five spokes, brake disc. Axle along X.
  const wheel = (z: number) => {
    const g = new THREE.Group();
    g.position.set(0, 0.255, z);
    lean.add(g);
    at(mesh(new THREE.TorusGeometry(0.19, 0.065, 18, 40), rubber, g), 0, 0, 0, 0, Math.PI / 2, 0);
    at(mesh(new THREE.CylinderGeometry(0.135, 0.135, 0.07, 32), alloy, g), 0, 0, 0, 0, 0, Math.PI / 2);
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      at(mesh(new THREE.BoxGeometry(0.03, 0.15, 0.035), chrome, g), 0.045, Math.cos(a) * 0.065, Math.sin(a) * 0.065, a, 0, 0);
    }
    at(mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.012, 28), chrome, g), -0.05, 0, 0, 0, 0, Math.PI / 2);
    return g;
  };
  const front = wheel(-0.64);
  const rear = wheel(0.56);

  // Body panels: rear body under the seat and the front leg shield, extruded from side profiles.
  mesh(sideBody([[-0.18, 0.36], [0.2, 0.34], [0.62, 0.42], [0.86, 0.62], [0.78, 0.8], [0.3, 0.82], [-0.12, 0.62]], 0.46, 0.06), paint);
  mesh(sideBody([[-0.78, 0.4], [-0.5, 0.36], [-0.4, 0.62], [-0.46, 1.0], [-0.62, 1.08], [-0.8, 0.8]], 0.42, 0.05), paint);
  at(mesh(new RoundedBoxGeometry(0.34, 0.05, 0.44, 3, 0.02), plastic), 0, 0.34, -0.27); // floorboard
  at(mesh(new THREE.TorusGeometry(0.26, 0.035, 10, 24, Math.PI * 0.9), paint), 0, 0.27, -0.64, 0, Math.PI / 2, Math.PI * 0.05); // front mudguard
  at(mesh(new THREE.TorusGeometry(0.27, 0.03, 10, 24, Math.PI * 0.7), plastic), 0, 0.27, 0.56, 0, Math.PI / 2, Math.PI * 0.15); // rear hugger

  // Fork, handlebar, mirrors, lights.
  limb(v(0.09, 0.25, -0.64), v(0.07, 1.02, -0.6), 0.025, chrome);
  limb(v(-0.09, 0.25, -0.64), v(-0.07, 1.02, -0.6), 0.025, chrome);
  at(mesh(new THREE.CapsuleGeometry(0.075, 0.34, 6, 16), paint), 0, 1.1, -0.6, 0, 0, Math.PI / 2); // handlebar cover
  for (const s of [-1, 1]) {
    at(mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.13, 12), rubber), s * 0.33, 1.1, -0.6, 0, 0, Math.PI / 2); // grips
    limb(v(s * 0.22, 1.13, -0.6), v(s * 0.3, 1.34, -0.56), 0.008, chrome);
    at(mesh(new THREE.SphereGeometry(0.06, 16, 12), plastic), s * 0.31, 1.36, -0.56).scale.set(1, 0.65, 0.35);
  }
  at(mesh(new THREE.SphereGeometry(0.09, 24, 16), headlight), 0, 1.06, -0.69).scale.set(1.2, 0.75, 0.5);
  at(mesh(new THREE.SphereGeometry(0.05, 16, 12), headlight), 0, 0.72, -0.8).scale.set(1.4, 0.6, 0.5);
  at(mesh(new RoundedBoxGeometry(0.22, 0.06, 0.04, 2, 0.015), brakeLight), 0, 0.68, 0.88);
  // Seat and exhaust.
  at(mesh(new THREE.CapsuleGeometry(0.13, 0.5, 6, 16), seatMat), 0, 0.87, 0.34, Math.PI / 2, 0, 0).scale.set(1.35, 1, 0.45);
  limb(v(0.2, 0.3, 0.3), v(0.2, 0.36, 0.86), 0.045, chrome);

  // Delivery box on a rack.
  at(mesh(new RoundedBoxGeometry(0.34, 0.03, 0.34, 2, 0.01), plastic), 0, 0.92, 0.74);
  at(mesh(new RoundedBoxGeometry(0.5, 0.46, 0.46, 4, 0.05), boxMat), 0, 1.17, 0.76);

  // Rider, seated and leaning slightly forward. The torso group sways a little at speed.
  const body = new THREE.Group();
  lean.add(body);
  const torso = new THREE.Group();
  torso.position.set(0, 0.95, 0.3);
  body.add(torso);
  const hipL = v(0.12, 0.95, 0.28);
  const hipR = v(-0.12, 0.95, 0.28);
  const kneeL = v(0.17, 1.02, -0.12);
  const kneeR = v(-0.17, 1.02, -0.12);
  const ankleL = v(0.15, 0.45, -0.22);
  const ankleR = v(-0.15, 0.45, -0.22);
  limb(hipL, kneeL, 0.085, denim, body);
  limb(hipR, kneeR, 0.085, denim, body);
  limb(kneeL, ankleL, 0.065, denim, body);
  limb(kneeR, ankleR, 0.065, denim, body);
  for (const a of [ankleL, ankleR]) at(mesh(new RoundedBoxGeometry(0.11, 0.08, 0.24, 2, 0.03), shoe, body), a.x, 0.4, a.z - 0.05);
  // Torso, in torso-local space (origin at the hips).
  const chest = at(mesh(new THREE.CapsuleGeometry(0.18, 0.34, 8, 18), jacket, torso), 0, 0.3, -0.06, -0.32, 0, 0);
  chest.scale.set(1.15, 1, 0.82);
  at(mesh(new THREE.TorusGeometry(0.19, 0.018, 8, 32), reflective, torso), 0, 0.36, -0.08, Math.PI / 2 - 0.32, 0, 0).scale.set(1.15, 0.82, 1);
  // Arms reach from the shoulders to the grips (both in lean space, so they track the handlebar).
  for (const s of [-1, 1]) {
    const shoulder = v(s * 0.21, 1.43, 0.14);
    const elbow = v(s * 0.3, 1.24, -0.2);
    const hand = v(s * 0.33, 1.11, -0.58);
    limb(shoulder, elbow, 0.058, jacket, body);
    limb(elbow, hand, 0.05, jacket, body);
    at(mesh(new THREE.SphereGeometry(0.05, 14, 10), glove, body), hand.x, hand.y, hand.z);
  }
  // Head and helmet.
  at(mesh(new THREE.CylinderGeometry(0.05, 0.06, 0.1, 12), jacket, torso), 0, 0.6, -0.17, -0.3, 0, 0);
  at(mesh(new THREE.SphereGeometry(0.155, 32, 24), helmet, torso), 0, 0.75, -0.2).scale.set(0.95, 1, 1.12);
  // Visor: a band of the helmet sphere centred on the front (phi = −π/2 faces −Z).
  at(mesh(new THREE.SphereGeometry(0.158, 32, 16, -Math.PI / 2 - Math.PI * 0.3, Math.PI * 0.6, Math.PI * 0.33, Math.PI * 0.28), visor, torso), 0, 0.75, -0.2).scale.set(0.96, 1, 1.13);
  at(mesh(new THREE.BoxGeometry(0.02, 0.05, 0.3), track(new THREE.MeshStandardMaterial({ color: BRAND, roughness: 0.4 })), torso), 0, 0.9, -0.2);

  for (const o of [root]) o.traverse((x) => { x.frustumCulled = false; });

  // A helmet for the rigged rider, fitted to their head bone when seated.
  const riderHelmet = new THREE.Group();
  at(mesh(new THREE.SphereGeometry(0.15, 32, 24), helmet, riderHelmet), 0, 0, 0).scale.set(0.95, 1, 1.1);
  at(mesh(new THREE.SphereGeometry(0.153, 32, 16, -Math.PI / 2 - Math.PI * 0.3, Math.PI * 0.6, Math.PI * 0.33, Math.PI * 0.28), visor, riderHelmet), 0, 0, 0).scale.set(0.96, 1, 1.11);
  at(mesh(new THREE.BoxGeometry(0.02, 0.05, 0.29), track(new THREE.MeshStandardMaterial({ color: BRAND, roughness: 0.4 })), riderHelmet), 0, 0.145, 0);
  riderHelmet.traverse((x) => { x.frustumCulled = false; });

  const builtIn = [...body.children];
  let seated: Human | null = null;
  const grip = new THREE.Vector3();
  const axisX = new THREE.Vector3();
  const origin = new THREE.Vector3();
  const SIT_HIP = 0.59; // pelvis height in the sitting clip
  const seat = (h: Human | null) => {
    if (seated) {
      body.remove(seated.root);
      riderHelmet.removeFromParent();
    }
    seated = h;
    for (const c of builtIn) c.visible = !h;
    if (!h) return;
    // The person faces +Z; the scooter faces −Z.
    h.root.rotation.set(0, Math.PI, 0);
    h.root.position.set(0, 0.97 - SIT_HIP, 0.14);
    h.shadow.visible = false;
    body.add(h.root);
    h.pose([{ clip: 'sit_chair_idle_neutral', time: 0, weight: 1 }]);
    root.updateMatrixWorld(true);
    h.head.getWorldPosition(grip);
    riderHelmet.position.copy(root.worldToLocal(grip)).add(new THREE.Vector3(0, 0.075, 0.01));
    riderHelmet.rotation.set(0, 0, 0);
    root.add(riderHelmet);
    h.head.attach(riderHelmet);
  };
  let posed: Human | null = null;
  const poseSeated = (seconds: number, detailed = true) => {
    const h = seated;
    if (!h || !body.visible || (!detailed && posed === h)) return;
    posed = h;
    h.pose([{ clip: 'sit_chair_idle_neutral', time: seconds, weight: 1 }]);
    // Lean the upper body forward over the handlebar, as a scooter rider sits (about 26°).
    h.turn('Bip01 Spine', lean.localToWorld(axisX.set(1, 0, 0)).sub(lean.localToWorld(origin.set(0, 0, 0))).normalize(), -0.45);
    // Facing −Z, the person's left hand is on the −X grip.
    for (const [side, x] of [['L', -0.33], ['R', 0.33]] as const) {
      lean.localToWorld(grip.set(x, 1.1, -0.6));
      h.reach(side, grip);
    }
  };

  return {
    root,
    lean,
    wheels: [front, rear],
    torso,
    body,
    ring,
    brakeLight,
    seat,
    poseSeated,
    dispose: () => {
      seat(null);
      disposables.forEach((d) => d.dispose());
    },
  };
}
