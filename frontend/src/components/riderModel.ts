import * as THREE from 'three';
import type { Human } from './humans';
import { buildScooter, SCOOTER, STAND_UP } from '../street/scooter';
import { mergeStaticMeshes } from '../street/mergeStatic';
import { RiderRig, SEATED_STATES, SPOTS, type PoseOptions, type RiderState } from '../street/riderRig';

/**
 * Delivery scooter and rider, for the tracking map and the street scene. Real-world proportions in
 * metres, facing −Z, Y up, origin on the ground between the wheels. Everything that leans in a turn sits
 * under `lean`; the shadow and ring stay flat.
 *
 * The scooter is street/scooter.ts (an Indian step-through scooter with a delivery box); the rider is a
 * rigged Rocketbox person posed by street/riderRig.ts (seated on an explicit attachment rig, or on foot).
 *
 * Vehicle + pose API (for the street engine; all optional):
 *   setPose(state, {t, progress, walked})   idle | walking | carrying | mounting | riding | braking |
 *                                           stopped | dismounting | retrieving | loading | handover
 *   update(dt, {speed, distance, steer, lean, braking})   wheels, steering, lean, brake light, then the pose
 *   placePerson(worldPos, heading)          where the standing person is (walking / carrying / idle / handover)
 *   sideSpot() / boxSpot()                  world spot + heading where mounting starts / box access happens
 *   handAnchor(side) / boxAnchor() / parcelAnchor()   parcel attachment points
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

  // ── Rider rig API (street scene) ──
  /** Steering group (rotation.y = steering angle, + turns left). */
  steer: THREE.Group;
  /** Current pose state. */
  readonly state: RiderState;
  /** The rigged person, once seated (null before / with the built-in figure). */
  readonly person: Human | null;
  /** Select the pose state; `opts` drive time / progress / distance walked within it. */
  setPose: (state: RiderState, opts?: PoseOptions) => void;
  /**
   * Advance the vehicle and re-solve the pose. `distance` (odometer, metres) spins the wheels exactly;
   * else `speed` (m/s) integrates. `steer` (rad, + left) else derived from the yaw rate of `root`.
   * `lean` (rad, + leans left) else left as set on `lean.rotation.z`. `braking` else derived from deceleration.
   * The scooter never moves itself: keep `root` still in mounting / dismounting / retrieving / loading.
   */
  update: (dt: number, o?: { speed?: number; distance?: number; steer?: number; lean?: number; braking?: boolean }) => void;
  /** Standing person's world position and heading (person convention: yaw = atan2(dx, dz)). */
  placePerson: (world: THREE.Vector3, heading: number) => void;
  /** World spot + heading where the rider stands to get on / after getting off (kerb side, left). */
  sideSpot: () => { position: THREE.Vector3; heading: number };
  /** World spot + heading where the rider stands to open the box. */
  boxSpot: () => { position: THREE.Vector3; heading: number };
  /** Palm anchor (child of the hand bone): put the parcel's handle here. Null before a person is seated. */
  handAnchor: (side?: 'L' | 'R') => THREE.Object3D | null;
  /** Inside the delivery box, on its floor. */
  boxAnchor: () => THREE.Object3D;
  /** Where the parcel belongs right now: the right palm or the box (follows the state and progress). */
  parcelAnchor: () => THREE.Object3D;
  /** Box lid opening, 0..1, as the current state wants it (applied by update). */
  lidOpen: () => number;
  /** Dev: clipping report of the current pose (costly). */
  debugRig: () => Record<string, number> | null;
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

export function buildRider(): RiderModel {
  const disposables: Array<{ dispose: () => void }> = [];
  const track = <T extends { dispose: () => void }>(x: T) => (disposables.push(x), x);

  const paint = track(new THREE.MeshPhysicalMaterial({ color: '#2F6F57', metalness: 0.35, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.12 }));
  const plastic = track(new THREE.MeshStandardMaterial({ color: '#202422', roughness: 0.72, metalness: 0.05 }));
  const rubber = track(new THREE.MeshStandardMaterial({ color: '#141615', roughness: 0.95 }));
  const chrome = track(new THREE.MeshStandardMaterial({ color: '#d9dde0', metalness: 1, roughness: 0.18 }));
  const alloy = track(new THREE.MeshStandardMaterial({ color: '#9aa1a6', metalness: 0.85, roughness: 0.35 }));
  const seatMat = track(new THREE.MeshStandardMaterial({ color: '#2a1f1a', roughness: 0.62 }));
  const jacket = track(new THREE.MeshStandardMaterial({ color: BRAND, roughness: 0.78 }));
  const denim = track(new THREE.MeshStandardMaterial({ color: '#2b3a52', roughness: 0.85 }));
  const shoe = track(new THREE.MeshStandardMaterial({ color: '#1b1b1b', roughness: 0.6 }));
  const glove = track(new THREE.MeshStandardMaterial({ color: '#111', roughness: 0.7 }));
  const helmet = track(new THREE.MeshPhysicalMaterial({ color: '#f4f5f0', metalness: 0.1, roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.05 }));
  const visor = track(new THREE.MeshPhysicalMaterial({ color: '#0d1114', metalness: 0.6, roughness: 0.05, clearcoat: 1 }));
  const headlight = track(new THREE.MeshStandardMaterial({ color: '#fffbe8', emissive: new THREE.Color('#fff1b8'), emissiveIntensity: 2.2, roughness: 0.1 }));
  const brakeLight = track(new THREE.MeshStandardMaterial({ color: '#7a0c0c', emissive: new THREE.Color('#ff2a1a'), emissiveIntensity: 0.6, roughness: 0.3 }));
  const amber = track(new THREE.MeshStandardMaterial({ color: '#d98a16', emissive: new THREE.Color('#5a3304'), roughness: 0.3 }));
  const glass = track(new THREE.MeshStandardMaterial({ color: '#9fb7c4', roughness: 0.1, metalness: 0.2 }));
  const plate = track(new THREE.MeshStandardMaterial({ color: '#f2f2ee', roughness: 0.5 }));
  const logo = track(logoTexture());
  const boxBody = track(new THREE.MeshStandardMaterial({ map: logo, roughness: 0.55, metalness: 0.05 }));
  const boxLid = track(new THREE.MeshStandardMaterial({ color: '#E39A2B', roughness: 0.5, metalness: 0.05 }));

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
  at(mesh(new THREE.CircleGeometry(1, 40), shadowMat, root), 0, 0.01, 0, -Math.PI / 2).scale.set(0.5, 1.05, 1);
  const ringMat = track(new THREE.MeshBasicMaterial({ color: BRAND, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false }));
  const ring = at(mesh(new THREE.RingGeometry(1.15, 1.3, 64), ringMat, root), 0, 0.02, 0, -Math.PI / 2) as THREE.Mesh;

  const sc = buildScooter({ paint, plastic, rubber, chrome, alloy, seat: seatMat, headlight, brakeLight, amber, glass, boxBody, boxLid, plate }, { box: true, detail: 'hero' });
  sc.geometries.forEach(track);
  // 76 meshes → one per material per moving part (wheels, steering, lid keep their own groups).
  mergeStaticMeshes(sc.group).forEach(track);
  lean.add(sc.group);

  // Built-in figure (shown until the rigged person has loaded, and on the overview map without one):
  // capsules on the same attachment points as the rigged rider.
  const body = new THREE.Group();
  lean.add(body);
  const torso = new THREE.Group();
  torso.position.set(0, SCOOTER.seatTop + 0.1, 0.2);
  body.add(torso);
  root.updateMatrixWorld(true);
  const gL = root.worldToLocal(sc.gripL.getWorldPosition(new THREE.Vector3()));
  for (const sx of [-1, 1]) {
    const hip = v(sx * 0.1, SCOOTER.seatTop + 0.09, 0.2);
    const knee = v(sx * 0.15, SCOOTER.seatTop + 0.06, -0.19);
    const ankle = v(sx * 0.115, SCOOTER.floorTop + 0.08, -0.25);
    limb(hip, knee, 0.08, denim, body);
    limb(knee, ankle, 0.06, denim, body);
    at(mesh(new THREE.BoxGeometry(0.1, 0.07, 0.24), shoe, body), ankle.x, SCOOTER.floorTop + 0.035, ankle.z - 0.06);
    const shoulder = v(sx * 0.19, 1.4, 0.06);
    const hand = v(sx * SCOOTER.gripX, gL.y + 0.02, gL.z + 0.04);
    const elbow = v(sx * 0.29, 1.17, -0.08);
    limb(shoulder, elbow, 0.055, jacket, body);
    limb(elbow, hand, 0.048, jacket, body);
    at(mesh(new THREE.SphereGeometry(0.045, 12, 8), glove, body), hand.x, hand.y, hand.z);
  }
  const chest = at(mesh(new THREE.CapsuleGeometry(0.17, 0.32, 8, 16), jacket, torso), 0, 0.3, -0.05, -0.2, 0, 0);
  chest.scale.set(1.15, 1, 0.8);
  at(mesh(new THREE.SphereGeometry(0.14, 24, 16), helmet, torso), 0, 0.72, -0.12).scale.set(0.95, 1, 1.12);

  // Full-face helmet for the rigged rider, built as a unit ellipsoid (Y up, +Z forward); the rig fits it
  // to the head's measured extent. SphereGeometry: phi = π/2 faces +Z, theta = 0 is the top.
  const riderHelmet = new THREE.Group();
  mesh(new THREE.SphereGeometry(1, 32, 24, 0, Math.PI * 2, 0, Math.PI * 0.8), helmet, riderHelmet);
  mesh(new THREE.SphereGeometry(1.015, 32, 10, Math.PI * 0.2, Math.PI * 0.6, Math.PI * 0.36, Math.PI * 0.22), visor, riderHelmet);
  const stripe = mesh(new THREE.TorusGeometry(1.0, 0.018, 6, 40, Math.PI), boxLid, riderHelmet);
  stripe.rotation.set(0, Math.PI / 2, 0);

  root.traverse((x) => {
    x.frustumCulled = false;
  });
  riderHelmet.traverse((x) => {
    x.frustumCulled = false;
  });

  // Standing person holder (the scooter's ground frame: does not lean).
  const free = new THREE.Group();
  free.name = 'person';
  root.add(free);

  const builtIn = [...body.children];
  let seated: Human | null = null;
  let rig: RiderRig | null = null;
  let state: RiderState = 'riding';
  let opts: PoseOptions = {};
  const seat = (h: Human | null) => {
    if (seated) {
      seated.root.removeFromParent();
      riderHelmet.removeFromParent();
      rig?.helmetHolder.removeFromParent();
      rig?.palmL.removeFromParent();
      rig?.palmR.removeFromParent();
      rig = null;
    }
    seated = h;
    for (const c of builtIn) c.visible = !h;
    if (!h) return;
    h.shadow.visible = false;
    root.updateMatrixWorld(true);
    rig = new RiderRig(h, { lean, seated: body, free, gripL: sc.gripL, gripR: sc.gripR, solids: sc.group });
    // helmet-local X = head width (head Z), Y = head height (head X), Z = head depth (head Y); add padding.
    const half = rig.helmetFit.half;
    riderHelmet.scale.set(half.z + 0.035, half.x + 0.03, half.y + 0.035);
    riderHelmet.position.set(0, 0.012, -0.005);
    rig.helmetHolder.add(riderHelmet);
    rig.setPose(state, opts);
    rig.solve();
  };
  let posed = false;
  const poseSeated = (seconds: number, detailed = true) => {
    if (!rig || !body.visible || (!detailed && posed)) return;
    posed = true;
    if (!SEATED_STATES.has(state)) state = 'riding';
    opts = { ...opts, t: seconds };
    rig.setPose(state, opts);
    root.updateMatrixWorld(true);
    rig.solve();
  };

  // ── Vehicle animation ──
  let odo = 0;
  let lastDist: number | null = null;
  let steerAngle = 0;
  let lastYaw: number | null = null;
  let lastSpeed = 0;
  let braking = false;
  let lid = 0;
  let stand = 0;
  const k = (dt: number, rate: number) => (dt > 0 ? Math.min(1, dt * rate) : 1);
  const update: RiderModel['update'] = (dt, o = {}) => {
    const seatedNow = SEATED_STATES.has(state);
    const speed = seatedNow ? Math.max(0, o.speed ?? 0) : 0;
    // Wheels: exact from the odometer when given, else integrated speed. Static off the scooter.
    if (o.distance !== undefined) {
      if (lastDist !== null && seatedNow) odo += o.distance - lastDist;
      lastDist = o.distance;
    } else odo += speed * dt;
    sc.frontWheel.rotation.x = -odo / SCOOTER.rFront;
    sc.rearWheel.rotation.x = -odo / SCOOTER.rRear;
    // Steering: given, or from the yaw rate (bicycle model: tan δ = L·ω / v).
    const yaw = root.rotation.y;
    let want = 0;
    if (o.steer !== undefined) want = o.steer;
    else if (lastYaw !== null && dt > 0 && speed > 0.5) {
      const w = Math.atan2(Math.sin(yaw - lastYaw), Math.cos(yaw - lastYaw)) / dt;
      want = Math.atan((SCOOTER.wheelbase * w) / speed);
    }
    lastYaw = yaw;
    if (!seatedNow && state !== 'mounting' && state !== 'dismounting') want = 0.2; // parked: bars turned a little left
    want = THREE.MathUtils.clamp(want, -0.55, 0.55);
    steerAngle += (want - steerAngle) * k(dt, 6);
    sc.steer.rotation.y = steerAngle;
    // Lean: given, else as the caller set it; upright off the scooter.
    if (o.lean !== undefined && seatedNow) lean.rotation.z = -o.lean;
    if (!seatedNow) lean.rotation.z *= 1 - k(dt, 6);
    // Brake light: given, else from deceleration / state.
    const decel = dt > 0 ? (lastSpeed - speed) / dt : 0;
    lastSpeed = speed;
    braking = o.braking ?? (state === 'braking' || state === 'stopped' || (seatedNow && decel > 1.2));
    brakeLight.emissiveIntensity = braking ? 3.5 : 0.6;
    // Centre stand down while parked; box lid from the state.
    const p = opts.progress ?? 0;
    const wantStand = seatedNow ? 0 : state === 'mounting' ? 1 - THREE.MathUtils.smoothstep(p, 0.85, 1) : state === 'dismounting' ? THREE.MathUtils.smoothstep(p, 0.0, 0.15) : 1;
    stand += (wantStand - stand) * k(dt, 8);
    sc.stand.rotation.x = (1 - stand) * STAND_UP;
    lid = rig ? rig.lidOpen() : 0;
    if (sc.lid) sc.lid.rotation.x = lid * 1.9;
    if (rig) {
      rig.brake += ((braking && seatedNow ? 1 : 0) - rig.brake) * k(dt, 5);
      rig.setPose(state, opts);
      root.updateMatrixWorld(true);
      rig.solve(dt);
    }
  };
  sc.stand.rotation.x = STAND_UP;
  const setPose = (s: RiderState, o: PoseOptions = {}) => {
    state = s;
    opts = o;
    if (!SEATED_STATES.has(s)) body.visible = true;
    rig?.setPose(s, o);
  };
  const boxAnchor = () => sc.boxInside!;

  return {
    root,
    lean,
    wheels: [sc.frontWheel, sc.rearWheel],
    torso,
    body,
    ring,
    brakeLight,
    seat,
    poseSeated,
    steer: sc.steer,
    get state() {
      return state;
    },
    get person() {
      return seated;
    },
    setPose,
    update,
    placePerson: (w, heading) => rig?.placePerson(w, heading),
    sideSpot: () => (rig ? rig.spotWorld('side') : { position: root.localToWorld(SPOTS.side.clone()), heading: root.rotation.y + Math.PI }),
    boxSpot: () => (rig ? rig.spotWorld('box') : { position: root.localToWorld(SPOTS.box.clone()), heading: root.rotation.y + Math.PI / 2 }),
    handAnchor: (side = 'R') => (rig ? (side === 'R' ? rig.palmR : rig.palmL) : null),
    boxAnchor,
    parcelAnchor: () => (rig && rig.parcelInHand() ? rig.palmR : boxAnchor()),
    lidOpen: () => lid,
    debugRig: () => (rig ? rig.check() : null),
    dispose: () => {
      seat(null);
      disposables.forEach((d) => d.dispose());
    },
  };
}
