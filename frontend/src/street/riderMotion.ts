/**
 * The rider motion controller: the DISPLAYED scooter's own position and speed along its path, so it
 * can accelerate, brake for curves, stop at red signals and queue behind traffic like a real rider,
 * while still tracking the server's authoritative position.
 *
 * Coordinates: stations ℓ in metres along the rider's path (riderRoute.ts). Time: simulation seconds
 * from simClock.ts. Pure TypeScript (no three.js), unit-tested in riderMotion.test.ts.
 *
 * Authority: the SERVER's simulated rider (tracking.service computeTracking, ℓ_auth). The backend
 * completes a delivery only when that rider has covered the whole route and handed the order over
 * (backend domain/deliveryGuard.ts), and its ride timing is physically bounded (12–44 km/h average, 40 by default,
 * rideTiming.ts), so following it never needs an impossible speed. This controller renders it like a
 * real rider (3D scene, overview marker, progress card and ETA all read this one rider):
 *  - it never runs more than AHEAD metres ahead of ℓ_auth (0 before the ride starts: the scooter never
 *    moves while the rider mounts), so it can never be at the door before the server says so;
 *  - it may fall behind (signals, queues, curves) by a lag budget, then catches up within a scooter's
 *    limits: at most V_CATCH (55 km/h), accel ≤ A_MAX, comfortable braking ≤ B_COMF (B_HARD only for an
 *    amber commitment or a car braking ahead). The budget shrinks to what can still be recovered before
 *    the server's arrival, so it is caught up when the hand-over starts;
 *  - it NEVER crosses a stop line on red: the stop line is a hard clamp on the scooter's FRONT inside
 *    every substep, so no frame step can carry it over; a perpendicular approach's signal is never asked;
 *  - a vehicle standing still ahead (not at a red light, not inside the junction) is passed after
 *    STUCK_PASS seconds on a road wide enough, so nothing can hold the rider for ever;
 *  - beyond LAG_CUT (tab asleep, a stall) it resynchronises to the server outright (camera cut);
 *  - every stop has a reason (stopReason): signal, traffic, destination, or not started;
 *  - when the server says the delivery is NOT simulated (real GPS), the rider follows the authority only.
 */

export interface LeadInfo {
  /** Metres from the rider's front to the lead vehicle's rear. */
  gap: number;
  speed: number;
  kind: string;
}
export interface StopInfo {
  /** Station of the stop line on the rider's path. */
  l: number;
  state: 'green' | 'amber' | 'red';
  /** Seconds of red left (0 when not red). */
  redLeft: number;
  id: number;
}

export interface MotionEnv {
  /** Authoritative station now, and its rate (m/s). */
  lAuth: number;
  vAuth: number;
  /** Seconds until the server's arrival time (null when unknown). */
  tRem: number | null;
  /** The ride has started (in_transit, arriving, or later while the displayed rider is still on its way). */
  moving: boolean;
  /** False only for a real (GPS) delivery. */
  simulated: boolean;
  len: number;
  /** Curve speed limit (braking envelope included). */
  vLimit: (l: number, fast: boolean) => number;
  /** Next signal stop line at or ahead of station l, or null. */
  stopAhead: (l: number) => StopInfo | null;
  /** Nearest vehicle ahead of the rider's front (station lFront) within range, or null. Undefined when
   * traffic does not offer it (then `busy` is the only information). */
  lead?: (lFront: number, range: number) => LeadInfo | null;
  /** Any vehicle on the rider's lane beside or up to fwd metres ahead of station l. */
  busy: (l: number, fwd: number) => boolean;
  /** Is the carriageway wide enough to filter between lanes? */
  canFilter: boolean;
}

export interface MotionStats {
  maxLag: number;
  maxLagSec: number;
  redStops: number;
  filters: number;
  resyncs: number;
  hardClamps: number;
}

export const FRONT = 0.95; // m from the scooter's ground point to its front wheel
const AHEAD = 2; // m the display may run ahead of the server
const S0 = 2.0; // m standstill gap to the vehicle ahead
const T_HEAD = 0.9; // s time headway when following
const STOP_MARGIN = 0.7; // m between the scooter's front and the stop line while waiting
/** Scooter dynamics (simulation defaults, not legal limits). */
export const V_CATCH = 15.3; // m/s (55 km/h): the fastest the rider ever goes, only to make up a wait (rides average 40 km/h)
export const A_MAX = 2.0; // m/s² comfortable acceleration
export const B_COMF = 3.0; // m/s² comfortable braking
export const B_HARD = 6.5; // m/s² hard braking (amber commitment, a car braking ahead)
const LAG_CAP_SEC = 20;
const LAG_CAP_MIN = 40;
const K_CATCH = 0.15; // 1/s: lag → extra speed
const ARRIVE_ZONE = 30; // m before the door: slow to a walking-pace park
const FILTER_WAIT = 2.5; // s stopped behind a vehicle before filtering past it
const UNFILTERABLE = /bus|truck|garbage/i;
/** s a vehicle ahead may stand still (not at a red light) before the rider pulls out and passes it,
 * even a bus or a truck: a stopped vehicle never holds the rider for ever (no deadlock with traffic
 * that is itself waiting for the rider's corridor). */
const STUCK_PASS = 6;

export class RiderMotion {
  l = 0;
  v = 0;
  a = 0;
  /** 0 = lane centre, 1 = on the lane line, filtering. */
  split = 0;
  splitTarget = 0;
  /** Rate of lateral change per metre travelled (for the heading, so the scooter never slides). */
  latSlope = 0;
  braking = false;
  filtering = false;
  state: 'idle' | 'cruise' | 'curve' | 'follow' | 'signal' | 'filter' | 'arrive' | 'parked' | 'real' = 'idle';
  /** Why the rider is (or is about to be) stationary, or null when it is free to ride. */
  stopReason: 'not_started' | 'signal' | 'traffic' | 'destination' | null = 'not_started';
  /** The server's pace (m/s), and the target speed of the last substep. */
  vPace = 0;
  vTarget = 0;
  stats: MotionStats = { maxLag: 0, maxLagSec: 0, redStops: 0, filters: 0, resyncs: 0, hardClamps: 0 };
  /** Server station minus displayed station (diagnostic only: the server is not chased). */
  lag = 0;
  budget = 0;
  private init = false;
  private waitBehind = 0;
  private clearFor = 0;
  private latch = new Map<number, 'stop' | 'go'>();
  private stoppedAtRed = false;
  private stuckFor = 0;
  /** Passing a vehicle that has stood still too long (any kind). */
  private passing = false;

  /** Jump to the authority (first frame, long gap, server jump). Never replays anything. */
  resync(lAuth: number, vAuth: number, len: number) {
    this.l = Math.max(0, Math.min(len, lAuth));
    this.v = Math.max(0, Math.min(V_CATCH, vAuth));
    this.a = 0;
    this.split = 0;
    this.splitTarget = 0;
    this.filtering = false;
    this.latch.clear();
    if (this.init) this.stats.resyncs++;
    this.init = true;
  }

  update(dt: number, steps: number, env: MotionEnv) {
    if (!this.init) this.resync(env.lAuth, env.vAuth, env.len);
    if (dt <= 0 || steps <= 0) return;
    const h = dt / steps;

    // ── Real GPS: follow the authority, nothing else. ──
    if (!env.simulated) {
      this.state = 'real';
      for (let i = 0; i < steps; i++) {
        const lag = env.lAuth - this.l;
        const vWant = Math.max(0, env.vAuth + 2.5 * lag);
        this.a = (vWant - this.v) / Math.max(h, 0.05);
        this.v = vWant;
        this.l = Math.min(env.len, Math.max(0, this.l + this.v * h));
      }
      this.split = this.splitTarget = 0;
      this.lag = env.lAuth - this.l;
      return;
    }

    // ── Budget: how far behind the server the rider may be right now. ──
    const remaining = Math.max(0, env.len - env.lAuth);
    const vRef = env.tRem !== null && env.tRem > 1 ? Math.max(env.vAuth, remaining / env.tRem) : env.vAuth;
    this.vPace = vRef;
    const vMax = V_CATCH;
    let budget = Math.max(LAG_CAP_MIN, LAG_CAP_SEC * vRef);
    if (env.tRem !== null) budget = Math.min(budget, Math.max(0, 0.75 * (vMax * Math.max(0, env.tRem) - remaining)));
    this.budget = budget;
    const lagCut = Math.max(300, 2 * Math.max(LAG_CAP_MIN, LAG_CAP_SEC * vRef));
    let lag = env.lAuth - this.l;
    if (lag > lagCut || lag < -30) {
      // Never resync across a stop line that is not green (the red-light rule holds for a jump too).
      let target = env.lAuth - (env.moving ? 1 : 0);
      for (let probe = this.l + FRONT - 1; ; ) {
        const st = env.stopAhead(probe);
        if (!st || st.l - FRONT > target) break;
        if (st.state !== 'green') {
          target = Math.min(target, st.l - STOP_MARGIN - FRONT);
          break;
        }
        probe = st.l + 0.01;
      }
      if (target > this.l + 1 || lag < -30) {
        this.resync(target, target < env.lAuth - 2 ? 0 : env.vAuth, env.len);
        lag = env.lAuth - this.l;
      }
    }
    const pressure = budget > 0 ? Math.max(0, lag) / budget : lag > 0.5 ? 2 : 0;
    const aMax = A_MAX;
    const bComf = B_COMF;
    const bHard = B_HARD;

    // ── What is ahead (queried once per frame; propagated through the substeps). ──
    const front = this.l + FRONT;
    const range = Math.max(30, (this.v * this.v) / (2 * bComf) + 25);
    let lead: LeadInfo | null = null;
    let leadRear = Infinity;
    if (env.lead) {
      lead = env.lead(front, range);
      if (lead) leadRear = front + lead.gap;
    }
    const stop = env.stopAhead(this.l + FRONT - 1);
    // Signal decision, latched per stop line so the rider never dithers at amber.
    let stopLine = Infinity;
    if (stop) {
      const d = stop.l - STOP_MARGIN - front;
      let dec = this.latch.get(stop.id);
      if (stop.state === 'green') {
        dec = undefined;
        this.latch.delete(stop.id);
      } else if (stop.state === 'amber') {
        if (dec === undefined) dec = d > (this.v * this.v) / (2 * bComf) ? 'stop' : 'go';
      } else {
        // Red: always wait at the line, however far behind the server that leaves the rider (it
        // catches up afterwards at a bounded speed). The only exception is legal: a rider who
        // committed on amber and is already too close to stop even with hard braking clears the junction.
        if (dec === 'go' && d < (this.v * this.v) / (2 * bHard) + 1) dec = 'go';
        else dec = 'stop';
      }
      if (dec) this.latch.set(stop.id, dec);
      if (dec === 'stop') stopLine = stop.l - STOP_MARGIN;
    }

    // ── Filtering decision. ──
    const vTrackNow = Math.min(vMax, Math.max(0, env.vAuth + K_CATCH * lag + (pressure > 0.5 ? (pressure - 0.5) * 4 : 0)));
    if (env.lead) {
      const slowLead = lead && lead.gap < 14 && lead.speed < Math.max(2.5, 0.6 * vTrackNow);
      const passable = lead && !UNFILTERABLE.test(lead.kind);
      if (!this.filtering) {
        if (slowLead && this.v < 1.5) this.waitBehind += dt;
        else if (!slowLead) this.waitBehind = 0;
        if (slowLead && passable && env.canFilter && env.moving && (this.waitBehind > FILTER_WAIT || pressure > 0.5)) {
          this.filtering = true;
          this.stats.filters++;
          this.clearFor = 0;
        }
      }
    } else if (!this.filtering && env.canFilter && env.moving && env.busy(this.l, Math.max(14, this.v * 1.4))) {
      // Traffic without lead(): the old behaviour (filter whenever the lane ahead is occupied).
      this.filtering = true;
      this.stats.filters++;
      this.clearFor = 0;
    }
    if (this.filtering) {
      const besides = env.busy(this.l - 1, 8);
      this.clearFor = besides ? 0 : this.clearFor + dt;
      if (this.clearFor > 1 || !env.moving) {
        this.filtering = false;
        this.waitBehind = 0;
      }
    }
    // A vehicle standing still ahead (not a red light: that is waited out) for STUCK_PASS seconds is passed.
    // Never on a narrow road, and never a vehicle standing in (or past) the junction ahead: a blocked
    // junction is waited for, whatever the light says.
    const inJunction = stop !== null && leadRear >= stop.l - 1;
    if (lead && lead.speed < 0.3 && this.v < 0.5 && env.moving && env.canFilter && !inJunction && lead.gap < 12) this.stuckFor += dt;
    else if (!lead || lead.speed > 1) this.stuckFor = 0;
    if (this.stuckFor > STUCK_PASS && !this.passing) {
      this.passing = true;
      if (!this.filtering) this.stats.filters++;
      this.filtering = true;
      this.clearFor = 0;
    }
    if (!this.filtering) this.passing = false;
    this.splitTarget = this.filtering ? 1 : 0;
    // While filtering, two-wheelers and cars are passed; a bus or truck still has to be waited for.
    if (this.filtering && lead && (this.passing || !UNFILTERABLE.test(lead.kind))) {
      lead = null;
      leadRear = Infinity;
    }

    // ── Integrate. ──
    let state: RiderMotion['state'] = 'cruise';
    for (let i = 0; i < steps; i++) {
      if (lead) leadRear += lead.speed * h;
      const fr = this.l + FRONT;
      const lagI = env.lAuth - this.l;
      let vDes = Math.min(vMax, Math.max(0, env.vAuth + K_CATCH * lagI + (pressure > 0.5 ? (pressure - 0.5) * 4 : 0)));
      state = 'cruise';
      // Never ahead of the server by more than AHEAD (0 before the ride: the scooter waits).
      const allowAhead = env.moving ? AHEAD : 0;
      vDes = Math.min(vDes, Math.max(0, env.vAuth + 1.2 * (env.lAuth + allowAhead - this.l)));
      // The door: a braking envelope to a stop at the end of the path, walking pace in the last metres.
      const toEnd = env.len - this.l;
      if (toEnd < ARRIVE_ZONE + (this.v * this.v) / (2 * bComf)) {
        // (a 0.4 m/s floor rolls it onto the end point, where the clamp below parks it)
        const ve = Math.max(0.4, Math.min(Math.sqrt(2 * bComf * 0.7 * Math.max(0, toEnd)), toEnd < ARRIVE_ZONE ? 2.2 + toEnd * 0.12 : Infinity));
        if (ve < vDes) {
          vDes = ve;
          state = 'arrive';
        }
      }
      // Looking half a second ahead compensates the speed loop's lag: at the curve's start it is slow already.
      const vc = Math.min(env.vLimit(this.l, pressure > 0.6), env.vLimit(this.l + this.v * 0.5 + FRONT, pressure > 0.6));
      if (vc < vDes) {
        vDes = vc;
        state = 'curve';
      }
      if (stopLine < Infinity) {
        const d = stopLine - fr;
        const vs = Math.sqrt(2 * bComf * 0.85 * Math.max(0, d));
        if (vs < vDes) {
          vDes = vs;
          state = 'signal';
        }
      }
      if (lead) {
        const g = leadRear - fr - S0 - this.v * T_HEAD * 0.5;
        const vl = Math.sqrt(Math.max(0, lead.speed * lead.speed + 2 * bComf * 0.85 * Math.max(0, g)));
        if (vl < vDes) {
          vDes = vl;
          state = 'follow';
        }
      }
      if (this.filtering && this.split > 0.2) {
        // Passing between lanes: moderate speed (with lead() info a queue is passed at ≤ 20 km/h;
        // without it the queue's speed is unknown, so 32 km/h), more when far behind the server.
        const vf = Math.min(vMax, Math.max(env.lead ? 5.5 : 8, pressure > 0.3 ? vRef * (1 + pressure * 0.5) : 0));
        if (vf < vDes) vDes = vf;
        state = 'filter';
      }
      // Speed → acceleration, with a jerk limit (gentle when speeding up, quick when braking).
      let aDes = Math.max(-bHard, Math.min(aMax, 2.2 * (vDes - this.v)));
      // Feed-forward for hard targets: the deceleration actually needed to stop in time.
      const hard = Math.min(stopLine, leadRear - S0);
      if (hard < Infinity && this.v > 0.1) {
        const d = hard - fr;
        const need = d > 0.05 ? -(this.v * this.v) / (2 * d) : -bHard;
        if (need < -bComf * 0.7) aDes = Math.min(aDes, Math.max(-bHard, need * 1.05));
      }
      const jerk = aDes < this.a ? 20 : 7;
      this.a += Math.max(-jerk * h, Math.min(jerk * h, aDes - this.a));
      let v = this.v + this.a * h;
      if (v < 0) {
        v = 0;
        if (this.a < 0) this.a = 0;
      }
      let l = this.l + v * h;
      this.vTarget = vDes;
      // Hard limits (never into the car ahead, never across a red stop line).
      if (lead && l + FRONT > leadRear - 0.8) {
        l = Math.max(this.l, leadRear - 0.8 - FRONT);
        v = Math.min(v, lead.speed);
        this.stats.hardClamps++;
      }
      if (l + FRONT > stopLine) {
        l = Math.max(this.l, stopLine - FRONT);
        v = 0;
        this.a = 0;
        this.stats.hardClamps++;
      }
      if (l > env.lAuth + allowAhead) {
        l = Math.max(this.l, env.lAuth + allowAhead);
        v = Math.min(v, env.vAuth);
      }
      if (l >= env.len) {
        l = env.len;
        v = 0;
        this.a = 0;
      }
      const dl = l - this.l;
      // Lateral: change lanes only while moving forward (≥ 7 m of travel for a full lane split).
      const prev = this.split;
      const maxDs = dl / 7;
      this.split += Math.max(-maxDs, Math.min(maxDs, this.splitTarget - this.split));
      this.latSlope = dl > 1e-4 ? (this.split - prev) / dl : this.latSlope * 0.9;
      this.l = l;
      this.v = v;
    }
    this.braking = this.a < -0.6;
    if (state === 'signal' && this.v < 0.2) {
      if (!this.stoppedAtRed) this.stats.redStops++;
      this.stoppedAtRed = true;
    } else if (this.v > 1) this.stoppedAtRed = false;
    const atEnd = this.l >= env.len - 0.05;
    this.state = atEnd && this.v < 0.05 ? 'parked' : env.moving || this.v > 0.05 ? state : 'idle';
    this.stopReason = !env.moving && this.v < 0.05 && !atEnd ? 'not_started'
      : atEnd || state === 'arrive' ? 'destination'
      : state === 'signal' ? 'signal'
      : state === 'follow' ? 'traffic'
      : null;
    this.lag = env.lAuth - this.l;
    if (env.moving) {
      this.stats.maxLag = Math.max(this.stats.maxLag, this.lag);
      this.stats.maxLagSec = Math.max(this.stats.maxLagSec, this.lag / Math.max(3, vRef));
    }
  }
}
