/**
 * Adaptive quality for the street view: when the frame rate stays low, step the cost down one
 * notch at a time, cheapest-to-lose first. It only goes down, so it cannot oscillate.
 *
 * Measured in the street lab (production build, 1280×720, Radeon Vega 3, A/B medians of 3):
 * shadows off 36 → 51 fps; pixel ratio 0.85 35 → 39; a 1024 shadow map +2–4. Fewer shadow casters
 * (scatter, traffic, rider) and a shadow map drawn every other frame made no measurable difference,
 * so the shadow cost is in sampling it, and shadows are the last thing to go.
 */
export interface QualityState {
  pixelRatio: number;
  shadowMap: number;
  shadows: boolean;
  /** Seconds the frame rate has been below the threshold. */
  slowFor: number;
  /** Seconds left before another step may be taken (lets the last one take effect). */
  settle: number;
}

export const SLOW_FPS = 28;
/** Shadows are dropped only if the frame rate is still clearly bad after every other step. */
const NO_SHADOW_FPS = 24;
const SLOW_SECONDS = 3;
const SETTLE_SECONDS = 2;
const MIN_PIXEL_RATIO = 0.85;

export function initialQuality(pixelRatio: number, shadowMap: number): QualityState {
  return { pixelRatio, shadowMap, shadows: true, slowFor: 0, settle: 0 };
}

/** Advance by `dt` seconds at frame rate `fps`; returns the new state (same object if nothing changed). */
export function stepQuality(q: QualityState, fps: number, dt: number): QualityState {
  const settle = Math.max(0, q.settle - dt);
  const slowFor = fps < SLOW_FPS && settle === 0 ? q.slowFor + dt : 0;
  if (slowFor <= SLOW_SECONDS) return slowFor === q.slowFor && settle === q.settle ? q : { ...q, slowFor, settle };
  const next = { ...q, slowFor: 0, settle: SETTLE_SECONDS };
  if (q.pixelRatio > 1) next.pixelRatio = Math.max(1, q.pixelRatio - 0.25);
  else if (q.shadows && q.shadowMap > 1024) next.shadowMap = 1024;
  else if (q.pixelRatio > MIN_PIXEL_RATIO) next.pixelRatio = MIN_PIXEL_RATIO;
  else if (q.shadows && fps < NO_SHADOW_FPS) next.shadows = false;
  else return { ...q, slowFor: 0, settle };
  return next;
}
