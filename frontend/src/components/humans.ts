import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';

/**
 * Rigged, motion-captured people for the delivery map: Microsoft Rocketbox avatars and animations
 * (MIT licence, public/models/people/LICENSE-Rocketbox.md), converted to compressed GLB.
 *
 * Poses are not played on a free-running clock. The scene sets each clip's time and weight every
 * frame from the hand-over clock (the server's), so a refresh lands on the same pose, and walk
 * cycles advance with the distance actually walked, so feet do not slide.
 *
 * Frame: metres, Y up, the person faces +Z with their left side at +X.
 */

export type HumanId = 'partner' | 'man' | 'woman' | 'neutral' | 'walker1' | 'walker2' | 'walker3' | 'walker4';
export type Clip =
  | 'walk_neutral'
  | 'walk_slow'
  | 'walk_stroll'
  | 'idle_neutral'
  | 'idle_look_around'
  | 'hold_bag_idle'
  | 'documents_take'
  | 'gestic_presentation_right'
  | 'try_door_outwards'
  | 'wave'
  | 'sit_chair_idle_neutral'
  | 'knock_door';

const FAMILY: Record<HumanId, 'male' | 'female'> = {
  partner: 'male',
  man: 'male',
  woman: 'female',
  neutral: 'female',
  walker1: 'male',
  walker2: 'male',
  walker3: 'female',
  walker4: 'female',
};
export const WALKER_IDS: HumanId[] = ['walker1', 'walker3', 'walker2', 'walker4'];

/** Metres covered by one cycle of each walk clip (measured from the clips' own root motion). */
export const STRIDE: Partial<Record<Clip, number>> = { walk_neutral: 1.19, walk_slow: 1.2, walk_stroll: 1.07 };

const BASE = `${import.meta.env.BASE_URL}models/people/`;
let loader: GLTFLoader | null = null;
const cache = new Map<string, Promise<GLTF>>();
function load(file: string): Promise<GLTF> {
  loader ??= new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  let p = cache.get(file);
  if (!p) {
    p = loader.loadAsync(BASE + file);
    p.catch(() => cache.delete(file)); // allow a retry after a network error
    cache.set(file, p);
  }
  return p;
}

let shadowTexture: THREE.CanvasTexture | null = null;
function contactShadow(): THREE.Mesh {
  if (!shadowTexture) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d')!;
    const grad = g.createRadialGradient(32, 32, 2, 32, 32, 31);
    grad.addColorStop(0, 'rgba(0,0,0,0.55)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    shadowTexture = new THREE.CanvasTexture(c);
  }
  const m = new THREE.Mesh(new THREE.PlaneGeometry(0.85, 0.85), new THREE.MeshBasicMaterial({ map: shadowTexture, transparent: true, depthWrite: false }));
  m.rotation.x = -Math.PI / 2;
  m.position.y = 0.02;
  m.renderOrder = -1;
  return m;
}

export interface Layer {
  clip: Clip;
  /** Seconds into the clip; looped clips wrap, others hold their last frame. */
  time: number;
  weight: number;
}

export class Human {
  readonly id: HumanId;
  /** Place and turn this group; the person stands on its origin. */
  readonly root = new THREE.Group();
  readonly handL: THREE.Object3D;
  readonly handR: THREE.Object3D;
  readonly head: THREE.Object3D;
  readonly shadow: THREE.Mesh;
  private readonly hip: THREE.Object3D;
  private readonly mixer: THREE.AnimationMixer;
  private readonly actions = new Map<Clip, THREE.AnimationAction>();
  private readonly nodes = new Map<string, THREE.Object3D>();

  constructor(id: HumanId, body: GLTF, clips: THREE.AnimationClip[]) {
    this.id = id;
    const model = cloneSkinned(body.scene);
    model.traverse((o) => {
      if (o.name) this.nodes.set(o.name, o); // skeleton nodes, joints or not (Bip01 is not a joint in every rig)
      if ((o as THREE.SkinnedMesh).isSkinnedMesh) o.frustumCulled = false; // bounds follow the bind pose, not the animation
    });
    this.root.add(model);
    this.shadow = contactShadow();
    this.root.add(this.shadow);
    this.hip = this.bone('Bip01');
    this.handL = this.bone('Bip01 L Hand');
    this.handR = this.bone('Bip01 R Hand');
    this.head = this.bone('Bip01 Head');
    this.mixer = new THREE.AnimationMixer(model);
    // The 3ds Max exports animate helper nodes (Bip01_Footsteps, MotionExtractionHelper) that the meshes
    // don't keep; binding them makes three warn on every load. Tracks themselves are shared, not copied.
    const names = new Set<string>();
    model.traverse((o) => names.add(o.name));
    for (const source of clips) {
      const tracks = source.tracks.filter((t) => names.has(t.name.slice(0, t.name.lastIndexOf('.'))));
      const clip = tracks.length === source.tracks.length ? source : new THREE.AnimationClip(source.name, source.duration, tracks);
      const a = this.mixer.clipAction(clip);
      a.play();
      a.enabled = false;
      this.actions.set(clip.name as Clip, a);
    }
  }

  bone(name: string): THREE.Object3D {
    // GLTFLoader turns spaces in node names into underscores (PropertyBinding.sanitizeNodeName).
    const b = this.nodes.get(THREE.PropertyBinding.sanitizeNodeName(name));
    if (!b) throw new Error(`Rocketbox bone missing: ${name}`);
    return b;
  }

  duration(clip: Clip): number {
    return this.actions.get(clip)?.getClip().duration ?? 1;
  }

  /** Clip time for a walk that has covered `metres`, so the steps match the ground covered. */
  walkTime(clip: Clip, metres: number): number {
    const stride = STRIDE[clip] ?? 1.2;
    return ((((metres % stride) + stride) % stride) / stride) * this.duration(clip);
  }

  /** Pose from a blend of clips at given times (weights are normalised). */
  /** Every bone's local transform as the mixer last left it (see pose). */
  private rest: Array<{ b: THREE.Object3D; q: THREE.Quaternion; p: THREE.Vector3 }> | null = null;

  pose(layers: Layer[]) {
    // three.js writes a bone only when the clip's value differs from the one it wrote last time. A
    // held pose (same clip, same time) would then keep every edit made on top of it (rig turns, finger
    // curls) and the next edit would add to it, frame after frame: a rider folding over the bars. So
    // first put every bone back as the mixer left it, then let the mixer apply what changed.
    if (this.rest) for (const r of this.rest) {
      r.b.quaternion.copy(r.q);
      r.b.position.copy(r.p);
    }
    let total = 0;
    for (const l of layers) total += Math.max(0, l.weight);
    for (const a of this.actions.values()) a.enabled = false;
    for (const l of layers) {
      const a = this.actions.get(l.clip);
      if (!a || l.weight <= 0) continue;
      const d = a.getClip().duration;
      const loop = l.clip.startsWith('walk') || l.clip.includes('idle');
      a.enabled = true;
      a.setEffectiveWeight(total > 0 ? l.weight / total : 1);
      a.time = loop ? ((l.time % d) + d) % d : Math.min(Math.max(l.time, 0), d - 1e-3);
    }
    this.mixer.update(0);
    // Walk clips carry their own forward motion; the scene moves the person along its path instead.
    this.hip.position.x = 0;
    this.hip.position.z = 0;
    if (!this.rest) {
      this.rest = [];
      this.root.traverse((o) => {
        if ((o as THREE.Bone).isBone) this.rest!.push({ b: o, q: o.quaternion.clone(), p: o.position.clone() });
      });
    } else for (const r of this.rest) {
      r.q.copy(r.b.quaternion);
      r.p.copy(r.b.position);
    }
  }

  /** Turn a skeleton node by `angle` (radians) about a world-space `axis`, on top of its current pose. */
  turn(name: string, axis: THREE.Vector3, angle: number) {
    const b = this.bone(name);
    this.root.updateMatrixWorld(true);
    _q.setFromAxisAngle(axis, angle);
    b.getWorldQuaternion(_wq);
    b.parent!.getWorldQuaternion(_pq);
    b.quaternion.copy(_pq.invert().multiply(_q.multiply(_wq)));
  }

  /**
   * Bend an arm so the hand reaches `target` (world coordinates): a few CCD passes over the forearm
   * and upper arm, enough for hands on a handlebar.
   */
  reach(side: 'L' | 'R', target: THREE.Vector3) {
    const chain = [this.bone(`Bip01 ${side} Forearm`), this.bone(`Bip01 ${side} UpperArm`)];
    const hand = side === 'L' ? this.handL : this.handR;
    for (let pass = 0; pass < 6; pass++) {
      for (const b of chain) {
        this.root.updateMatrixWorld(true);
        b.getWorldPosition(_p);
        hand.getWorldPosition(_h);
        _a.subVectors(_h, _p).normalize();
        _b.subVectors(target, _p).normalize();
        if (_a.dot(_b) > 0.99999) continue;
        _q.setFromUnitVectors(_a, _b);
        b.getWorldQuaternion(_wq);
        b.parent!.getWorldQuaternion(_pq);
        // new world rotation = q · old world rotation, expressed in the parent's frame
        b.quaternion.copy(_pq.invert().multiply(_q.multiply(_wq)));
      }
    }
  }

  dispose() {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.mixer.getRoot());
    (this.shadow.geometry as THREE.BufferGeometry).dispose();
    (this.shadow.material as THREE.Material).dispose();
    // Geometry, materials and textures are shared with the cached GLB and other clones: kept.
  }
}

const _p = new THREE.Vector3();
const _h = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _wq = new THREE.Quaternion();
const _pq = new THREE.Quaternion();

/** Start downloading people early (no instantiation), so they are ready when the scene needs them. */
export function preloadHumans(ids: HumanId[]) {
  for (const id of ids) {
    load(`${id}.glb`).catch(() => {});
    load(`anims-${FAMILY[id]}.glb`).catch(() => {});
  }
}

/**
 * Compile the shaders for newly added people off the critical path (parallel shader compilation
 * where the browser supports it), so their first appearance does not stall a frame.
 */
/**
 * Compile the people's shaders against the lights of the scene they will join, without drawing them.
 * Attach them only once this resolves: drawing an object whose program is still compiling blocks the
 * frame until the driver finishes (about 2 s for the first skinned shader on a low-end GPU).
 */
export async function warmUp(renderer: THREE.WebGLRenderer | null, scene: THREE.Scene, people: Human[]): Promise<void> {
  if (!renderer) return;
  const camera = new THREE.PerspectiveCamera();
  for (const h of people) {
    const was = h.root.visible;
    h.root.visible = true; // compileAsync gathers visible objects synchronously
    const done = renderer.compileAsync(h.root, camera, scene);
    h.root.visible = was;
    await done.catch(() => {});
  }
}

/** Load (once) and instantiate a person with their family's animation set. */
export async function loadHuman(id: HumanId): Promise<Human> {
  const [body, anims] = await Promise.all([load(`${id}.glb`), load(`anims-${FAMILY[id]}.glb`)]);
  return new Human(id, body, anims.animations);
}

/** The customer figure for a receiver kind (from the profile's avatar preference). */
export const customerHumanId = (kind: 'man' | 'woman' | 'neutral'): HumanId => kind;
