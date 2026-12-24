/**
 * The street scene's one simulation clock. Every moving thing (rider controller, traffic, people,
 * signals' animation) advances by the dt this clock hands out, from one requestAnimationFrame loop.
 *
 *  - monotonic: built on performance.now(), never on Date.now() (which can jump);
 *  - bounded: a frame's dt is split into substeps of at most `maxStep`;
 *  - gaps: a frame longer than `gapSeconds` (background tab, device sleep, debugger) is NOT simulated
 *    step by step; the frame reports `gap = true` and the caller resynchronises to the authority;
 *  - dev controls: `scale` (0 = paused, 1 = real time, >1 = fast) — only the dev street lab changes it.
 */
export interface Tick {
  /** Simulation seconds to advance this frame (already scaled; 0 when paused or on a gap). */
  dt: number;
  /** Real seconds since the previous frame (unscaled, unclamped). */
  realDt: number;
  /** True when the frame gap was too long to simulate: resync instead. */
  gap: boolean;
  /** Substep count and size covering dt. */
  steps: number;
  step: number;
}

export class SimClock {
  private last = -1;
  /** Total simulated seconds (monotonic). */
  time = 0;
  constructor(
    private readonly scale: () => number = () => 1,
    private readonly maxStep = 1 / 60,
    private readonly gapSeconds = 1,
  ) {}

  tick(nowMs = performance.now()): Tick {
    const realDt = this.last < 0 ? 0 : Math.max(0, (nowMs - this.last) / 1000);
    this.last = nowMs;
    if (realDt > this.gapSeconds) return { dt: 0, realDt, gap: true, steps: 0, step: 0 };
    const k = Math.max(0, Math.min(16, this.scale()));
    // Even at 16× a frame never asks for more than 1 s of simulation.
    const dt = Math.min(1, realDt * k);
    const steps = dt > 0 ? Math.ceil(dt / this.maxStep - 1e-9) : 0;
    this.time += dt;
    return { dt, realDt, gap: false, steps, step: steps ? dt / steps : 0 };
  }
}
