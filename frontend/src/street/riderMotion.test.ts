import { describe, expect, it } from 'vitest';
import { FRONT, RiderMotion, type LeadInfo, type MotionEnv, type StopInfo } from './riderMotion';

/** A straight road of `len` metres; authority moves at vAuth from t = 0 (with a gentle start). */
function run(opts: {
  len?: number;
  vAuth?: number;
  seconds: number;
  stop?: (t: number) => StopInfo | null;
  lead?: (t: number, lFront: number) => LeadInfo | null;
  busy?: (t: number, l: number) => boolean;
  canFilter?: boolean;
  simulated?: boolean;
  moving?: (t: number) => boolean;
  lAuth?: (t: number) => number;
  vLimit?: (l: number) => number;
  fps?: number;
}) {
  const len = opts.len ?? 3000;
  const vA = opts.vAuth ?? 7;
  const duration = len / vA + 4; // ride time incl. ease
  const authAt = opts.lAuth ?? ((t: number) => Math.min(len, t < 4 ? (vA * t * t) / 8 : vA * (t - 2)));
  const m = new RiderMotion();
  const dt = 1 / (opts.fps ?? 60);
  const log: Array<{ t: number; l: number; v: number; a: number; lAuth: number; split: number }> = [];
  for (let t = 0; t < opts.seconds; t += dt) {
    const lAuth = authAt(t);
    const env: MotionEnv = {
      lAuth,
      vAuth: (authAt(t + 0.5) - authAt(t - 0.5 < 0 ? 0 : t - 0.5)) / (t - 0.5 < 0 ? t + 0.5 : 1),
      tRem: Math.max(0, duration - t),
      moving: opts.moving ? opts.moving(t) : lAuth < len,
      simulated: opts.simulated ?? true,
      len,
      vLimit: opts.vLimit ?? (() => 60),
      stopAhead: (l) => {
        const s = opts.stop?.(t) ?? null;
        return s && s.l >= l ? s : null;
      },
      lead: opts.lead ? (lFront) => opts.lead!(t, lFront) : undefined,
      busy: (l) => opts.busy?.(t, l) ?? false,
      canFilter: opts.canFilter ?? false,
    };
    m.update(dt, Math.ceil(dt / (1 / 60) - 1e-9), env);
    log.push({ t, l: m.l, v: m.v, a: m.a, lAuth, split: m.split });
  }
  return { m, log, len };
}

describe('RiderMotion', () => {
  it('tracks the server smoothly at a realistic speed and never runs ahead', () => {
    const { m, log } = run({ seconds: 120 });
    for (const p of log) expect(p.l).toBeLessThanOrEqual(p.lAuth + 2.001);
    const late = log.filter((p) => p.t > 20);
    for (const p of late) expect(Math.abs(p.lAuth - p.l)).toBeLessThan(10);
    for (const p of log) expect(p.a).toBeLessThanOrEqual(2.2 + 1e-6);
    expect(m.stats.resyncs).toBe(0);
  });

  it('never moves before the ride starts (mounting)', () => {
    const { log } = run({ seconds: 10, moving: () => false, lAuth: () => 0 });
    for (const p of log) expect(p.l).toBe(0);
  });

  it('stops before a red stop line, waits, and catches up after green', () => {
    const line = 400;
    const red = (t: number) => t > 40 && t < 66; // red while the rider arrives (~t = 57)
    const { m, log } = run({ seconds: 140, stop: (t) => ({ l: line, state: red(t) ? 'red' : 'green', redLeft: red(t) ? 66 - t : 0, id: 1 }) });
    const during = log.filter((p) => p.t > 40 && p.t < 66);
    for (const p of during) expect(p.l + FRONT).toBeLessThanOrEqual(line + 1e-6);
    const stopped = during.filter((p) => p.v < 0.05);
    expect(stopped.length).toBeGreaterThan(60); // it actually waited
    // Braking stayed within the hard limit.
    for (const p of log) expect(p.a).toBeGreaterThanOrEqual(-6.5 - 1e-6);
    expect(m.stats.redStops).toBe(1);
    // Caught up again later, bounded by its budget.
    const end = log.filter((p) => p.t > 125);
    for (const p of end) expect(p.lAuth - p.l).toBeLessThan(12);
    expect(m.stats.maxLag).toBeLessThan(200);
    expect(m.stats.redCreeps).toBe(0);
  });

  it('follows and stops behind a stopped car, then filters past it when allowed', () => {
    const carRear = 300;
    const lead = (_t: number, lFront: number): LeadInfo | null => (lFront < carRear ? { gap: carRear - lFront, speed: 0, kind: 'car-sedan' } : null);
    const { log, m } = run({ seconds: 70, lead, canFilter: false });
    for (const p of log) expect(p.l + FRONT).toBeLessThanOrEqual(carRear - 0.8 + 1e-6);
    expect(log.at(-1)!.v).toBeLessThan(0.05);
    expect(carRear - (log.at(-1)!.l + FRONT)).toBeGreaterThan(1.2);
    expect(m.filtering).toBe(false);

    const busy = (_t: number, l: number) => l > carRear - 10 && l < carRear + 6;
    const f = run({ seconds: 90, lead, canFilter: true, busy });
    expect(f.m.stats.filters).toBeGreaterThan(0);
    expect(Math.max(...f.log.map((p) => p.split))).toBeGreaterThan(0.95);
    expect(f.log.at(-1)!.l).toBeGreaterThan(carRear + 50);
  });

  it('waits behind a bus instead of filtering through it', () => {
    const lead = (_t: number, lFront: number): LeadInfo | null => (lFront < 300 ? { gap: 300 - lFront, speed: 0, kind: 'bus' } : null);
    const { log, m } = run({ seconds: 80, lead, canFilter: true, busy: () => true });
    for (const p of log) expect(p.l + FRONT).toBeLessThanOrEqual(300 - 0.8 + 1e-6);
    expect(m.filtering === false || log.every((p) => p.l + FRONT <= 299.2)).toBe(true);
  });

  it('keeps up with fast demo timing (36 m/s) and is caught up at arrival', () => {
    const len = 5500;
    const { log } = run({ len, vAuth: 36, seconds: 170 });
    const arrival = len / 36 + 2;
    const atArr = log.find((p) => p.t >= arrival)!;
    expect(len - atArr.l).toBeLessThan(3);
    for (const p of log) expect(p.l).toBeLessThanOrEqual(p.lAuth + 2.001);
  });

  it('slows for curves', () => {
    const vLimit = (l: number) => (l > 500 && l < 520 ? 4 : l <= 500 ? Math.min(60, Math.sqrt(16 + 2 * 3 * (500 - l))) : 60);
    const { log } = run({ seconds: 120, vLimit });
    const inCurve = log.filter((p) => p.l > 501 && p.l < 519);
    for (const p of inCurve) expect(p.v).toBeLessThan(4.6);
  });

  it('resyncs on a large authority jump instead of fast-forwarding', () => {
    const { m, log } = run({ seconds: 20, lAuth: (t) => (t < 10 ? 7 * t : 2500 + 7 * t) });
    expect(m.stats.resyncs).toBe(1);
    expect(log.at(-1)!.lAuth - log.at(-1)!.l).toBeLessThan(10);
  });

  it('follows the authority exactly for a real (GPS) delivery', () => {
    const red = { l: 100, state: 'red' as const, redLeft: 30, id: 1 };
    const { log } = run({ seconds: 40, simulated: false, stop: () => red });
    const late = log.filter((p) => p.t > 5);
    for (const p of late) expect(Math.abs(p.lAuth - p.l)).toBeLessThan(1.5);
  });
});
