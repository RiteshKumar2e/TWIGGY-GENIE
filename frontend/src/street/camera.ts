/**
 * The street scene's camera: a small state machine with explicit ownership.
 *
 *   (overview)   owned by DeliveryMap (the MapLibre route map), before the 3D view is shown.
 *   follow       chase camera behind and above the riding scooter: look-ahead, turn anticipation.
 *   pickup       the rider on foot at the restaurant: framed from the road side.
 *   arrival      the rider on foot at the customer's door: framed from the road side.
 *   manual       the user dragged/zoomed while following: their view is kept, and eased back to the
 *                automatic one after IDLE_RECENTER seconds without input.
 *   free         the user chose the free camera: orbit/zoom around the rider, never recentred until
 *                they pick follow (or recenter) again.
 *   completed    the hand-over is over: a slow, wider settle on the parked scooter and the door.
 *
 * Everything is damped with frame-rate independent exponentials (coords.damp). The camera is never
 * reset by tracking updates: it only reads where the subject is. Obstruction: a ray from the subject's
 * head to the camera is tested against building footprints (SolidGrid); when blocked, the boom
 * shortens at once (never a frame inside a wall) and lengthens again slowly. Large vehicles between the
 * camera and the subject are hidden by traffic.occlude (called by the engine).
 */
import * as THREE from 'three';
import { angleDelta, damp } from './coords';

export type CameraMode = 'follow' | 'free';
export type CameraState = 'follow' | 'pickup' | 'arrival' | 'manual' | 'free' | 'completed';
export type CameraScene = 'ride' | 'pickup' | 'arrival' | 'completed';

export interface CameraContext {
  /** Ground point of the subject (scooter or the rider on foot). */
  subject: THREE.Vector3;
  /** Is the subject a person on foot (true) or the scooter (false)? */
  walking: boolean;
  /** Camera bearing the subject wants (three.js rotation.y convention: the view looks along (−sin, −cos)). */
  heading: number;
  /** Bearing of the path a little ahead (turn anticipation). */
  headingAhead: number;
  speed: number;
  scene: CameraScene;
  /** Ground blockers: height of a building at (x, z) within r, or null. */
  solidTop?: (x: number, z: number, r: number) => number | null;
}

const IDLE_RECENTER = 5; // s

export class CameraRig {
  intent: CameraMode = 'follow';
  private yawOff = 0;
  private pitchOff = 0;
  private zoom = 3.4; // starts high and wide, then settles in behind the rider
  private lastInput = -1e9;
  private pointers = new Map<number, { x: number; y: number }>();
  private pinch = 0;
  private init = false;
  private yaw = 0;
  private dist = 8;
  private height = 3;
  private boom = 1;
  /** Extra bearing (rad) that swings the automatic view around a wall that would otherwise push it onto the subject. */
  private avoid = 0;
  private avoidT = 0;
  private focus = new THREE.Vector3();
  private prevSubject = new THREE.Vector3();
  private look = new THREE.Vector3();
  private lastWalking = false;
  private current: CameraState = 'follow';
  private readonly tmp = new THREE.Vector3();
  private readonly want = new THREE.Vector3();

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly dom: HTMLElement,
  ) {
    dom.addEventListener('pointerdown', this.onDown);
    dom.addEventListener('pointermove', this.onMove);
    dom.addEventListener('pointerup', this.onUp);
    dom.addEventListener('pointercancel', this.onUp);
    dom.addEventListener('wheel', this.onWheel, { passive: false });
  }

  setMode(m: CameraMode) {
    this.intent = m;
    if (m === 'follow') this.lastInput = -1e9;
  }
  recenter() {
    this.yawOff = 0;
    this.pitchOff = 0;
    this.zoom = 1;
    this.intent = 'follow';
    this.lastInput = -1e9;
  }
  state(): CameraState {
    return this.current;
  }
  /** Snap (no damping) on the next update: after a resync the camera does not swing across the city. */
  snap() {
    this.init = false;
  }

  private onDown = (e: PointerEvent) => {
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try {
      this.dom.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic events */
    }
    this.lastInput = performance.now();
  };
  private onMove = (e: PointerEvent) => {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      const before = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      p.x = e.clientX;
      p.y = e.clientY;
      const [c, d] = [...this.pointers.values()];
      const after = Math.hypot(c!.x - d!.x, c!.y - d!.y);
      if (this.pinch && after > 0) this.zoom = Math.min(4, Math.max(0.45, this.zoom * (before / after)));
      this.pinch = after;
    } else {
      this.yawOff -= (e.clientX - p.x) * 0.006;
      this.pitchOff = Math.min(0.9, Math.max(-0.25, this.pitchOff + (e.clientY - p.y) * 0.004));
      p.x = e.clientX;
      p.y = e.clientY;
    }
    this.lastInput = performance.now();
  };
  private onUp = (e: PointerEvent) => {
    this.pointers.delete(e.pointerId);
    if (this.pointers.size < 2) this.pinch = 0;
  };
  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    this.zoom = Math.min(4, Math.max(0.45, this.zoom * Math.exp(e.deltaY * 0.001)));
    this.lastInput = performance.now();
  };

  /** dt: real seconds (the camera keeps working while the simulation is paused). */
  update(dt: number, c: CameraContext) {
    const now = performance.now();
    const manual = now - this.lastInput < IDLE_RECENTER * 1000;
    this.current = this.intent === 'free' ? 'free' : manual ? 'manual' : c.scene === 'ride' ? 'follow' : c.scene;
    if (this.intent === 'follow' && !manual) {
      // Ease the user's offsets back to the automatic view.
      const k = damp(1.2, dt);
      this.yawOff *= 1 - k;
      this.pitchOff *= 1 - k;
      this.zoom += (1 - this.zoom) * damp(0.8, dt);
    }

    // Focus: carried along with the subject's own motion (no lag at speed), damped only for jumps
    // (switching between the scooter and the rider on foot).
    if (!this.init || c.walking !== this.lastWalking) {
      if (!this.init) this.focus.copy(c.subject);
    } else {
      this.tmp.subVectors(c.subject, this.prevSubject);
      if (this.tmp.lengthSq() < 25) this.focus.add(this.tmp);
    }
    this.prevSubject.copy(c.subject);
    this.lastWalking = c.walking;
    this.focus.lerp(c.subject, this.init ? damp(5, dt) : 1);

    // Targets per state.
    const walking = c.walking;
    const completed = c.scene === 'completed';
    const anticipate = walking ? 0 : Math.min(0.45, 0.2 + c.speed * 0.02);
    let yawT = c.heading + angleDelta(c.heading, c.headingAhead) * anticipate;
    if (walking) yawT += 0.6; // on foot: a little to the side, so the door and the scooter both show
    yawT += this.yawOff;
    const auto = this.intent === 'follow' && !manual;
    if (auto) yawT += this.avoid;
    const back = (completed ? 11 : walking ? 4.6 : 6.8 + Math.min(2.5, c.speed * 0.12)) * this.zoom;
    const up = (completed ? 5.5 : walking ? 2.4 : 2.6) * Math.sqrt(this.zoom) + this.pitchOff * back;
    const lookAhead = walking || completed ? 2.5 : 10 + Math.min(8, c.speed * 0.6);

    if (!this.init) {
      this.yaw = yawT;
      this.dist = back;
      this.height = up;
    } else {
      this.yaw += angleDelta(this.yaw, yawT) * damp(walking ? 3 : 2.4, dt);
      this.dist += (back - this.dist) * damp(2.5, dt);
      this.height += (up - this.height) * damp(2.5, dt);
    }
    const headY = this.focus.y + 1.5;
    const wantY = this.focus.y + Math.max(0.6, this.height);
    // Share of the boom that is clear of buildings along a bearing (1 = all of it).
    const clearance = (yaw: number) => {
      if (!c.solidTop) return 1;
      const ex = Math.sin(yaw) * this.dist;
      const ez = Math.cos(yaw) * this.dist;
      const steps = 28;
      for (let i = 1; i <= steps; i++) {
        const k = i / steps;
        const top = c.solidTop(this.focus.x + ex * k, this.focus.z + ez * k, 0.45);
        if (top !== null && headY + (wantY - headY) * k < top + 0.3) return Math.max(0.12, (i - 1.5) / steps);
      }
      return 1;
    };
    // Obstruction: shorten the boom at once when a building is in the way, relax slowly. In the
    // automatic views, when a wall would push the camera onto the subject (a rider walking away from a
    // house, a door at a corner), swing round to the nearest clear bearing instead.
    const f = clearance(this.yaw);
    if (auto && c.solidTop) {
      if (f < 0.55) {
        let best = this.avoidT;
        let bestF = f;
        for (const o of [0.6, -0.6, 1.2, -1.2, 1.9, -1.9, 2.6, -2.6]) {
          const fo = clearance(this.yaw - this.avoid + this.avoidT + o);
          if (fo > bestF + 0.2) {
            best = this.avoidT + o;
            bestF = fo;
            if (fo >= 0.95) break;
          }
        }
        this.avoidT = Math.max(-Math.PI, Math.min(Math.PI, best));
      } else if (f > 0.95 && clearance(this.yaw - this.avoid) > 0.95) this.avoidT = 0;
      this.avoid += angleDelta(this.avoid, this.avoidT) * damp(1.5, dt);
    } else {
      this.avoidT = 0;
      this.avoid *= 1 - damp(1.5, dt);
    }
    const fx = -Math.sin(this.yaw);
    const fz = -Math.cos(this.yaw);
    this.want.set(this.focus.x - fx * this.dist, wantY, this.focus.z - fz * this.dist);

    if (!this.init || f < this.boom) this.boom = f;
    else this.boom += (f - this.boom) * damp(1.2, dt);
    const pos = this.camera.position;
    pos.set(
      this.focus.x + (this.want.x - this.focus.x) * this.boom,
      headY + (this.want.y - headY) * this.boom,
      this.focus.z + (this.want.z - this.focus.z) * this.boom,
    );
    pos.y = Math.max(0.6, pos.y);

    // Look point: ahead along the camera's bearing, damped (with the subject's motion carried along).
    this.tmp.set(this.focus.x + fx * lookAhead, this.focus.y + (walking ? 1.3 : 1.2), this.focus.z + fz * lookAhead);
    if (!this.init) this.look.copy(this.tmp);
    else this.look.lerp(this.tmp, damp(6, dt));
    this.camera.lookAt(this.look);
    this.init = true;
  }

  /** The point the camera keeps in view (for traffic.occlude). */
  focusPoint(): THREE.Vector3 {
    return this.focus;
  }

  dispose() {
    this.dom.removeEventListener('pointerdown', this.onDown);
    this.dom.removeEventListener('pointermove', this.onMove);
    this.dom.removeEventListener('pointerup', this.onUp);
    this.dom.removeEventListener('pointercancel', this.onUp);
    this.dom.removeEventListener('wheel', this.onWheel);
  }
}
