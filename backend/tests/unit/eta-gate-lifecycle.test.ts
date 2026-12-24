import { describe, expect, it } from 'vitest';
import { estimateEta, haversineKm, isWithinOpenHours, normalizeCity, resolveDeliveryPoint } from '../../src/domain/eta.js';
import { decide, isExplicitApproval, type GenieState } from '../../src/agent/confirmGate.js';
import { placeOrderInput } from '../../src/mcp/tools.js';
import { canTransition } from '../../src/services/order.service.js';
import { env } from '../../src/config/env.js';

describe('ETA engine', () => {
  it('haversine matches a known distance (Bengaluru centre → R001 ≈ 8 km)', () => {
    const d = haversineKm({ lat: 12.9716, lng: 77.5946 }, { lat: 13.04221, lng: 77.61355 });
    expect(d).toBeGreaterThan(7.8);
    expect(d).toBeLessThan(8.6);
  });
  it('ETA = prep + travel, travel from distance × road factor ÷ speed', () => {
    const to = resolveDeliveryPoint({ city: 'Bengaluru', deliveryLat: null, deliveryLng: null })!;
    const e = estimateEta({ lat: 13.04221, lng: 77.61355 }, 10, to);
    const km = haversineKm({ lat: 12.9716, lng: 77.5946 }, { lat: 13.04221, lng: 77.61355 });
    const travel = Math.ceil(((km * env.ROAD_DISTANCE_FACTOR) / env.DELIVERY_SPEED_KMPH) * 60); // defaults 1.3 and 40 km/h
    expect(e.travelMinutes).toBe(travel);
    expect(e.etaMinutes).toBe(10 + travel);
    expect(e.distanceKm).toBeCloseTo(km, 1);
    expect(e.basis).toBe('haversine');
    expect(to.source).toBe('city_centre');
  });
  it('prefers saved coordinates over the city reference point', () => {
    expect(resolveDeliveryPoint({ city: 'Bengaluru', deliveryLat: 13.04, deliveryLng: 77.61 })?.source).toBe('saved_coordinates');
  });
  it('never fabricates an ETA when location data is missing', () => {
    expect(estimateEta({ lat: null, lng: null }, 10, { lat: 1, lng: 1, source: 'city_centre' }).etaMinutes).toBeNull();
    expect(estimateEta({ lat: 13, lng: 77 }, 10, null).etaMinutes).toBeNull();
  });
  it('normalises city aliases', () => {
    expect(normalizeCity('bangalore')).toBe('Bengaluru');
    expect(normalizeCity('Bombay')).toBe('Mumbai');
  });
  it('evaluates opening hours in IST, including overnight windows', () => {
    // 05:30 UTC = 11:00 IST
    expect(isWithinOpenHours('10:00-23:00', new Date('2026-01-01T05:30:00Z'))).toBe(true);
    // 20:00 UTC = 01:30 IST
    expect(isWithinOpenHours('10:00-23:00', new Date('2026-01-01T20:00:00Z'))).toBe(false);
    expect(isWithinOpenHours('18:00-02:00', new Date('2026-01-01T20:00:00Z'))).toBe(true);
  });
});

describe('Genie confirmation gate', () => {
  it('does not accept client-supplied high-value acknowledgement flags', () => {
    expect(placeOrderInput.safeParse({ confirmation_id: 'cnf_1234567890' }).success).toBe(true);
    expect(placeOrderInput.safeParse({ confirmation_id: 'cnf_1234567890', high_value_acknowledged: true }).success).toBe(false);
  });

  it.each(['yes', 'Yes, place my order.', 'confirm', 'ok', 'haan order kar do', 'go ahead'])('accepts "%s"', (t) => {
    expect(isExplicitApproval(t)).toBe(true);
  });
  it.each(['yes but make it two', 'no', 'wait', 'yes?', 'can you add a coke', 'yes, swap the paneer', 'nahi', 'what is the total'])('rejects "%s"', (t) => {
    expect(isExplicitApproval(t)).toBe(false);
  });

  const pending = (over = {}) => ({
    confirmationId: 'cnf_x', total: 500, highValue: false, restaurantName: 'R', shownInTurn: 2,
    expiresAt: new Date(Date.now() + 60_000).toISOString(), ...over,
  });

  it('never places without a displayed preview', () => {
    expect(decide({}, 'yes', 3).action).toBe('none');
  });
  it('a "yes" in the same turn as the preview does not count', () => {
    expect(decide({ pending: pending() }, 'yes', 2).action).toBe('none');
  });
  it('places after an explicit approval in a later turn', () => {
    expect(decide({ pending: pending() }, 'yes', 3)).toEqual({ action: 'place', confirmationId: 'cnf_x' });
  });
  it('expired previews are not placed', () => {
    expect(decide({ pending: pending({ expiresAt: new Date(Date.now() - 1000).toISOString() }) }, 'yes', 3).action).toBe('expired');
  });
  it('high-value orders need two separate approvals', () => {
    const s: GenieState = { pending: pending({ highValue: true, total: 2500 }) };
    expect(decide(s, 'yes', 3)).toEqual({ action: 'need_second_ack', confirmationId: 'cnf_x', total: 2500 });
    s.highValueFirstAckTurn = 3;
    expect(decide(s, 'yes', 3).action).toBe('need_second_ack');
    expect(decide(s, 'yes', 4)).toEqual({ action: 'place', confirmationId: 'cnf_x' });
  });
  it('a "yes" to a later question never places an older preview', () => {
    // Turn 2: preview shown. Turn 3: "make it ten" (Genie asks to raise the budget). Turn 4: "yes".
    expect(decide({ pending: pending() }, 'yes', 4).action).toBe('none');
    // The high-value second "yes" must also answer the double-check message directly.
    const s: GenieState = { pending: pending({ highValue: true, total: 2500 }), highValueFirstAckTurn: 3 };
    expect(decide(s, 'yes', 5).action).toBe('none');
  });
});

describe('order lifecycle', () => {
  it('allows only the forward chain', () => {
    expect(canTransition('PLACED', 'ACCEPTED')).toBe(true);
    expect(canTransition('ACCEPTED', 'PREPARING')).toBe(true);
    expect(canTransition('PREPARING', 'OUT_FOR_DELIVERY')).toBe(true);
    expect(canTransition('OUT_FOR_DELIVERY', 'DELIVERED')).toBe(true);
    expect(canTransition('PLACED', 'PREPARING')).toBe(false);
    expect(canTransition('DELIVERED', 'PLACED')).toBe(false);
    expect(canTransition('PREPARING', 'ACCEPTED')).toBe(false);
  });
  it('allows cancellation only before preparation', () => {
    expect(canTransition('PLACED', 'CANCELLED')).toBe(true);
    expect(canTransition('ACCEPTED', 'CANCELLED')).toBe(true);
    expect(canTransition('PREPARING', 'CANCELLED')).toBe(false);
    expect(canTransition('DELIVERED', 'CANCELLED')).toBe(false);
  });
});
