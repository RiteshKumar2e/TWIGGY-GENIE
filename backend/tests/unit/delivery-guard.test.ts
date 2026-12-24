import { describe, expect, it } from 'vitest';
import { ARRIVAL_TOLERANCE_M, checkDelivery, type DeliveryFacts } from '../../src/domain/deliveryGuard.js';
import { rideLeg, type LegPolicy, type LegRow } from '../../src/domain/rideTiming.js';

// A deterministic clock: every check passes an explicit `now`.
const T0 = Date.parse('2026-12-24T10:00:00Z');
const PICKUP = 30_000;
const HANDOVER = 36_000;
const ROUTE_KM = 7;
const LEG = 840_000; // 7 km at 30 km/h (any physical leg works here)
const facts = (over: Partial<DeliveryFacts> = {}): DeliveryFacts => ({
  orderId: 'ord_a', status: 'OUT_FOR_DELIVERY', dispatchedAtMs: T0, pickupMs: PICKUP, legMs: LEG, handoverMs: HANDOVER, routeKm: ROUTE_KM, ...over,
});
const rideStart = T0 + PICKUP;
const arrival = rideStart + LEG;
const deliverable = arrival + HANDOVER;
/** The instant the rider has `m` metres of route left. */
const atRemaining = (m: number) => rideStart + LEG * (1 - m / (ROUTE_KM * 1000));

describe('delivery guard: DELIVERED only after arrival and hand-over', () => {
  it('rejects completion with 6.3 km remaining', () => {
    const c = checkDelivery(facts(), atRemaining(6300));
    expect(c.ok).toBe(false);
    if (!c.ok) {
      expect(c.reason).toBe('riding');
      expect(c.remainingM).toBeCloseTo(6300, 0);
      expect(c.message).toContain('6.3 km left');
    }
  });

  it('rejects at every moment of the ride (moving, waiting at a light, in traffic: progress < 1)', () => {
    for (let t = rideStart; t < arrival - 1000; t += 7_000) expect(checkDelivery(facts(), t).ok).toBe(false);
  });

  it('rejects while the rider is still at the restaurant', () => {
    const c = checkDelivery(facts(), T0 + 10_000);
    expect(c.ok || c.reason).toBe('at_restaurant');
  });

  it('rejects on arrival until the hand-over has run its full length', () => {
    const c = checkDelivery(facts(), arrival + 1);
    expect(c.ok || c.reason).toBe('handing_over');
    expect(checkDelivery(facts(), deliverable - 1).ok).toBe(false);
    const ok = checkDelivery(facts(), deliverable);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.arrivedAtMs).toBe(arrival);
      expect(ok.remainingM).toBe(0);
    }
  });

  it('an expired ETA does not complete: completion needs the leg, not a timer', () => {
    // An hour after dispatch but no leg (no route, no estimate): never deliverable.
    expect(checkDelivery(facts({ legMs: null }), T0 + 3_600_000).ok).toBe(false);
    expect(checkDelivery(facts({ legMs: Number.NaN }), T0 + 3_600_000).ok).toBe(false);
    expect(checkDelivery(facts({ legMs: 0 }), T0 + 3_600_000).ok).toBe(false);
  });

  it('rejects an order that was never dispatched, or is not out for delivery', () => {
    expect(checkDelivery(facts({ dispatchedAtMs: null }), deliverable + 1).ok).toBe(false);
    for (const status of ['PLACED', 'ACCEPTED', 'PREPARING', 'DELIVERED', 'CANCELLED']) {
      const c = checkDelivery(facts({ status }), deliverable + 1);
      expect(c.ok || c.reason).toBe('not_out_for_delivery');
    }
  });

  it('an unrelated order cannot be completed through another order\'s check', () => {
    const c = checkDelivery(facts({ orderId: 'ord_b' }), deliverable + 1, 'ord_a');
    expect(c.ok || c.reason).toBe('wrong_order');
  });

  it('arrival tolerance is small: 6 m left is still riding', () => {
    expect(checkDelivery(facts(), atRemaining(ARRIVAL_TOLERANCE_M + 1)).ok).toBe(false);
  });

  it('a 150 s demo leg cannot complete a 5.5 km ride in 150 s (physically bounded leg)', () => {
    const policy: LegPolicy = { fixedSeconds: 150, speedKmph: 24, minSeconds: 120, maxSeconds: 2700, roadFactor: 1.3 };
    const row: LegRow = { routeSource: 'osrm', routeDistanceM: 5500, routeAttemptedAt: T0, destSource: 'saved_coordinates', destLat: 12.98, destLng: 77.6, createdAt: T0 };
    const leg = rideLeg({ dispatchedAtMs: T0, pickupMs: PICKUP, restaurant: { lat: 12.97, lng: 77.59 }, row }, policy);
    const f = facts({ legMs: leg.ms, routeKm: leg.km });
    // Where the old 150 s timing had already delivered, the guard sees the rider mid-route.
    const c = checkDelivery(f, T0 + PICKUP + 150_000 + HANDOVER);
    expect(c.ok).toBe(false);
    if (!c.ok) expect(c.remainingM!).toBeGreaterThan(3000); // 3.23 km of 5.5 km still to ride (leg ≥ 495 s at 40 km/h)
  });

  it('is deterministic and idempotent: the same facts and time give the same answer', () => {
    const a = checkDelivery(facts(), deliverable + 5);
    const b = checkDelivery(facts(), deliverable + 5);
    expect(a).toEqual(b);
  });
});
