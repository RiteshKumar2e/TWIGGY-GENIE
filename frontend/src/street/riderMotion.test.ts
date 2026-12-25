import { describe, expect, it } from 'vitest';
import { A_MAX, B_HARD, FRONT, RiderMotion, V_CATCH, type LeadInfo, type MotionEnv, type StopInfo } from './riderMotion';

/** A straight road of `len` metres; authority moves at vAuth from t = 0 (with a gentle start). */
function run(opts: {
  len?: number;
  vAuth?: number;
  seconds: number;
  stop?: (t: number) => StopInfo | null;
  /** Several stop lines: the first one at or after l. */
  stops?: (t: number, l: number) => StopInfo | null;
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
      moving: opts.moving ? opts.moving(t) : true, // the ride has started (the server reaching the door does not stop a rider still on the way)
      simulated: opts.simulated ?? true,
      len,
      vLimit: opts.vLimit ?? (() => 60),
      stopAhead: (l) => {
        if (opts.stops) return opts.stops(t, l);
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
  it('follows the server at a scooter pace, never ahead of it, and parks at the door', { timeout: 20_000 }, () => {
    const len = 1500;
    const { m, log } = run({ len, seconds: 260 });
    for (const p of log) expect(p.l).toBeLessThanOrEqual(p.lAuth + 2.001);
    for (const p of log.filter((q) => q.t > 20)) expect(Math.abs(p.lAuth - p.l)).toBeLessThan(10);
    for (const p of log) {
      expect(p.v).toBeLessThanOrEqual(V_CATCH + 1e-6);
      expect(p.a).toBeLessThanOrEqual(A_MAX + 1e-6);
      expect(p.a).toBeGreaterThanOrEqual(-B_HARD - 1e-6);
    }
    const serverArrival = len / 7 + 2;
    const parkedAt = log.find((p) => p.l >= len - 0.05 && p.v < 0.05)!;
    expect(parkedAt).toBeDefined();
    expect(Math.abs(parkedAt.t - serverArrival)).toBeLessThan(5);
    expect(m.state).toBe('parked');
    expect(m.stopReason).toBe('destination');
    expect(m.stats.resyncs).toBe(0);
  });

  it('moves the same physical distance at 15, 30, 60 and 144 fps', () => {
    const at = (fps: number) => {
      const { log } = run({ len: 2000, seconds: 70, fps });
      return log.filter((p) => p.t <= 60).at(-1)!.l;
    };
    const ref = at(60);
    for (const fps of [15, 30, 144]) expect(Math.abs(at(fps) - ref)).toBeLessThan(0.8);
  });

  it('a short ride (300 m in 90 s, the backend 12 km/h floor) arrives with the server, never before it', () => {
    const len = 300;
    const { m, log } = run({ len, seconds: 100, lAuth: (t) => Math.min(len, (len * t) / 90) });
    for (const p of log) expect(p.l).toBeLessThanOrEqual(p.lAuth + 2.001);
    expect(m.l).toBeCloseTo(len, 1);
    expect(m.stopReason).toBe('destination');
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
    // Then it catches up again within a scooter's limits.
    for (const p of log) expect(p.v).toBeLessThanOrEqual(V_CATCH + 1e-6);
    const end = log.filter((p) => p.t > 125);
    for (const p of end) expect(p.lAuth - p.l).toBeLessThan(12);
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

  it('waits behind a slow bus instead of filtering through it', () => {
    // The bus creeps along at 1 m/s: the rider follows it, never squeezes past.
    const lead = (t: number, lFront: number): LeadInfo | null => {
      const rear = 300 + t;
      return lFront < rear ? { gap: rear - lFront, speed: 1, kind: 'bus' } : null;
    };
    const { log, m } = run({ seconds: 80, lead, canFilter: true, busy: () => true });
    for (const p of log) expect(p.l + FRONT).toBeLessThanOrEqual(300 + p.t - 0.8 + 1e-6);
    expect(m.filtering).toBe(false);
  });

  it('passes a bus that has stood still too long (no deadlock), but never through a red light', () => {
    const lead = (_t: number, lFront: number): LeadInfo | null => (lFront < 300 ? { gap: 300 - lFront, speed: 0, kind: 'bus' } : null);
    const { log } = run({ seconds: 120, lead, canFilter: true, busy: (_t, l) => l > 285 && l < 305 });
    const stopped = log.filter((p) => p.v < 0.05 && p.l > 250 && p.l < 300);
    expect(stopped.length).toBeGreaterThan(60 * 5); // it waited first
    expect(log.at(-1)!.l).toBeGreaterThan(400); // then passed
    for (const p of log) expect(p.v).toBeLessThanOrEqual(V_CATCH + 1e-6);
    // A bus queued at a red light is waited out with it, however long.
    const red = { l: 320, state: 'red' as const, redLeft: 200, id: 9 };
    const r = run({ seconds: 120, lead, canFilter: true, busy: () => false, stop: () => red });
    for (const p of r.log) expect(p.l + FRONT).toBeLessThanOrEqual(320 + 1e-6);
  });

  it('never exceeds V_CATCH (55 km/h), even if a server timing were impossibly fast (it resyncs instead of racing)', () => {
    const len = 5500;
    const { m, log } = run({ len, vAuth: 36, seconds: 170 });
    for (const p of log) {
      expect(p.v).toBeLessThanOrEqual(V_CATCH + 1e-6);
      expect(p.a).toBeLessThanOrEqual(A_MAX + 1e-6);
    }
    expect(m.stats.resyncs).toBeGreaterThan(0);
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

  // ── Red-light compliance: the scooter's front never passes a stop line while it is red. ──
  /** Signal with a 40 s cycle: green 0–16, amber 16–19, red 19–40 (shifted by `offset`). */
  const phase = (t: number, offset: number): StopInfo['state'] => {
    const u = (((t + offset) % 40) + 40) % 40;
    return u < 16 ? 'green' : u < 19 ? 'amber' : 'red';
  };
  const redLeftAt = (t: number, offset: number) => {
    const u = (((t + offset) % 40) + 40) % 40;
    return u >= 19 ? 40 - u : 0;
  };
  /** Every logged step where a red line is behind the front of the scooter (a violation). */
  const violations = (log: Array<{ t: number; l: number }>, lines: Array<{ l: number; offset: number }>) => {
    const bad: string[] = [];
    let prev = 0;
    for (const p of log) {
      for (const ln of lines) {
        // Crossed during this step while red (it may only cross on green/amber).
        if (prev + FRONT <= ln.l && p.l + FRONT > ln.l + 1e-6 && phase(p.t, ln.offset) === 'red') bad.push(`t=${p.t.toFixed(2)} line ${ln.l}`);
      }
      prev = p.l;
    }
    return bad;
  };

  it('waits out an already-red light even with fast demo timing (never creeps through)', () => {
    const line = 600;
    const red = (t: number) => t > 5 && t < 90;
    const { m, log } = run({ vAuth: 36, len: 5400, seconds: 110, stop: (t) => ({ l: line, state: red(t) ? 'red' : 'green', redLeft: red(t) ? 90 - t : 0, id: 1 }) });
    expect(log.filter((q) => q.t > 80 && q.t < 89).every((q) => q.v < 0.05)).toBe(true);
    for (const p of log.filter((q) => red(q.t))) expect(p.l + FRONT).toBeLessThanOrEqual(line + 1e-6);
    expect(m.stats.redStops).toBe(1);
  });

  it('stops when the light turns from green to red during the approach', () => {
    const line = 300;
    // Green until t = 38 (the rider is ~40 m short then at 7 m/s), amber 38–41, red 41–70.
    const st = (t: number): StopInfo => ({ l: line, state: t < 38 ? 'green' : t < 41 ? 'amber' : t < 70 ? 'red' : 'green', redLeft: t >= 41 && t < 70 ? 70 - t : 0, id: 3 });
    const { log } = run({ seconds: 90, stop: st });
    for (const p of log.filter((q) => q.t >= 41 && q.t < 70)) expect(p.l + FRONT).toBeLessThanOrEqual(line + 1e-6);
    const waited = log.filter((q) => q.t > 45 && q.t < 69 && q.v < 0.05);
    expect(waited.length).toBeGreaterThan(60 * 20); // stationary for (nearly) the whole red
    // Then it goes again after green.
    expect(log.at(-1)!.l + FRONT).toBeGreaterThan(line + 20);
  });

  it('never crosses a red line at a low frame rate (large time steps)', () => {
    const lines = [{ l: 350, offset: 0 }, { l: 900, offset: 13 }];
    const stops = (t: number, l: number): StopInfo | null => {
      const ln = lines.find((x) => x.l >= l);
      return ln ? { l: ln.l, state: phase(t, ln.offset), redLeft: redLeftAt(t, ln.offset), id: ln.l } : null;
    };
    for (const fps of [4, 10, 30]) {
      const { log } = run({ seconds: 200, len: 1400, fps, stops });
      expect(violations(log, lines)).toEqual([]);
      expect(log.at(-1)!.l).toBeGreaterThan(1300); // and it still gets there
    }
  });

  it('obeys several consecutive signals and only crosses on green or a committed amber', () => {
    const lines = [150, 420, 700, 1000, 1350].map((l, i) => ({ l, offset: i * 11 }));
    const stops = (t: number, l: number): StopInfo | null => {
      const ln = lines.find((x) => x.l >= l);
      return ln ? { l: ln.l, state: phase(t, ln.offset), redLeft: redLeftAt(t, ln.offset), id: ln.l } : null;
    };
    const { m, log } = run({ seconds: 320, len: 1600, stops });
    expect(violations(log, lines)).toEqual([]);
    expect(m.stats.redStops).toBeGreaterThan(0);
    expect(log.at(-1)!.l).toBeGreaterThan(1550);
  });

  it('does not stop for a perpendicular signal (no stop line on its own path)', () => {
    // The cross street's red is not on the rider's path: stopAhead reports nothing.
    const { m, log } = run({ seconds: 80, stops: () => null });
    expect(m.stats.redStops).toBe(0);
    expect(log.filter((p) => p.t > 10 && p.v < 0.5).length).toBe(0);
  });

  it('waits behind a car stopped past the line even when the light is green', () => {
    const line = 250;
    const carRear = line + 6; // a car blocking the junction exit
    const { log } = run({
      seconds: 70,
      stop: () => ({ l: line, state: 'green', redLeft: 0, id: 9 }),
      lead: (t, lFront) => (t < 55 && carRear > lFront ? { gap: carRear - lFront, speed: 0, kind: 'car' } : null),
    });
    for (const p of log.filter((q) => q.t < 55)) expect(p.l + FRONT).toBeLessThan(carRear);
    expect(log.at(-1)!.l + FRONT).toBeGreaterThan(carRear + 10); // moves on once it clears
  });

  it('makes up a red light at a 40 km/h server pace when the road cap is V_CATCH (a 40 km/h cap never could)', { timeout: 20_000 }, () => {
    // The server averages 40 km/h; a 25 s red light at 600 m puts the rider ~280 m behind.
    const vAuth = 40 / 3.6;
    const red = (t: number) => t > 40 && t < 65;
    const stop = (t: number): StopInfo => ({ l: 600, state: red(t) ? 'red' : 'green', redLeft: red(t) ? 65 - t : 0, id: 1 });
    const lagAt = (cap: number, at: number) => {
      const { log } = run({ len: 4000, vAuth, seconds: 200, stop, vLimit: () => cap });
      const p = log.find((q) => q.t >= at)!;
      return p.lAuth - p.l;
    };
    // Old road cap (40 km/h = the average itself): still far behind two minutes after the light.
    expect(lagAt(vAuth, 190)).toBeGreaterThan(100);
    // V_CATCH road cap: back with the server.
    expect(lagAt(V_CATCH, 190)).toBeLessThan(15);
  });
});
