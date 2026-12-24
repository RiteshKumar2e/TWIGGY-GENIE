/**
 * The rider motion controller: the DISPLAYED scooter's own position and speed along its path, so it
 * can accelerate, brake for curves, stop at red signals and queue behind traffic like a real rider,
 * while still tracking the server's authoritative position.
 *
 * Coordinates: stations ℓ in metres along the rider's path (riderRoute.ts). Time: simulation seconds
 * from simClock.ts. Pure TypeScript (no three.js), unit-tested in riderMotion.test.ts.
 *
 * Contract with the server (authority, ℓ_auth):
 *  - the rider never runs more than AHEAD metres ahead of ℓ_auth (0 before the ride starts: the scooter
 *    never moves while the rider mounts);
 *  - it may fall behind (signals, queues, curves) by at most a lag budget, then catches up at a bounded
 *    speed. The budget is the smaller of LAG_CAP_SEC seconds of the server's speed and what can still be
 *    recovered before the server's arrival time (so it is fully caught up when the hand-over starts);
 *  - past the budget it takes the least-bad realistic option: it filters between lanes past queued
 *    cars and two-wheelers (Indian two-wheeler practice) and, only if a red light would push it beyond
 *    the budget, proceeds slowly through the junction (cross traffic yields to it; counted in stats);
 *  - beyond LAG_CUT (tab asleep, server jump) it resynchronises outright: no fast-forward, no replay.
 *  - when the server says the delivery is NOT simulated (real GPS), the rider follows the authority only
 *    and traffic has to give way (motion never alters a real position for decoration).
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
  /** Server says the rider is riding (in_transit / arriving). */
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
  redCreeps: number;
  filters: number;
  resyncs: number;
  hardClamps: number;
  aheadClamps: number;
}

export const FRONT = 0.95; // m from the scooter's ground point to its front wheel
const AHEAD = 2; // m the display may run ahead of the server
const S0 = 2.0; // m standstill gap to the vehicle ahead
const T_HEAD = 0.9; // s time headway when following
const STOP_MARGIN = 0.4; // m short of the stop line
const LAG_CAP_SEC = 20;
const LAG_CAP_MIN = 40;
const V_CAP = 13.9; // m/s (50 km/h) top speed of a city scooter when it has to catch up
const K_CATCH = 0.15; // 1/s: lag → extra speed
const FILTER_WAIT = 2.5; // s stopped behind a vehicle before filtering past it
const UNFILTERABLE = /bus|truck|garbage/i;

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
  state: 'idle' | 'cruise' | 'curve' | 'follow' | 'signal' | 'filter' | 'catchup' | 'real' = 'idle';
  stats: MotionStats = { maxLag: 0, maxLagSec: 0, redStops: 0, redCreeps: 0, filters: 0, resyncs: 0, hardClamps: 0, aheadClamps: 0 };
  lag = 0;
  budget = 0;
  private init = false;
  private waitBehind = 0;
  private clearFor = 0;
  private latch = new Map<number, 'stop' | 'go' | 'creep'>();
  private lastStopId = -1;
  private stoppedAtRed = false;

  /** Jump to the authority (first frame, long gap, server jump). Never replays anything. */
  resync(lAuth: number, vAuth: number, len: number) {
    this.l = Math.max(0, Math.min(len, lAuth));
    this.v = Math.max(0, vAuth);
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
    const vMax = Math.max(V_CAP, vRef * 1.35 + 2);
    let budget = Math.max(LAG_CAP_MIN, LAG_CAP_SEC * vRef);
    if (env.tRem !== null) budget = Math.min(budget, Math.max(0, 0.75 * (vMax * Math.max(0, env.tRem) - remaining)));
    if (!env.moving) budget = Math.max(budget, 0);
    this.budget = budget;
    const lagCut = Math.max(300, 2 * Math.max(LAG_CAP_MIN, LAG_CAP_SEC * vRef));
    let lag = env.lAuth - this.l;
    if (lag > lagCut || lag < -30) {
      this.resync(env.lAuth - (env.moving ? 1 : 0), env.vAuth, env.len);
      lag = env.lAuth - this.l;
    }
    const pressure = budget > 0 ? Math.max(0, lag) / budget : lag > 0.5 ? 2 : 0;
    // Comfort limits, scaled up only when the server's own timing is far faster than a real rider.
    const aMax = Math.min(6, Math.max(2.2, vRef / 5));
    const bComf = Math.min(6, Math.max(3.5, vRef / 3));
    const bHard = Math.max(6.5, bComf + 2);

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
    let creep = false;
    if (stop) {
      const d = stop.l - STOP_MARGIN - front;
      let dec = this.latch.get(stop.id);
      if (stop.state === 'green') {
        if (dec !== 'creep') dec = undefined;
        this.latch.delete(stop.id);
      } else if (stop.state === 'amber') {
        if (dec === undefined) dec = d > (this.v * this.v) / (2 * bComf) ? 'stop' : 'go';
      } else {
        // Red. Wait unless the wait would push the rider past its budget (then the least-bad option).
        const affordable = vRef > 0.5 ? (budget - Math.max(0, lag)) / vRef : Infinity;
        if (dec === undefined || dec === 'go') {
          // Committed on amber and too close to stop comfortably: clear the junction.
          if (dec === 'go' && d < (this.v * this.v) / (2 * bHard) + 1) dec = 'go';
          else dec = env.moving && stop.redLeft > affordable + 1 && pressure > 0.6 ? 'creep' : 'stop';
        }
      }
      if (dec) this.latch.set(stop.id, dec);
      if (dec === 'stop') stopLine = stop.l - STOP_MARGIN;
      if (dec === 'creep') {
        creep = true;
        if (stop.id !== this.lastStopId) this.stats.redCreeps++;
        this.lastStopId = stop.id;
      }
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
    this.splitTarget = this.filtering ? 1 : 0;
    // While filtering, two-wheelers and cars are passed; a bus or truck still has to be waited for.
    if (this.filtering && lead && !UNFILTERABLE.test(lead.kind)) {
      lead = null;
      leadRear = Infinity;
    }

    // ── Integrate. ──
    let state: RiderMotion['state'] = 'cruise';
    for (let i = 0; i < steps; i++) {
      if (lead) leadRear += lead.speed * h;
      const lagI = env.lAuth - this.l;
      const fr = this.l + FRONT;
      let vDes = Math.min(vMax, Math.max(0, env.vAuth + K_CATCH * lagI + (pressure > 0.5 ? (pressure - 0.5) * 4 : 0)));
      state = lagI > 15 ? 'catchup' : 'cruise';
      // Never ahead of the server by more than AHEAD (0 before the ride: the scooter waits).
      const allowAhead = env.moving ? AHEAD : 0;
      const ahead = env.lAuth + allowAhead - this.l;
      vDes = Math.min(vDes, Math.max(0, env.vAuth + 1.2 * ahead));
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
      // Creeping through a red only near the junction (cross traffic yields to the rider's corridor).
      if (creep && stop && stop.l - fr < 25) vDes = Math.min(vDes, 4);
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
        const vf = Math.max(env.lead ? 5.5 : 9, pressure > 0.3 ? vRef * (1 + pressure * 0.5) : 0);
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
      // Hard limits (never into the car ahead, never across a red stop line, never ahead of the server).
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
        this.stats.aheadClamps++;
      }
      l = Math.min(env.len, l);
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
    this.state = env.moving || this.v > 0.05 ? state : 'idle';
    this.lag = env.lAuth - this.l;
    if (env.moving) {
      this.stats.maxLag = Math.max(this.stats.maxLag, this.lag);
      this.stats.maxLagSec = Math.max(this.stats.maxLagSec, this.lag / Math.max(3, vRef));
    }
  }
}
