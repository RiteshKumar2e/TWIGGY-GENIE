/**
 * The one rule for OUT_FOR_DELIVERY → DELIVERED. Pure: no I/O, no env, no clock (the caller passes
 * `nowMs`), so the simulator, the admin endpoint and the tests all apply exactly the same check.
 *
 * The server's simulated rider is the authority every client renders (tracking.service computeTracking):
 * it leaves the restaurant at dispatch + pickup, rides the order's leg along the locked route
 * (rideTiming.ts, physically bounded), parks at the end of the route (the roadside drop-off: the route
 * ends on the road, never inside a building), and hands the order over for `handoverMs`. An order may
 * become DELIVERED only when all of that has happened:
 *  - it is this order and it is OUT_FOR_DELIVERY (nothing else can complete);
 *  - it was dispatched and its ride leg is known and positive (no leg: no ride, no arrival);
 *  - the rider has covered the whole route: progress 1, remaining distance within ARRIVAL_TOLERANCE_M
 *    (while riding, at a red light or in traffic, progress is below 1 and this fails);
 *  - the doorstep hand-over that starts on arrival has run its full length.
 * An expired ETA alone never passes: the ETA is not an input.
 */
import { deliveredDueAtMs } from './rideTiming.js';

/** Metres of route that may remain when the rider counts as arrived (route vertex rounding). */
export const ARRIVAL_TOLERANCE_M = 5;

export interface DeliveryFacts {
  orderId: string;
  status: string;
  /** OUT_FOR_DELIVERY event time, or null if the order was never dispatched. */
  dispatchedAtMs: number | null;
  pickupMs: number;
  /** The order's ride leg (rideTiming.rideLeg); null or non-finite when it cannot be derived. */
  legMs: number | null;
  handoverMs: number;
  /** Road distance of the order's route (km), or null when only an estimate exists. */
  routeKm: number | null;
}

export type DeliveryBlock = 'wrong_order' | 'not_out_for_delivery' | 'not_dispatched' | 'no_leg' | 'at_restaurant' | 'riding' | 'handing_over';

export type DeliveryCheck =
  | { ok: true; arrivedAtMs: number; deliverableAtMs: number; remainingM: 0 }
  | { ok: false; reason: DeliveryBlock; message: string; remainingM: number | null; deliverableAtMs: number | null };

/** Can this order be marked DELIVERED at `nowMs`? `expectedOrderId` guards against a mixed-up caller. */
export function checkDelivery(f: DeliveryFacts, nowMs: number, expectedOrderId: string = f.orderId): DeliveryCheck {
  const no = (reason: DeliveryBlock, message: string, remainingM: number | null = null, deliverableAtMs: number | null = null): DeliveryCheck =>
    ({ ok: false, reason, message, remainingM, deliverableAtMs });
  if (f.orderId !== expectedOrderId) return no('wrong_order', 'This check belongs to a different order.');
  if (f.status !== 'OUT_FOR_DELIVERY') return no('not_out_for_delivery', `The order is ${f.status}, not out for delivery.`);
  if (f.dispatchedAtMs === null || !Number.isFinite(f.dispatchedAtMs)) return no('not_dispatched', 'The order has no dispatch time.');
  if (f.legMs === null || !Number.isFinite(f.legMs) || f.legMs <= 0) return no('no_leg', 'The ride cannot be timed (no route or estimate).');
  const routeM = f.routeKm !== null && Number.isFinite(f.routeKm) ? f.routeKm * 1000 : null;
  const rideStart = f.dispatchedAtMs + Math.max(0, f.pickupMs);
  const arrivedAt = rideStart + f.legMs;
  const deliverableAt = deliveredDueAtMs(f.dispatchedAtMs, Math.max(0, f.pickupMs), f.legMs, Math.max(0, f.handoverMs));
  if (nowMs < rideStart) return no('at_restaurant', 'The rider is still collecting the order at the restaurant.', routeM, deliverableAt);
  const progress = Math.min(1, (nowMs - rideStart) / f.legMs);
  const remainingM = routeM !== null ? routeM * (1 - progress) : null;
  if (progress < 1 && (remainingM === null || remainingM > ARRIVAL_TOLERANCE_M)) {
    const left = remainingM === null ? '' : remainingM >= 1000 ? ` (${(remainingM / 1000).toFixed(1)} km left)` : ` (${Math.round(remainingM)} m left)`;
    return no('riding', `The rider has not reached the door yet${left}.`, remainingM, deliverableAt);
  }
  if (nowMs < deliverableAt) return no('handing_over', 'The rider is at the door; the hand-over is not complete yet.', 0, deliverableAt);
  return { ok: true, arrivedAtMs: arrivedAt, deliverableAtMs: deliverableAt, remainingM: 0 };
}
