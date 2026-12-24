/**
 * Rider rig: poses a rigged Rocketbox person (components/humans.ts) on and around the delivery scooter.
 *
 * A walking human cannot become a seated rider by playing a chair clip, so the seated pose is solved
 * every frame from an explicit attachment rig in scooter-local coordinates (street/scooter.ts SCOOTER):
 *   pelvis → seat, wrists → grips (which follow the steering), ankles → footboard, helmet → head.
 * Legs and arms use analytic two-bone IK with an explicit hinge (knee / elbow) plane, so knees point
 * forward and elbows out-back; feet are set flat on the board, hands closed over the grips.
 *
 * Calibration (once per person): bone lengths, ankle height and foot orientation from the standing idle
 * pose, the head's extent from its skinned vertices (helmet fit), and how far the buttocks sit below
 * the pelvis joint (so the rider sits ON the seat surface, not above or inside it).
 *
 * Frames: the person faces +Z in their own root (left at +X); the scooter faces −Z (left at −X).
 */
import * as THREE from 'three';
import type { Human } from '../components/humans';
import { SCOOTER } from './scooter';

export type RiderState =
  | 'idle' // standing beside the parked scooter (or where placePerson put them)
  | 'walking'
  | 'carrying' // walking with the parcel in the right hand
  | 'mounting' // progress 0→1: standing at sideSpot → seated
  | 'riding'
  | 'braking'
  | 'stopped' // seated, left foot down on the road
  | 'dismounting' // progress 0→1: seated → standing at sideSpot
  | 'retrieving' // progress 0→1: at boxSpot, lid opens, parcel comes out into the right hand, lid closes
  | 'loading' // progress 0→1: the reverse: parcel from the right hand into the box
  | 'handover'; // progress 0→1: right arm extends the parcel forward, then returns

export const SEATED_STATES: ReadonlySet<RiderState> = new Set<RiderState>(['riding', 'braking', 'stopped']);
/** States in which the person stands on the ground, positioned by the rig or by placePerson. */
export const ON_FOOT_STATES: ReadonlySet<RiderState> = new Set<RiderState>(['idle', 'walking', 'carrying', 'retrieving', 'loading', 'handover']);

export interface PoseOptions {
  /** Seconds since the state began (idle sway, foot-down timing, …). */
  t?: number;
  /** 0..1 through mounting / dismounting / retrieving / loading / handover. */
  progress?: number;
  /** Metres walked so far (walking / carrying): the walk cycle follows the ground covered. */
  walked?: number;
}

export interface RigFrame {
  /** The scooter-local frame (it leans with the scooter). */
  lean: THREE.Object3D;
  /** Where the seated person is parented (inside `lean`). */
  seated: THREE.Object3D;
  /** Where the standing person is parented (the scooter's ground frame, does not lean). */
  free: THREE.Object3D;
  gripL: THREE.Object3D;
  gripR: THREE.Object3D;
  /** The scooter's meshes, for the dev clipping check (raycast parity test). */
  solids?: THREE.Object3D;
}

/** Scooter-local spots (ground frame). */
export const SPOTS = {
  /** Where the rider stands to get on / after getting off: kerb (left) side, by the footboard, facing forward. */
  side: new THREE.Vector3(-0.58, 0, -0.1),
  /** Where the rider stands to use the box: left of the box, facing it (+X). */
  box: new THREE.Vector3(-0.66, 0, 0.82),
};
/** Seat contact point (centre of the buttocks on the seat surface). */
const SEAT_Z = 0.2;
const FOOT_X = 0.115;
const FOOT_Z = -0.25;
/** Forward lean of the upper body while riding (rad). */
const RIDE_LEAN = 0.2;
/**
 * Steering: the shoulders yaw this fraction of the handlebar angle toward the turn (the grip on the
 * outside of the turn moves forward, out of a square-shouldered reach), spread down the spine; the neck
 * takes back part of it, so the head turns into the turn a little less than the shoulders.
 */
const TORSO_YAW = 0.55;
const NECK_UNYAW = 0.5;
/** Largest forward roll of a shoulder (clavicle) to reach a grip still beyond the arm (rad). */
const CLAVICLE_REACH = 0.45;
/** Arms reach at most this fraction of their full length (a locked-straight elbow looks wrong). */
const ARM_REACH = 0.97;
/** Extra forward lean / shoulder yaw the rider may add to reach the grips (rad); see reachBody. */
const REACH_LEAN_MAX = 0.3;
const REACH_YAW_MAX = 0.55;

type Side = 'L' | 'R';
interface Limb {
  upper: THREE.Object3D;
  lower: THREE.Object3D;
  end: THREE.Object3D;
  a: number;
  b: number;
  /** Sign relating cross(upperDir, lowerDir) to the upper bone's local Z (its hinge axis). */
  s: number;
}

const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _z = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const smooth = THREE.MathUtils.smoothstep;
const lerp = THREE.MathUtils.lerp;

function worldPos(o: THREE.Object3D, out = new THREE.Vector3()) {
  return o.getWorldPosition(out);
}
/** Set a bone's world rotation (parents' matrices must be current); updates its subtree. */
function setWorldQuat(bone: THREE.Object3D, q: THREE.Quaternion) {
  bone.parent!.getWorldQuaternion(_q2);
  bone.quaternion.copy(_q2.invert().multiply(q));
  bone.updateMatrixWorld(true);
}
/** World rotation whose local X is `x` and local Z is (as near as possible) `z`. */
function basis(x: THREE.Vector3, z: THREE.Vector3, out: THREE.Quaternion) {
  _x.copy(x).normalize();
  _z.copy(z).addScaledVector(_x, -_z.dot(_x)).normalize();
  _y.crossVectors(_z, _x);
  _m.makeBasis(_x, _y, _z);
  return out.setFromRotationMatrix(_m);
}

export class RiderRig {
  readonly h: Human;
  readonly f: RigFrame;
  state: RiderState = 'riding';
  opts: PoseOptions = {};
  /** Helmet group, fitted to the head bone (added by the rig). */
  readonly helmetHolder = new THREE.Group();
  /** The parcel attachment on the right palm. */
  readonly palmR = new THREE.Object3D();
  readonly palmL = new THREE.Object3D();
  private readonly limbs: Record<'legL' | 'legR' | 'armL' | 'armR', Limb>;
  private readonly fingers: Record<Side, THREE.Object3D[][]>;
  private readonly pelvis: THREE.Object3D;
  private ankleH = 0.08;
  private readonly footRel: Record<Side, THREE.Quaternion> = { L: new THREE.Quaternion(), R: new THREE.Quaternion() };
  private readonly footIdle: Record<Side, THREE.Vector3> = { L: new THREE.Vector3(), R: new THREE.Vector3() };
  private pelvisIdleY = 0.9;
  /** Pelvis joint height above the seat surface, measured from the skinned mesh. */
  private sitAbove = 0.1;
  /** Measured gap between the soles and the footboard with the idle ankle height (subtracted). */
  private soleLift = 0;
  private freeYaw = Math.PI;
  private readonly freePos = new THREE.Vector3().copy(SPOTS.side);
  /** Last braking amount (0..1), smoothed by the owner. */
  brake = 0;
  /** Stand-still foot-down amount, 0..1 (smoothed in update). */
  private footDown = 0;
  /** Helmet half extents in head-local axes (for the clipping report). */
  helmetFit = { centre: new THREE.Vector3(), half: new THREE.Vector3() };

  constructor(h: Human, f: RigFrame) {
    this.h = h;
    this.f = f;
    const B = (n: string) => h.bone(n);
    const limb = (u: string, l: string, e: string): Limb => ({ upper: B(u), lower: B(l), end: B(e), a: 0, b: 0, s: 1 });
    this.limbs = {
      legL: limb('Bip01 L Thigh', 'Bip01 L Calf', 'Bip01 L Foot'),
      legR: limb('Bip01 R Thigh', 'Bip01 R Calf', 'Bip01 R Foot'),
      armL: limb('Bip01 L UpperArm', 'Bip01 L Forearm', 'Bip01 L Hand'),
      armR: limb('Bip01 R UpperArm', 'Bip01 R Forearm', 'Bip01 R Hand'),
    };
    const fing = (s: Side) => [1, 2, 3, 4].map((i) => [`Bip01 ${s} Finger${i}`, `Bip01 ${s} Finger${i}1`, `Bip01 ${s} Finger${i}2`].map(B));
    this.fingers = { L: fing('L'), R: fing('R') };
    this.pelvis = B('Bip01 Pelvis');
    // Palm anchors: a little along the hand and toward the palm (+Y is the palm side of the hand bone).
    this.palmR.position.set(0.075, 0.03, 0);
    this.palmL.position.set(0.075, 0.03, 0);
    h.handR.add(this.palmR);
    h.handL.add(this.palmL);
    this.calibrate();
  }

  // ───────────────────────── calibration ─────────────────────────
  private calibrate() {
    const h = this.h;
    h.root.removeFromParent();
    this.f.free.add(h.root);
    h.root.position.set(0, 0, 0);
    h.root.rotation.set(0, 0, 0);
    h.pose([{ clip: 'idle_neutral', time: 0, weight: 1 }]);
    h.root.updateMatrixWorld(true);
    const toRoot = (o: THREE.Object3D, out = new THREE.Vector3()) => h.root.worldToLocal(worldPos(o, out));
    for (const l of Object.values(this.limbs)) {
      const p0 = worldPos(l.upper, new THREE.Vector3());
      const p1 = worldPos(l.lower, new THREE.Vector3());
      const p2 = worldPos(l.end, new THREE.Vector3());
      l.a = p0.distanceTo(p1);
      l.b = p1.distanceTo(p2);
      const c = new THREE.Vector3().crossVectors(_v.subVectors(p1, p0), _w.subVectors(p2, p1));
      const z = new THREE.Vector3(0, 0, 1).applyQuaternion(l.upper.getWorldQuaternion(_q));
      l.s = c.dot(z) >= 0 ? 1 : -1;
    }
    const rootQ = h.root.getWorldQuaternion(new THREE.Quaternion()).invert();
    for (const s of ['L', 'R'] as const) {
      const foot = s === 'L' ? this.limbs.legL.end : this.limbs.legR.end;
      toRoot(foot, this.footIdle[s]);
      this.footRel[s].copy(rootQ).multiply(foot.getWorldQuaternion(_q));
    }
    this.ankleH = (this.footIdle.L.y + this.footIdle.R.y) / 2;
    this.pelvisIdleY = toRoot(this.pelvis).y;
    this.fitHelmet();
    this.calibrateSeat();
  }

  /** Skinned vertex positions (world) with the total weight of a bone set, for fitting. */
  private skinned(boneSet: Set<THREE.Object3D> | null, minWeight: number, each: (p: THREE.Vector3) => void) {
    this.h.root.traverse((o) => {
      const sk = o as THREE.SkinnedMesh;
      if (!sk.isSkinnedMesh) return;
      const pos = sk.geometry.attributes.position!;
      const si = sk.geometry.attributes.skinIndex!;
      const sw = sk.geometry.attributes.skinWeight!;
      sk.skeleton.update();
      const p = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        if (boneSet) {
          let w = 0;
          for (let k = 0; k < 4; k++) if (boneSet.has(sk.skeleton.bones[si.getComponent(i, k)]!)) w += sw.getComponent(i, k);
          if (w < minWeight) continue;
        }
        sk.getVertexPosition(i, p);
        p.applyMatrix4(sk.matrixWorld);
        each(p);
      }
    });
  }

  /** Fit a full-face helmet to the head: head-bone-local bounding box of the head's skinned vertices. */
  private fitHelmet() {
    const head = this.h.head;
    const set = new Set<THREE.Object3D>();
    head.traverse((o) => set.add(o));
    const box = new THREE.Box3();
    const inv = new THREE.Matrix4().copy(head.matrixWorld).invert();
    this.skinned(set, 0.5, (p) => box.expandByPoint(p.applyMatrix4(inv)));
    if (box.isEmpty()) box.set(new THREE.Vector3(-0.02, -0.1, -0.08), new THREE.Vector3(0.22, 0.13, 0.08));
    box.getCenter(this.helmetFit.centre);
    box.getSize(this.helmetFit.half).multiplyScalar(0.5);
    // Head-local axes: X up the head, Y toward the face, Z sideways. The helmet is built Y-up, Z-forward.
    this.helmetHolder.position.copy(this.helmetFit.centre);
    this.helmetHolder.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0)));
    head.add(this.helmetHolder);
  }

  /** Measure how far below the pelvis joint the buttocks reach in the seated pose. */
  private calibrateSeat() {
    const set = new Set<THREE.Object3D>();
    this.pelvis.traverse((o) => {
      if (/Pelvis|Thigh|Spine$/.test(o.name)) set.add(o);
    });
    this.sitAbove = 0.1;
    this.state = 'riding';
    this.f.lean.updateMatrixWorld(true);
    for (let i = 0; i < 2; i++) {
      this.solve();
      const inv = new THREE.Matrix4().copy(this.f.lean.matrixWorld).invert();
      let minY = Infinity;
      this.skinned(set, 0.5, (p) => {
        p.applyMatrix4(inv);
        if (Math.abs(p.x) < SCOOTER.seat.halfWidth && p.z > SCOOTER.seat.z0 + 0.06 && p.z < SCOOTER.seat.z1) minY = Math.min(minY, p.y);
      });
      if (!Number.isFinite(minY)) break;
      // Sink 1.2 cm into the cushion.
      this.sitAbove += SCOOTER.seatTop - 0.012 - minY;
    }
    // Soles flat on the footboard: measure the lowest foot vertex and take up the gap.
    const feet = new Set<THREE.Object3D>();
    this.limbs.legL.end.traverse((o) => feet.add(o));
    this.limbs.legR.end.traverse((o) => feet.add(o));
    for (let i = 0; i < 2; i++) {
      this.solve();
      const inv = new THREE.Matrix4().copy(this.f.lean.matrixWorld).invert();
      let minY = Infinity;
      this.skinned(feet, 0.5, (p) => (minY = Math.min(minY, p.applyMatrix4(inv).y)));
      if (!Number.isFinite(minY)) break;
      this.soleLift += minY - SCOOTER.floorTop - 0.002;
    }
  }

  // ───────────────────────── public ─────────────────────────
  setPose(state: RiderState, opts: PoseOptions = {}) {
    this.state = state;
    this.opts = opts;
  }

  /** Put the standing person at a WORLD position, facing a world heading (person convention: +Z forward, yaw = atan2(dx, dz)). */
  placePerson(world: THREE.Vector3, heading: number) {
    this.f.free.updateMatrixWorld(true);
    this.freePos.copy(world);
    this.f.free.worldToLocal(this.freePos);
    this.freePos.y = Math.max(this.freePos.y, 0);
    const q = this.f.free.getWorldQuaternion(_q);
    const yawFree = new THREE.Euler().setFromQuaternion(q, 'YXZ').y;
    this.freeYaw = heading - yawFree;
  }

  /** World position and person heading of a scooter spot. */
  spotWorld(which: keyof typeof SPOTS, out = new THREE.Vector3()): { position: THREE.Vector3; heading: number } {
    this.f.free.updateMatrixWorld(true);
    out.copy(SPOTS[which]);
    this.f.free.localToWorld(out);
    const yawFree = new THREE.Euler().setFromQuaternion(this.f.free.getWorldQuaternion(_q), 'YXZ').y;
    return { position: out, heading: yawFree + (which === 'side' ? Math.PI : Math.PI / 2) };
  }

  /** Solve the pose for the current state. Call after the scooter (steering, lean) is updated. */
  solve(dt = 0) {
    const st = this.state;
    const p = THREE.MathUtils.clamp(this.opts.progress ?? 0, 0, 1);
    const t = this.opts.t ?? 0;
    const down = st === 'stopped' ? 1 : 0;
    this.footDown += (down - this.footDown) * (dt > 0 ? Math.min(1, dt * 4) : 1);
    if (SEATED_STATES.has(st)) return this.solveSeated(1, t);
    if (st === 'mounting') return this.solveSeated(p, t);
    if (st === 'dismounting') return this.solveSeated(1 - p, t);
    this.solveFree(st, p, t);
  }

  // ───────────────────────── seated / mounting ─────────────────────────
  /** `m` = 1 seated; 0 standing at the side spot about to get on; in between, mounting. */
  private solveSeated(m: number, t: number) {
    const h = this.h;
    const f = this.f;
    if (h.root.parent !== f.seated) {
      h.root.removeFromParent();
      f.seated.add(h.root);
    }
    h.pose([{ clip: 'idle_neutral', time: m < 1 ? 0 : 0.5, weight: 1 }]);
    f.lean.updateMatrixWorld(true);
    // Phases of getting on a step-through scooter from the left: reach for the grips, step the right foot
    // across the footboard, sit down, put the left foot up, lean forward.
    const reach = smooth(m, 0.0, 0.25);
    const step = smooth(m, 0.12, 0.45);
    const sit = smooth(m, 0.42, 0.8);
    const leftUp = smooth(m, 0.62, 0.92);
    const leanIn = smooth(m, 0.75, 1);
    // Root yaw: from where the person last faced to straight ahead.
    const yaw = lerp(this.freeYaw, Math.PI, smooth(m, 0, 0.2));
    h.root.rotation.set(0, yaw, 0);
    // Pelvis target (scooter-local).
    const seatP = new THREE.Vector3(0, SCOOTER.seatTop + this.sitAbove, SEAT_Z);
    const standP = new THREE.Vector3(SPOTS.side.x + 0.08, this.pelvisIdleY, SPOTS.side.z);
    const straddleP = new THREE.Vector3(-0.1, this.pelvisIdleY - 0.07, -0.05);
    const P = standP.clone().lerp(straddleP, step).lerp(seatP, sit);
    if (m >= 1) P.copy(seatP);
    // Breathing.
    P.y += Math.sin(t * 1.6) * 0.003 * m;
    h.root.position.set(0, 0, 0);
    h.root.updateMatrixWorld(true);
    const pel = f.seated.worldToLocal(worldPos(this.pelvis, _v));
    h.root.position.set(P.x - pel.x, P.y - pel.y, P.z - pel.z);
    h.root.updateMatrixWorld(true);

    // Upper body: lean forward over the bars (more when braking), keep the head level.
    const latX = _w.set(1, 0, 0).transformDirection(f.lean.matrixWorld).clone();
    // Standing still with a foot on the road the rider sits up (no braking crouch).
    const fd = smooth(this.footDown, 0, 1);
    const lean = (RIDE_LEAN * (1 - 0.6 * fd) + 0.07 * this.brake * (1 - fd)) * leanIn +0.1 * (sit - leanIn) * (1 - leanIn) + 0.15 * (step * (1 - sit));
    h.turn('Bip01 Spine', latX, -lean * 0.5);
    h.turn('Bip01 Spine1', latX, -lean * 0.3);
    h.turn('Bip01 Spine2', latX, -lean * 0.2);
    h.turn('Bip01 Neck', latX, lean * 0.45);
    h.turn('Bip01 Head', latX, lean * 0.4);
    // Into the turn: shoulders follow the handlebar (more once fully seated and riding).
    const torsoYaw = this.steerAngle() * TORSO_YAW * leanIn;
    if (torsoYaw !== 0) {
      const upW = _v.set(0, 1, 0).transformDirection(f.lean.matrixWorld).clone();
      h.turn('Bip01 Spine', upW, torsoYaw * 0.4);
      h.turn('Bip01 Spine1', upW, torsoYaw * 0.35);
      h.turn('Bip01 Spine2', upW, torsoYaw * 0.25);
      h.turn('Bip01 Neck', upW, -torsoYaw * NECK_UNYAW);
    }
    h.root.updateMatrixWorld(true);
    if (reach > 0) this.reachBody(latX, leanIn);

    const L2W = (x: number, y: number, z: number, out = new THREE.Vector3()) => f.lean.localToWorld(out.set(x, y, z));
    const dirW = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).transformDirection(f.lean.matrixWorld);
    const rootQ = h.root.getWorldQuaternion(new THREE.Quaternion());
    const ah = this.ankleH;
    const fy = SCOOTER.floorTop + ah - this.soleLift;

    // Legs. Ground spots under the standing feet (scooter-local), the footboard spots, the stand-still spot.
    for (const s of ['L', 'R'] as const) {
      const sx = s === 'L' ? -1 : 1;
      const limb = s === 'L' ? this.limbs.legL : this.limbs.legR;
      const ground = new THREE.Vector3(SPOTS.side.x + 0.08 + sx * 0.11, ah, SPOTS.side.z - 0.02);
      const board = new THREE.Vector3(sx * FOOT_X, fy, FOOT_Z);
      const T = new THREE.Vector3();
      if (s === 'R') {
        // Right foot: lifted across the footboard (an arc over its left edge) during `step`.
        T.copy(ground).lerp(board, step);
        T.y += Math.sin(Math.PI * step) * 0.28;
        if (step >= 1) T.copy(board);
      } else {
        // Left foot: shuffles in beside the footboard while stepping, up onto it after sitting.
        const near = new THREE.Vector3(-0.31, ah, -0.12);
        T.copy(ground).lerp(near, step).lerp(board, leftUp);
        T.y += Math.sin(Math.PI * leftUp) * 0.12;
        if (this.footDown > 0 && m >= 1) {
          const roadL = new THREE.Vector3(-0.4, ah, -0.12);
          T.lerp(roadL, smooth(this.footDown, 0, 1));
        }
      }
      // Knees forward (and slightly out) when seated; forward when standing.
      const pole = dirW(sx * 0.3, 0.2 + 0.3 * sit, -1);
      this.twoBone(limb, L2W(T.x, T.y, T.z), pole);
      // Feet flat, toes forward and slightly out.
      _q.setFromAxisAngle(_w.set(0, 1, 0), -sx * 0.12);
      setWorldQuat(limb.end, _q2.copy(rootQ).multiply(this.footRel[s]).premultiply(_q));
    }

    // Arms: wrists to the grips, hands closed over them.
    if (reach > 0) {
      for (const s of ['L', 'R'] as const) {
        const sx = s === 'L' ? -1 : 1;
        const limb = s === 'L' ? this.limbs.armL : this.limbs.armR;
        const grip = s === 'L' ? f.gripL : f.gripR;
        const save = [limb.upper, limb.lower, limb.end].map((b) => b.quaternion.clone());
        // Hand frame: fingers forward, a little down and out; palm facing down onto the grip.
        const { fingers, palm, wrist } = this.gripHand(s, grip);
        const pole = dirW(sx * 0.6, -0.55, 0.55);
        this.reachShoulder(s, limb, wrist);
        this.twoBone(limb, wrist, pole);
        const handQ = new THREE.Quaternion();
        // Hand bone: X along the fingers, Y toward the palm → Z = X × Y.
        basis(fingers, _v.crossVectors(fingers, palm), handQ);
        setWorldQuat(limb.end, handQ);
        if (reach < 1) this.blend(limb, save, reach);
        this.curl(s, reach);
      }
    }
  }

  // ───────────────────────── on foot ─────────────────────────
  private solveFree(st: RiderState, p: number, t: number) {
    const h = this.h;
    const f = this.f;
    if (h.root.parent !== f.free) {
      h.root.removeFromParent();
      f.free.add(h.root);
    }
    let pos = this.freePos;
    let yaw = this.freeYaw;
    if (st === 'retrieving' || st === 'loading') {
      pos = SPOTS.box;
      yaw = Math.PI / 2;
    }
    h.root.position.copy(pos);
    h.root.rotation.set(0, yaw, 0);
    const walking = st === 'walking' || st === 'carrying';
    const walked = this.opts.walked ?? 0;
    if (walking) h.pose([{ clip: 'walk_neutral', time: h.walkTime('walk_neutral', walked), weight: 1 }]);
    else h.pose([{ clip: 'idle_neutral', time: t, weight: 1 }]);
    h.root.updateMatrixWorld(true);
    const R2W = (x: number, y: number, z: number) => h.root.localToWorld(new THREE.Vector3(x, y, z));
    const rdir = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).transformDirection(h.root.matrixWorld);
    // Person-local: left +X, forward +Z. The right hand is at −X.
    const carryR = (swing: number) => R2W(-0.2, 0.74 + Math.abs(swing) * 0.01, 0.06 + swing * 0.05);
    const holdR = (target: THREE.Vector3, w = 1) => {
      const limb = this.limbs.armR;
      const save = [limb.upper, limb.lower, limb.end].map((b) => b.quaternion.clone());
      this.twoBone(limb, target, rdir(-0.5, -0.3, -0.6));
      if (w < 1) this.blend(limb, save, w);
      this.curl('R', 0.8 * w);
    };
    if (st === 'carrying') {
      const phase = h.walkTime('walk_neutral', walked) / h.duration('walk_neutral');
      holdR(carryR(Math.sin(phase * Math.PI * 2) * 0.5));
    } else if (st === 'handover') {
      // Lift the parcel forward to chest height (0→0.45), hold, lower the empty hand (0.6→1).
      const out = smooth(p, 0.05, 0.4) * (1 - smooth(p, 0.6, 0.95));
      const target = carryR(0).lerp(R2W(-0.08, 1.08, 0.42), out);
      holdR(target, p < 0.95 ? 1 : 1 - smooth(p, 0.95, 1));
    } else if (st === 'retrieving' || st === 'loading') {
      // Box mouth in person-local terms: the person faces the box (+X scooter → +Z person).
      const q = st === 'retrieving' ? p : 1 - p;
      // q: 0 hands at sides / parcel in hand (loading start) … 0.5 hands in the box … 1 parcel out, at the side.
      const inBox = smooth(q, 0.15, 0.4) * (1 - smooth(q, 0.6, 0.85));
      const mouth = f.free.localToWorld(new THREE.Vector3(-0.06, SCOOTER.box.y1 - 0.04, (SCOOTER.box.z0 + SCOOTER.box.z1) / 2));
      const deep = f.free.localToWorld(new THREE.Vector3(-0.02, SCOOTER.box.y0 + 0.12, (SCOOTER.box.z0 + SCOOTER.box.z1) / 2));
      const insideT = mouth.clone().lerp(deep, smooth(q, 0.3, 0.45) * (1 - smooth(q, 0.5, 0.62)));
      const hasParcel = st === 'retrieving' ? q > 0.48 : q < 0.48;
      const rest = hasParcel ? carryR(0) : R2W(-0.21, 0.82, 0.02);
      const tR = rest.clone().lerp(insideT, inBox);
      holdR(tR);
      // Left hand: opens the lid at the start, closes it at the end.
      const lidT = f.free.localToWorld(new THREE.Vector3(-0.2, SCOOTER.box.y1 + 0.05, SCOOTER.box.z0 + 0.05));
      const lidW = smooth(q, 0.0, 0.15) * (1 - smooth(q, 0.12, 0.25)) + smooth(q, 0.75, 0.88) * (1 - smooth(q, 0.88, 1));
      if (lidW > 0) {
        const limb = this.limbs.armL;
        const save = [limb.upper, limb.lower, limb.end].map((b) => b.quaternion.clone());
        this.twoBone(limb, lidT, rdir(0.5, -0.3, -0.6));
        this.blend(limb, save, lidW);
      }
    }
  }

  /** Lid opening (0 closed … 1 open) for the current state. */
  lidOpen(): number {
    const p = THREE.MathUtils.clamp(this.opts.progress ?? 0, 0, 1);
    if (this.state !== 'retrieving' && this.state !== 'loading') return 0;
    const q = this.state === 'retrieving' ? p : 1 - p;
    return smooth(q, 0.04, 0.16) * (1 - smooth(q, 0.78, 0.9));
  }

  /** Whether the parcel is in the hand (true) or in the box (false) at this point of the current state. */
  parcelInHand(): boolean {
    const p = this.opts.progress ?? 0;
    switch (this.state) {
      case 'retrieving':
        return p > 0.48;
      case 'loading':
        return p < 0.52;
      case 'carrying':
      case 'handover':
        return true;
      default:
        return false;
    }
  }

  /** Hand frame on a grip: fingers forward, a little down and out; palm down onto it; the wrist target. */
  private gripHand(s: Side, grip: THREE.Object3D) {
    const sx = s === 'L' ? -1 : 1;
    const gq = grip.getWorldQuaternion(new THREE.Quaternion());
    const fingers = new THREE.Vector3(sx * 0.12, -0.42, -1).normalize().applyQuaternion(gq);
    const palm = new THREE.Vector3(0, -1, 0.25).applyQuaternion(gq);
    palm.addScaledVector(fingers, -palm.dot(fingers)).normalize();
    const gripW = worldPos(grip, new THREE.Vector3());
    // Wrist: back from the grip along the fingers, and up off it by the palm's thickness + grip radius.
    const wrist = gripW.clone().addScaledVector(fingers, -0.068).addScaledVector(palm, -0.043);
    return { fingers, palm, wrist };
  }

  /**
   * Bring both grips within reach with the body: what both arms lack is taken by leaning further
   * forward, the difference between them by turning the shoulders (toward the far grip), each capped
   * (REACH_LEAN_MAX, REACH_YAW_MAX); the head stays level and keeps looking ahead. A few passes, as
   * each change moves both shoulders.
   */
  private reachBody(latX: THREE.Vector3, w: number) {
    const h = this.h;
    const upW = new THREE.Vector3(0, 1, 0).transformDirection(this.f.lean.matrixWorld);
    const lack = (s: Side) => {
      const limb = s === 'L' ? this.limbs.armL : this.limbs.armR;
      const wrist = this.gripHand(s, s === 'L' ? this.f.gripL : this.f.gripR).wrist;
      return worldPos(limb.upper, _v).distanceTo(wrist) - (limb.a + limb.b) * ARM_REACH;
    };
    let leanSum = 0;
    let yawSum = 0;
    for (let i = 0; i < 4; i++) {
      const dL = lack('L');
      const dR = lack('R');
      if (Math.max(dL, dR) < 0.003) break;
      // Shoulders sit ~0.45 m above the lower spine and ~0.18 m either side of it.
      const both = Math.max(0, Math.min(dL, dR));
      const lean = THREE.MathUtils.clamp((both / 0.45) * w, 0, REACH_LEAN_MAX - leanSum);
      const yaw = THREE.MathUtils.clamp(((dR - dL) / 2 / 0.18) * w, -REACH_YAW_MAX - yawSum, REACH_YAW_MAX - yawSum);
      if (Math.abs(lean) < 1e-4 && Math.abs(yaw) < 1e-4) break;
      leanSum += lean;
      yawSum += yaw;
      h.turn('Bip01 Spine1', latX, -lean * 0.6);
      h.turn('Bip01 Spine2', latX, -lean * 0.4);
      h.turn('Bip01 Spine1', upW, yaw * 0.6);
      h.turn('Bip01 Spine2', upW, yaw * 0.4);
      h.turn('Bip01 Neck', latX, lean);
      h.turn('Bip01 Neck', upW, -yaw * NECK_UNYAW);
      h.root.updateMatrixWorld(true);
    }
  }

  /** Handlebar angle (rad, + turns left) from where the grips are in the scooter frame. */
  private steerAngle(): number {
    const f = this.f;
    const inv = _m.copy(f.lean.matrixWorld).invert();
    const l = worldPos(f.gripL, new THREE.Vector3()).applyMatrix4(inv);
    const r = worldPos(f.gripR, new THREE.Vector3()).applyMatrix4(inv);
    // Turning left swings the right grip (+X) forward (−Z).
    return Math.atan2(-(r.z - l.z), r.x - l.x);
  }

  /**
   * Roll the shoulder (clavicle) toward `target` when the arm cannot reach it, up to CLAVICLE_REACH:
   * the outside hand on a turned handlebar is carried forward by the shoulder, not by a stretched arm.
   */
  private reachShoulder(s: Side, limb: Limb, target: THREE.Vector3) {
    const clav = this.h.bone(`Bip01 ${s} Clavicle`);
    const C = worldPos(clav, new THREE.Vector3());
    const U = worldPos(limb.upper, new THREE.Vector3());
    const need = U.distanceTo(target) - (limb.a + limb.b) * ARM_REACH;
    if (need <= 0) return;
    const U2 = U.clone().addScaledVector(_w.subVectors(target, U).normalize(), need);
    const from = U.sub(C).normalize();
    const to = U2.sub(C).normalize();
    const angle = Math.min(from.angleTo(to), CLAVICLE_REACH);
    if (angle < 1e-4) return;
    const axis = _v.crossVectors(from, to);
    if (axis.lengthSq() < 1e-12) return;
    _q.setFromAxisAngle(axis.normalize(), angle);
    setWorldQuat(clav, _q.multiply(clav.getWorldQuaternion(new THREE.Quaternion())));
  }

  // ───────────────────────── IK ─────────────────────────
  /**
   * Two-bone IK: put `limb.end` at `target` (world) with the middle joint bending toward `pole` (a world
   * direction). Bones are aimed with a full basis (direction + hinge axis), so the knee / elbow hinge stays
   * in the bend plane: no twisted knees.
   */
  private twoBone(limb: Limb, target: THREE.Vector3, pole: THREE.Vector3) {
    const S = worldPos(limb.upper, new THREE.Vector3());
    const d0 = _v.subVectors(target, S);
    const len = d0.length();
    const dir = d0.clone().normalize();
    const a = limb.a;
    const b = limb.b;
    const d = THREE.MathUtils.clamp(len, Math.abs(a - b) + 1e-3, (a + b) * 0.9995);
    // (Arms are first brought within ARM_REACH by reachShoulder where they can be.)
    const cosA = THREE.MathUtils.clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1);
    const sinA = Math.sqrt(1 - cosA * cosA);
    const perp = pole.clone().addScaledVector(dir, -pole.dot(dir));
    if (perp.lengthSq() < 1e-8) perp.set(0, 0, 1).addScaledVector(dir, -dir.z);
    perp.normalize();
    const E = S.clone().addScaledVector(dir, a * cosA).addScaledVector(perp, a * sinA);
    const T = S.clone().addScaledVector(dir, d);
    const u = new THREE.Vector3().subVectors(E, S);
    const l = new THREE.Vector3().subVectors(T, E);
    const hinge = new THREE.Vector3().crossVectors(u, l);
    if (hinge.lengthSq() < 1e-10) hinge.crossVectors(u, perp);
    hinge.normalize().multiplyScalar(limb.s);
    setWorldQuat(limb.upper, basis(u, hinge, new THREE.Quaternion()));
    setWorldQuat(limb.lower, basis(l, hinge, new THREE.Quaternion()));
  }

  /** Blend a limb from `save` (its quaternions before IK) to its current pose by `w`. */
  private blend(limb: Limb, save: THREE.Quaternion[], w: number) {
    const bones = [limb.upper, limb.lower, limb.end];
    const now = bones.map((b) => b.quaternion.clone());
    bones.forEach((b, i) => b.quaternion.copy(save[i]!).slerp(now[i]!, w));
    this.h.root.updateMatrixWorld(true);
  }

  /** Close the fingers (0 relaxed … 1 gripping). */
  private curl(s: Side, k: number) {
    const angles = [1.0, 1.05, 0.7];
    for (const chain of this.fingers[s]) {
      chain.forEach((b, i) => {
        _q.setFromAxisAngle(_w.set(0, 0, 1), angles[i]! * k);
        b.quaternion.multiply(_q);
      });
    }
    this.h.root.updateMatrixWorld(true);
  }

  // ───────────────────────── checks ─────────────────────────
  /**
   * Clipping report for the current pose (dev / lab): skinned vertices inside scooter solids, distance of
   * each palm from its grip, sole height above the footboard. Costly: never call per frame.
   */
  check(): Record<string, number> {
    const f = this.f;
    f.lean.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(f.lean.matrixWorld).invert();
    const fl = SCOOTER.floor;
    const bx = SCOOTER.box;
    const out: Record<string, number> = { verts: 0, floor: 0, seat: 0, legShield: 0, box: 0, bar: 0, minSoleL: Infinity, minSoleR: Infinity, maxSeatGap: 0 };
    const barW = worldPos(f.gripL, new THREE.Vector3());
    const barW2 = worldPos(f.gripR, new THREE.Vector3());
    const barA = barW.applyMatrix4(inv);
    const barB = barW2.applyMatrix4(inv);
    const seatMin = { y: Infinity };
    this.skinned(null, 0, (p) => {
      p.applyMatrix4(inv);
      out.verts!++;
      const inX = (hw: number) => Math.abs(p.x) < hw;
      if (inX(fl.x - 0.01) && p.z > fl.z0 + 0.02 && p.z < fl.z1 - 0.02 && p.y < SCOOTER.floorTop - 0.008 && p.y > 0.2) out.floor!++;
      if (inX(SCOOTER.seat.halfWidth - 0.03) && p.z > 0.05 && p.z < 0.62 && p.y < SCOOTER.seatTop - 0.025 && p.y > 0.4) out.seat!++;
      // Leg shield: the panel's rear face is at z ≈ −0.41 between y 0.4 and 1.0.
      if (inX(0.2) && p.y > 0.42 && p.y < 0.98 && p.z < -0.42 && p.z > -0.6) out.legShield!++;
      if (inX(bx.x - 0.01) && p.y > bx.y0 + 0.01 && p.y < bx.y1 - 0.01 && p.z > bx.z0 + 0.01 && p.z < bx.z1 - 0.01) out.box!++;
      // Inside the handlebar tube between the grips (radius 1.4 cm): distance from segment barA–barB.
      const ab = _w.subVectors(barB, barA);
      const tt = THREE.MathUtils.clamp(_v.subVectors(p, barA).dot(ab) / ab.lengthSq(), 0, 1);
      if (_v.copy(barA).addScaledVector(ab, tt).distanceTo(p) < 0.012) out.bar!++;
      if (inX(SCOOTER.seat.halfWidth) && p.z > 0.05 && p.z < 0.5 && p.y > 0.5) seatMin.y = Math.min(seatMin.y, p.y);
    });
    // Soles: lowest foot vertex (L/R by x sign) over the board.
    const feet = new Set<THREE.Object3D>();
    this.limbs.legL.end.traverse((o) => feet.add(o));
    const feetR = new Set<THREE.Object3D>();
    this.limbs.legR.end.traverse((o) => feetR.add(o));
    this.skinned(feet, 0.5, (p) => (out.minSoleL = Math.min(out.minSoleL!, p.applyMatrix4(inv).y - SCOOTER.floorTop)));
    this.skinned(feetR, 0.5, (p) => (out.minSoleR = Math.min(out.minSoleR!, p.applyMatrix4(inv).y - SCOOTER.floorTop)));
    out.maxSeatGap = seatMin.y - SCOOTER.seatTop;
    for (const [k, palm, grip] of [['palmGripL', this.palmL, f.gripL], ['palmGripR', this.palmR, f.gripR]] as const) {
      out[k] = worldPos(palm, new THREE.Vector3()).distanceTo(worldPos(grip, new THREE.Vector3()));
    }
    // Inside-mesh test against the real scooter meshes: ray parity straight up, every 2nd vertex.
    if (f.solids) {
      const mats: Array<[THREE.Material, THREE.Side]> = [];
      f.solids.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) for (const mt of ([] as THREE.Material[]).concat(m.material)) (mats.push([mt, mt.side]), (mt.side = THREE.DoubleSide));
      });
      const rc = new THREE.Raycaster();
      const up = new THREE.Vector3(0, 1, 0);
      let n = 0;
      let tested = 0;
      let inside = 0;
      const byPart = new Map<string, number>();
      this.skinned(null, 0, (p) => {
        if (n++ % 2) return;
        tested++;
        rc.set(p, up);
        rc.far = 4;
        const per = new Map<THREE.Object3D, number>();
        for (const hit of rc.intersectObject(f.solids!, true)) per.set(hit.object, (per.get(hit.object) ?? 0) + 1);
        for (const [o, c] of per) {
          if (c % 2) {
            inside++;
            const k = o.name || (o.parent?.name ?? '') || 'part';
            byPart.set(k, (byPart.get(k) ?? 0) + 1);
            break;
          }
        }
      });
      for (const [mt, side] of mats) mt.side = side;
      out.sampled = tested;
      out.insideMesh = inside;
      out.insidePct = (inside / Math.max(1, tested)) * 100;
      for (const [k2, c] of byPart) out[`in_${k2}`] = c;
    }
    out.soleLift = this.soleLift;
    out.sitAbove = this.sitAbove;
    out.ankleH = this.ankleH;
    for (const k of Object.keys(out)) out[k] = +out[k]!.toFixed(4);
    return out;
  }
}
