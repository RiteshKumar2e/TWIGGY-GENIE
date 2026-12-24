import { describe, expect, it } from 'vitest';
import { cumulativeKm, distanceAtProgress, legProgress, parseOsrmRoute, pointAlong, simplifyRoute, timeProfile, type LngLat } from '../../src/domain/route.js';
import { computeTracking, trackingEvents, type TrackingInputs } from '../../src/services/tracking.service.js';

// A small L-shaped road in Bengaluru: east, then north.
const ROUTE: LngLat[] = [
  [77.59, 12.97],
  [77.6, 12.97],
  [77.6, 12.98],
];
const T0 = Date.parse('2026-12-22T12:00:00Z');
const LEG = 180_000;

const inputs = (over: Partial<TrackingInputs> = {}): TrackingInputs => ({
  orderId: 'ord_test0001',
  status: 'OUT_FOR_DELIVERY',
  dispatchedAtMs: T0,
  deliveredAtMs: null,
  restaurant: { name: 'Test Kitchen', lat: 12.97, lng: 77.59 },
  destination: { lat: 12.98, lng: 77.6 },
  destProblem: null,
  needsLocation: false,
  route: ROUTE,
  routeKm: cumulativeKm(ROUTE).at(-1)!,
  routeProblem: null,
  legMs: LEG,
  ...over,
});

describe('route geometry', () => {
  const cum = cumulativeKm(ROUTE);

  it('measures the route along its segments', () => {
    expect(cum[0]).toBe(0);
    expect(cum[1]!).toBeGreaterThan(1.0);
    expect(cum[2]!).toBeCloseTo(cum[1]! + 1.11, 1);
  });

  it('places a point on the route, never off it, and clamps at both ends', () => {
    const mid = pointAlong(ROUTE, cum, cum[1]! / 2);
    expect(mid.lat).toBeCloseTo(12.97, 6); // still on the first (east-west) segment
    expect(mid.lng).toBeGreaterThan(77.59);
    expect(mid.lng).toBeLessThan(77.6);
    expect(Math.round(mid.bearing)).toBe(90); // heading east
    expect(pointAlong(ROUTE, cum, -5)).toMatchObject({ lat: 12.97, lng: 77.59 });
    expect(pointAlong(ROUTE, cum, 999)).toMatchObject({ lat: 12.98, lng: 77.6 });
    const second = pointAlong(ROUTE, cum, cum[1]! + 0.1);
    expect(Math.round(second.bearing)).toBe(0); // heading north on the second segment
  });

  it('computes progress from dispatch time only', () => {
    expect(legProgress(null, LEG, T0 + 60_000)).toBe(0);
    expect(legProgress(T0, LEG, T0 - 1000)).toBe(0);
    expect(legProgress(T0, LEG, T0 + 90_000)).toBe(0.5);
    expect(legProgress(T0, LEG, T0 + 10 * LEG)).toBe(1);
  });

  it('keeps the first and last points when simplifying', () => {
    const long: LngLat[] = Array.from({ length: 1001 }, (_, i) => [77.5 + i / 10000, 12.9]);
    const s = simplifyRoute(long, 100);
    expect(s).toHaveLength(100);
    expect(s[0]).toEqual(long[0]);
    expect(s.at(-1)).toEqual(long.at(-1));
  });
});

describe('OSRM response validation', () => {
  const ok = { code: 'Ok', routes: [{ distance: 2300, geometry: { coordinates: ROUTE } }] };

  it('accepts a well-formed route', () => {
    const r = parseOsrmRoute(ok, 40);
    expect('error' in r).toBe(false);
    if (!('error' in r)) expect(r.distanceKm).toBeCloseTo(2.3);
  });

  it('rejects errors, bad coordinates and implausible lengths', () => {
    expect(parseOsrmRoute({ code: 'NoRoute', routes: [] }, 40)).toHaveProperty('error');
    expect(parseOsrmRoute({ code: 'Ok', routes: [{ distance: 2300, geometry: { coordinates: [[77.5, 12.9], [500, 12.9]] } }] }, 40)).toHaveProperty('error');
    expect(parseOsrmRoute({ code: 'Ok', routes: [{ distance: 900_000, geometry: { coordinates: ROUTE } }] }, 40)).toHaveProperty('error');
    expect(parseOsrmRoute(null, 40)).toHaveProperty('error');
  });
});

describe('rider simulation', () => {
  it('has no rider before dispatch', () => {
    const v = computeTracking(inputs({ status: 'PREPARING', dispatchedAtMs: null }), T0);
    expect(v.state).toBe('awaiting_dispatch');
    expect(v.rider).toBeNull();
    expect(v.route).not.toBeNull(); // the planned route can still be previewed
  });

  it('is deterministic and moves along the route with distance and ETA falling', () => {
    const a = computeTracking(inputs(), T0 + 30_000);
    const again = computeTracking(inputs(), T0 + 30_000);
    const b = computeTracking(inputs(), T0 + 120_000);
    expect(again).toEqual(a);
    expect(a.state).toBe('in_transit');
    expect(b.rider!.progress).toBeGreaterThan(a.rider!.progress);
    expect(b.remaining_distance_km!).toBeLessThan(a.remaining_distance_km!);
    expect(b.eta_minutes!).toBeLessThan(a.eta_minutes!);
    expect(a.mode).toBe('simulated');
  });

  it('stops at the destination when the leg is over, even before the status flips', () => {
    const v = computeTracking(inputs(), T0 + LEG + 60_000);
    expect(v.state).toBe('at_door');
    expect(v.rider).toMatchObject({ lat: 12.98, lng: 77.6, progress: 1 });
    expect(v.remaining_distance_km).toBe(0);
    expect(v.eta_minutes).toBe(0);
  });

  it('walks through the doorstep hand-over on the server clock after arrival', () => {
    const H = 36_000;
    const at = (ms: number) => computeTracking(inputs({ handoverMs: H }), T0 + LEG + ms);
    expect(at(1_000).handover).toMatchObject({ arrived_at: new Date(T0 + LEG).toISOString(), ends_at: new Date(T0 + LEG + H).toISOString(), seconds: 36, phase: 'parking' });
    expect(at(5_000).handover!.phase).toBe('walking_to_door');
    expect(at(11_000).handover!.phase).toBe('door_opening');
    expect(at(14_000).handover!.phase).toBe('customer_coming_out');
    expect(at(20_000).handover!.phase).toBe('handing_over');
    expect(at(24_000).handover!.phase).toBe('customer_going_in');
    expect(at(28_000).handover!.phase).toBe('door_closing');
    expect(at(30_000).handover!.phase).toBe('rider_leaving');
    // Still OUT_FOR_DELIVERY past the end: complete, waiting for the simulator to mark it delivered.
    expect(at(40_000)).toMatchObject({ state: 'at_door', handover: { phase: 'complete' } });
    // The same moment always gives the same phase (refresh / reconnect safe).
    expect(at(20_000)).toEqual(at(20_000));
    // Before arrival there is no hand-over; the last 150 m is "arriving".
    expect(computeTracking(inputs({ handoverMs: H }), T0 + 30_000).handover).toBeNull();
  });

  it('emits RIDER_AT_DOOR once and HANDOVER_UPDATED on each phase change', () => {
    const H = 36_000;
    const at = (ms: number) => computeTracking(inputs({ handoverMs: H }), T0 + LEG + ms);
    const ride = computeTracking(inputs({ handoverMs: H }), T0 + LEG - 5_000);
    const first = trackingEvents(ride, at(1_000)).map((e) => e.type);
    expect(first).toEqual(['RIDER_AT_DOOR', 'HANDOVER_UPDATED']);
    expect(trackingEvents(at(1_000), at(2_000))).toEqual([]);
    expect(trackingEvents(at(2_000), at(5_000)).map((e) => e.type)).toEqual(['HANDOVER_UPDATED']);
  });

  it('reports the hand-over window on a delivered order', () => {
    const d = computeTracking(inputs({ status: 'DELIVERED', deliveredAtMs: T0 + LEG + 36_000, handoverMs: 36_000 }), T0 + 10 * LEG);
    expect(d.handover).toMatchObject({ arrived_at: new Date(T0 + LEG).toISOString(), ends_at: new Date(T0 + LEG + 36_000).toISOString(), phase: 'complete' });
  });

  it('does not move after delivery or cancellation', () => {
    const delivered = computeTracking(inputs({ status: 'DELIVERED', deliveredAtMs: T0 + LEG }), T0 + 10 * LEG);
    expect(delivered.state).toBe('delivered');
    expect(delivered.rider).toMatchObject({ lat: 12.98, lng: 77.6, progress: 1 });
    const cancelled = computeTracking(inputs({ status: 'CANCELLED', dispatchedAtMs: null }), T0 + 60_000);
    expect(cancelled.state).toBe('cancelled');
    expect(cancelled.rider).toBeNull();
  });

  it('shows no route or rider without validated coordinates', () => {
    const v = computeTracking(inputs({ destination: null, destProblem: 'Save your location', needsLocation: true }), T0 + 30_000);
    expect(v.state).toBe('unavailable');
    expect(v.rider).toBeNull();
    expect(v.route).toBeNull();
    expect(v.needs_location).toBe(true);
  });

  it('keeps ETA but draws no rider when routing failed', () => {
    const v = computeTracking(inputs({ route: null, routeKm: null, routeProblem: 'route unavailable' }), T0 + 30_000);
    expect(v.state).toBe('in_transit');
    expect(v.rider).toBeNull();
    expect(v.eta_minutes).toBe(3);
  });

  it('tracks two orders independently', () => {
    const one = computeTracking(inputs({ orderId: 'ord_aaaa0001', dispatchedAtMs: T0 }), T0 + 90_000);
    const two = computeTracking(inputs({ orderId: 'ord_bbbb0002', dispatchedAtMs: T0 + 60_000 }), T0 + 90_000);
    expect(one.rider!.progress).toBe(0.5);
    expect(two.rider!.progress).toBeCloseTo(1 / 6, 4);
  });
});

describe('tracking events', () => {
  it('emits DELIVERY_STARTED once, then location and ETA updates only when they change', () => {
    const before = computeTracking(inputs({ status: 'PREPARING', dispatchedAtMs: null }), T0);
    const t1 = computeTracking(inputs(), T0 + 1000);
    const first = trackingEvents(before, t1).map((e) => e.type);
    expect(first).toEqual(['DELIVERY_STARTED', 'RIDER_LOCATION_UPDATED', 'ETA_UPDATED']);
    expect(trackingEvents(t1, t1)).toEqual([]); // same moment again: no duplicates
    const t2 = computeTracking(inputs(), T0 + 5000);
    expect(trackingEvents(t1, t2).map((e) => e.type)).toEqual(['RIDER_LOCATION_UPDATED']);
  });

  it('emits DELIVERY_COMPLETED and DELIVERY_CANCELLED once', () => {
    const moving = computeTracking(inputs(), T0 + 1000);
    const done = computeTracking(inputs({ status: 'DELIVERED', deliveredAtMs: T0 + LEG }), T0 + LEG);
    expect(trackingEvents(moving, done).map((e) => e.type)).toEqual(['DELIVERY_COMPLETED']);
    expect(trackingEvents(done, done)).toEqual([]);
    const cancelled = computeTracking(inputs({ status: 'CANCELLED', dispatchedAtMs: null }), T0);
    expect(trackingEvents(null, cancelled).map((e) => e.type)).toEqual(['DELIVERY_CANCELLED']);
  });
});

describe('realistic ride timing', () => {
  // Straight 1 km east, then a sharp 90° turn north, then 1 km north (points every ~100 m).
  const leg: LngLat[] = [];
  for (let i = 0; i <= 10; i++) leg.push([77.59 + i * 0.00092, 12.97]);
  for (let i = 1; i <= 10; i++) leg.push([77.59 + 10 * 0.00092, 12.97 + i * 0.0009]);
  const cumKm = cumulativeKm(leg);
  const profile = timeProfile(leg, cumKm);

  it('profile starts at 0, ends at 1 and never goes backwards', () => {
    expect(profile[0]).toBe(0);
    expect(profile.at(-1)).toBeCloseTo(1, 10);
    for (let i = 1; i < profile.length; i++) expect(profile[i]!).toBeGreaterThanOrEqual(profile[i - 1]!);
  });

  it('spends longer per km around the bend than on the straight', () => {
    const per = (i: number) => (profile[i]! - profile[i - 1]!) / (cumKm[i]! - cumKm[i - 1]!);
    expect(per(10)).toBeGreaterThan(per(3) * 1.3); // segment ending at the corner vs mid-straight
  });

  it('distance is monotonic in progress, with a gentle start and a full stop at the door', () => {
    let last = -1;
    for (let p = 0; p <= 1.0001; p += 0.01) {
      const d = distanceAtProgress(cumKm, profile, p);
      expect(d).toBeGreaterThanOrEqual(last);
      last = d;
    }
    expect(distanceAtProgress(cumKm, profile, 0)).toBe(0);
    expect(distanceAtProgress(cumKm, profile, 1)).toBeCloseTo(cumKm.at(-1)!, 9);
    // Pulling away: the first 3% of the time covers far less than 3% of the road.
    expect(distanceAtProgress(cumKm, profile, 0.03)).toBeLessThan(0.03 * cumKm.at(-1)! * 0.6);
  });
});

describe('restaurant pickup', () => {
  const PICK = 30_000;

  it('keeps the rider at the restaurant through the pickup, in schedule order', () => {
    const at = (ms: number) => computeTracking(inputs({ pickupMs: PICK }), T0 + ms);
    expect(at(1_000).state).toBe('at_restaurant');
    expect(at(1_000).pickup?.phase).toBe('parking');
    expect(at(12_000).pickup?.phase).toBe('collecting');
    expect(at(25_000).pickup?.phase).toBe('loading_box');
    expect(at(29_000).rider).toMatchObject({ lng: ROUTE[0]![0], lat: ROUTE[0]![1], progress: 0 });
  });

  it('starts the ride clock when the pickup ends, and moves arrival back by it', () => {
    const v = computeTracking(inputs({ pickupMs: PICK }), T0 + PICK + LEG / 2);
    expect(v.state).toBe('in_transit');
    expect(v.pickup?.phase).toBe('complete');
    expect(v.ride_starts_at).toBe(new Date(T0 + PICK).toISOString());
    expect(v.rider?.progress).toBeCloseTo(0.5, 2);
    expect(v.estimated_arrival_at).toBe(new Date(T0 + PICK + LEG).toISOString());
    expect(computeTracking(inputs({ pickupMs: PICK }), T0 + PICK + LEG + 1).state).toBe('at_door');
  });

  it('never shows more distance left once the ride starts than during the pickup', () => {
    // OSRM's reported distance can differ from the drawn geometry (seen live: 9.09 km at the
    // restaurant, then 9.11 km a moment into the ride). Both phases must measure the same way.
    const geomKm = cumulativeKm(ROUTE).at(-1)!;
    for (const routeKm of [geomKm * 0.98, geomKm * 1.03]) {
      const pickup = computeTracking(inputs({ pickupMs: PICK, routeKm }), T0 + 29_000);
      const ride = computeTracking(inputs({ pickupMs: PICK, routeKm }), T0 + PICK + 1_000);
      expect(pickup.state).toBe('at_restaurant');
      expect(ride.state).toBe('in_transit');
      expect(ride.remaining_distance_km!).toBeLessThanOrEqual(pickup.remaining_distance_km!);
      expect(pickup.remaining_distance_km!).toBeCloseTo(geomKm, 1);
    }
  });

  it('emits one PICKUP_UPDATED per phase change, then DELIVERY_STARTED when the ride begins', () => {
    const a = computeTracking(inputs({ pickupMs: PICK }), T0 + 1_000);
    const b = computeTracking(inputs({ pickupMs: PICK }), T0 + 2_000);
    const c = computeTracking(inputs({ pickupMs: PICK }), T0 + 5_000);
    const d = computeTracking(inputs({ pickupMs: PICK }), T0 + PICK + 1_000);
    expect(trackingEvents(null, a).map((e) => e.type)).toEqual(['PICKUP_UPDATED']);
    expect(trackingEvents(a, b)).toEqual([]);
    expect(trackingEvents(b, c).map((e) => e.type)).toEqual(['PICKUP_UPDATED']);
    expect(trackingEvents(c, d).map((e) => e.type)).toContain('DELIVERY_STARTED');
  });
});
