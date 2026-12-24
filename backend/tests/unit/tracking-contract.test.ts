import { describe, expect, it } from 'vitest';
import { cumulativeKm, type LngLat } from '../../src/domain/route.js';
import {
  deliveredDueAtMs, legDistance, legLockMs, legSecondsForKm, minLegMs, physicalLegSeconds, rideLeg, routeVersion, ROUTE_LOCK_GRACE_MS, TYPICAL_RIDE_KM,
  type LegPolicy, type LegRow,
} from '../../src/domain/rideTiming.js';
import { createIdSequence, parseLastEventId } from '../../src/lib/sseIds.js';
import { computeTracking, trackingEvents, type TrackingInputs } from '../../src/services/tracking.service.js';

const ROUTE: LngLat[] = [
  [77.59, 12.97],
  [77.6, 12.97],
  [77.6, 12.98],
];
const T0 = Date.parse('2026-12-22T12:00:00Z');
const PICKUP = 30_000;
const HANDOVER = 36_000;
const RESTAURANT = { lat: 12.97, lng: 77.59 };

const policy = (over: Partial<LegPolicy> = {}): LegPolicy => ({ fixedSeconds: null, speedKmph: 24, minSeconds: 120, maxSeconds: 2700, roadFactor: 1.3, ...over });
const row = (over: Partial<LegRow> = {}): LegRow => ({
  routeSource: 'osrm', routeDistanceM: 5000, routeAttemptedAt: T0 - 60_000, destSource: 'saved_coordinates', destLat: 12.98, destLng: 77.6, createdAt: T0 - 120_000, ...over,
});

describe('ride duration from distance and speed', () => {
  it('turns road distance into a realistic urban ride time', () => {
    // 5 km at 24 km/h = 12.5 min = 750 s.
    expect(legSecondsForKm(5, policy())).toBe(750);
    // 1.2 km at 24 km/h = 180 s.
    expect(legSecondsForKm(1.2, policy())).toBe(180);
    // 10 km at 24 km/h = 1500 s.
    expect(legSecondsForKm(10, policy())).toBe(1500);
  });

  it('clamps very short and very long routes', () => {
    expect(legSecondsForKm(0.2, policy())).toBe(120); // 30 s raw → min
    expect(legSecondsForKm(0, policy())).toBe(120);
    expect(legSecondsForKm(39, policy())).toBe(2700); // 5850 s raw → max
    expect(legSecondsForKm(5, policy({ minSeconds: 900 }))).toBe(900);
  });

  it('keeps DELIVERY_LEG_SECONDS as a demo override, but never faster than a scooter can ride it', () => {
    const fixed = policy({ fixedSeconds: 150 });
    // 500 m in 150 s (12 km/h): within the physical band, kept.
    expect(rideLeg({ dispatchedAtMs: T0, pickupMs: PICKUP, restaurant: RESTAURANT, row: row({ routeDistanceM: 500 }) }, fixed)).toEqual({ ms: 150_000, basis: 'fixed', km: 0.5 });
    // 5.5 km in 150 s would be 132 km/h: lengthened to MAX_AVG_RIDE_KMPH (44 km/h) = 450 s.
    expect(rideLeg({ dispatchedAtMs: T0, pickupMs: PICKUP, restaurant: RESTAURANT, row: row({ routeDistanceM: 5500 }) }, fixed).ms).toBe(450_000);
    expect(rideLeg({ dispatchedAtMs: T0, pickupMs: PICKUP, restaurant: RESTAURANT, row: row({ routeDistanceM: 30_000 }) }, fixed).ms).toBe(2_455_000); // 30 km at 44 km/h
    expect(minLegMs(fixed)).toBe(150_000);
    expect(minLegMs(policy())).toBe(10_000);
  });

  it('keeps every leg inside a scooter\'s physical band (12–44 km/h average)', () => {
    expect(physicalLegSeconds(150, 5.5)).toBe(450); // too fast → 44 km/h
    expect(physicalLegSeconds(120, 0.3)).toBe(90); // 9 km/h crawl → 12 km/h
    expect(physicalLegSeconds(750, 5)).toBe(750); // 24 km/h: unchanged
    expect(physicalLegSeconds(120, 0)).toBe(10);
    // Distance mode: a 300 m ride no longer crawls for the 120 s minimum.
    expect(rideLeg({ dispatchedAtMs: T0, pickupMs: PICKUP, restaurant: RESTAURANT, row: row({ routeDistanceM: 300 }) }, policy()).ms).toBe(90_000);
  });

  it('uses the stored road distance when the route was known by the lock time', () => {
    const leg = rideLeg({ dispatchedAtMs: T0, pickupMs: PICKUP, restaurant: RESTAURANT, row: row() }, policy());
    expect(leg).toEqual({ ms: 750_000, basis: 'distance', km: 5 });
    // Fetched right after dispatch (the simulator's dispatch hook) still counts.
    expect(rideLeg({ dispatchedAtMs: T0, pickupMs: PICKUP, restaurant: RESTAURANT, row: row({ routeAttemptedAt: T0 + 2_000 }) }, policy()).basis).toBe('distance');
    // Before dispatch any known route counts.
    expect(rideLeg({ dispatchedAtMs: null, pickupMs: PICKUP, restaurant: RESTAURANT, row: row({ routeAttemptedAt: T0 + 9e9 }) }, policy()).basis).toBe('distance');
  });

  it('never changes the leg of a started ride when a late route arrives', () => {
    const lock = legLockMs(T0, PICKUP);
    expect(lock).toBe(T0 + Math.max(PICKUP, ROUTE_LOCK_GRACE_MS));
    // Routing failed at dispatch: straight-line estimate from the destination snapshot.
    const failed = row({ routeSource: 'unavailable', routeDistanceM: null, routeAttemptedAt: T0 + 1_000 });
    const before = rideLeg({ dispatchedAtMs: T0, pickupMs: PICKUP, restaurant: RESTAURANT, row: failed }, policy());
    expect(before.basis).toBe('estimate');
    // A retry succeeds a minute later: the map gets the road, but the leg stays the same.
    const late = row({ routeSource: 'osrm', routeDistanceM: 9000, routeAttemptedAt: T0 + 61_000 });
    const after = rideLeg({ dispatchedAtMs: T0, pickupMs: PICKUP, restaurant: RESTAURANT, row: late }, policy());
    expect(after).toEqual(before);
  });

  it('falls back to a typical distance without any destination known in time', () => {
    expect(legDistance({ dispatchedAtMs: T0, pickupMs: PICKUP, restaurant: RESTAURANT, row: null }, 1.3)).toEqual({ km: TYPICAL_RIDE_KM, basis: 'estimate' });
    // A destination saved after dispatch (snapshot taken after the lock) does not change it either.
    const lateDest = row({ routeSource: 'unavailable', routeDistanceM: null, routeAttemptedAt: null, createdAt: T0 + 120_000 });
    expect(legDistance({ dispatchedAtMs: T0, pickupMs: PICKUP, restaurant: RESTAURANT, row: lateDest }, 1.3).km).toBe(TYPICAL_RIDE_KM);
    const missing = row({ routeSource: 'unavailable', routeDistanceM: null, destSource: 'missing_coordinates', destLat: null, destLng: null });
    expect(legDistance({ dispatchedAtMs: T0, pickupMs: PICKUP, restaurant: RESTAURANT, row: missing }, 1.3).km).toBe(TYPICAL_RIDE_KM);
  });
});

describe('one clock: tracking and the simulator agree on DELIVERED', () => {
  const routeKm = cumulativeKm(ROUTE).at(-1)!;
  const leg = rideLeg({ dispatchedAtMs: T0, pickupMs: PICKUP, restaurant: RESTAURANT, row: row({ routeDistanceM: Math.round(routeKm * 1000) }) }, policy());
  const inputs: TrackingInputs = {
    orderId: 'ord_test0001', status: 'OUT_FOR_DELIVERY', dispatchedAtMs: T0, deliveredAtMs: null, restaurant: { name: 'Test Kitchen', ...RESTAURANT },
    destination: { lat: 12.98, lng: 77.6 }, destProblem: null, needsLocation: false, route: ROUTE, routeKm, routeProblem: null,
    legMs: leg.ms, legBasis: leg.basis, pickupMs: PICKUP, handoverMs: HANDOVER,
  };

  it('reports the per-order leg, its basis and the matching arrival time', () => {
    const v = computeTracking(inputs, T0 + PICKUP + 1000);
    expect(v.leg_seconds * 1000).toBe(leg.ms);
    expect(v.leg_basis).toBe('distance');
    expect(Date.parse(v.estimated_arrival_at!)).toBe(T0 + PICKUP + leg.ms);
    // Average speed over the ride is the configured urban speed (within rounding to whole seconds).
    expect(routeKm / (v.leg_seconds / 3600)).toBeCloseTo(24, 0);
  });

  it('is at the door exactly when the ride ends, and the hand-over ends when the simulator delivers', () => {
    const due = deliveredDueAtMs(T0, PICKUP, leg.ms, HANDOVER);
    expect(computeTracking(inputs, T0 + PICKUP + leg.ms - 1000).state).not.toBe('at_door');
    const atDoor = computeTracking(inputs, T0 + PICKUP + leg.ms);
    expect(atDoor.state).toBe('at_door');
    expect(Date.parse(atDoor.handover!.ends_at)).toBe(due);
    // Just before `due` the hand-over is still running; the simulator must not deliver then.
    expect(computeTracking(inputs, due - 1).handover!.phase).not.toBe('complete');
  });
});

describe('tracking contract: seq, simulated, route_version', () => {
  const inputs: TrackingInputs = {
    orderId: 'ord_test0001', status: 'OUT_FOR_DELIVERY', dispatchedAtMs: T0, deliveredAtMs: null, restaurant: { name: 'Test Kitchen', ...RESTAURANT },
    destination: { lat: 12.98, lng: 77.6 }, destProblem: null, needsLocation: false, route: ROUTE, routeKm: cumulativeKm(ROUTE).at(-1)!, routeProblem: null, legMs: 180_000,
  };

  it('seq is the computation time and grows with the clock', () => {
    const times = [T0 + 1000, T0 + 3000, T0 + 5000, T0 + 200_000];
    const seqs = times.map((t) => computeTracking(inputs, t).seq);
    expect(seqs).toEqual(times);
    for (let k = 1; k < seqs.length; k++) expect(seqs[k]!).toBeGreaterThan(seqs[k - 1]!);
  });

  it('marks the rider as simulated in every state', () => {
    for (const status of ['PLACED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'] as const) {
      expect(computeTracking({ ...inputs, status, deliveredAtMs: status === 'DELIVERED' ? T0 + 300_000 : null }, T0 + 60_000).simulated).toBe(true);
    }
    expect(computeTracking(inputs, T0).mode).toBe('simulated');
  });

  it('route_version is stable for the same geometry and changes with it', () => {
    const a = computeTracking(inputs, T0 + 10_000).route_version;
    const b = computeTracking({ ...inputs, route: ROUTE.map((c) => [c[0], c[1]] as LngLat) }, T0 + 99_000).route_version;
    expect(a).toMatch(/^r1-3-[0-9a-f]{8}$/);
    expect(b).toBe(a);
    expect(routeVersion(ROUTE)).toBe(a);
    expect(routeVersion([...ROUTE, [77.61, 12.99]])).not.toBe(a);
    expect(routeVersion([[77.59, 12.97], [77.6, 12.97], [77.6, 12.981]])).not.toBe(a);
    expect(computeTracking({ ...inputs, route: null, routeKm: null }, T0).route_version).toBeNull();
  });

  it('keeps the existing fields and their meaning', () => {
    const v = computeTracking(inputs, T0 + 90_000);
    expect(v).toMatchObject({ order_id: 'ord_test0001', mode: 'simulated', leg_seconds: 180, dispatched_at: new Date(T0).toISOString(), leg_basis: 'fixed' });
    expect(v.rider?.progress).toBe(0.5);
  });

  it('events carry the seq of the view they came from', () => {
    const prev = computeTracking(inputs, T0 + 10_000);
    const next = computeTracking(inputs, T0 + 12_000);
    const evs = trackingEvents(prev, next);
    expect(evs.length).toBeGreaterThan(0);
    for (const e of evs) expect(e.seq).toBe(next.seq);
  });
});

describe('SSE ids', () => {
  it('are strictly increasing even within one millisecond', () => {
    const next = createIdSequence();
    const ids = [next(1000), next(1000), next(999), next(5000), next(5000)];
    expect(ids).toEqual([1000, 1001, 1002, 5000, 5001]);
  });

  it('stay above a reconnecting client\'s Last-Event-ID', () => {
    const next = createIdSequence(parseLastEventId('9000'));
    expect(next(5000)).toBe(9001);
    expect(next(20_000)).toBe(20_000);
  });

  it('parse Last-Event-ID from the header first, then the query, ignoring junk', () => {
    expect(parseLastEventId('123', '456')).toBe(123);
    expect(parseLastEventId(undefined, '456')).toBe(456);
    expect(parseLastEventId('abc', undefined)).toBe(0);
    expect(parseLastEventId('-5', '1e9')).toBe(0);
    expect(parseLastEventId(['1'], undefined)).toBe(0);
  });
});
