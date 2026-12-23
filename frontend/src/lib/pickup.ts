import type { PickupPhase, Tracking } from './types';

/**
 * The restaurant pickup schedule, in seconds after dispatch. Mirrors backend/src/domain/pickup.ts:
 * keep the two in step. The street scene times every move to these boundaries.
 */
export const PICKUP_PHASES: ReadonlyArray<{ phase: Exclude<PickupPhase, 'complete'>; until: number }> = [
  { phase: 'parking', until: 3 },
  { phase: 'walking_in', until: 9 },
  { phase: 'collecting', until: 17 },
  { phase: 'walking_out', until: 23 },
  { phase: 'loading_box', until: 27 },
  { phase: 'mounting', until: 30 },
];
export const PICKUP_SECONDS = 30;

export const PICKUP_LABEL: Record<PickupPhase, string> = {
  parking: 'Rider arriving at the restaurant',
  walking_in: 'Rider walking in to collect your order',
  collecting: 'Restaurant handing over your order',
  walking_out: 'Rider coming out with your order',
  loading_box: 'Packing your order into the delivery box',
  mounting: 'Rider setting off',
  complete: 'Rider setting off',
};

/**
 * Seconds into the pickup schedule at this moment, on the server clock (`offsetMs` = server −
 * device), scaled to the schedule when the server runs a different PICKUP_SECONDS. Null before
 * dispatch; large once the ride has started.
 */
export function pickupClock(t: Pick<Tracking, 'pickup'>, offsetMs: number, now = Date.now()): number | null {
  const p = t.pickup;
  if (!p) return null;
  const start = Date.parse(p.started_at);
  const end = Date.parse(p.ends_at);
  if (!Number.isFinite(start)) return null;
  if (!(Number.isFinite(end) && end > start)) return Infinity; // no pickup on this server
  return ((now + offsetMs - start) / (end - start)) * PICKUP_SECONDS;
}
