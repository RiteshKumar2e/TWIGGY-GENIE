/**
 * The restaurant pickup that opens a simulated delivery: the rider parks outside the restaurant,
 * walks in, collects the order at the counter, walks out with the bag, loads it into the delivery box
 * and gets on the scooter. Only then does the ride start.
 *
 * Pure and time-based like the ride and the doorstep hand-over (domain/handover.ts): the phase is
 * derived from the persisted OUT_FOR_DELIVERY time, so every client and a page refresh see the same
 * moment. The ride's clock starts when the pickup ends (tracking.service), and the simulator waits
 * pickup + ride + hand-over before DELIVERED (order.service).
 *
 * The frontend animation (frontend/src/lib/pickup.ts) uses the same schedule: keep them in step.
 */
export const PICKUP_PHASES = [
  { phase: 'parking', until: 3 }, // scooter pulls up at the kerb outside the restaurant
  { phase: 'walking_in', until: 9 }, // rider walks to the restaurant entrance
  { phase: 'collecting', until: 17 }, // staff hand the sealed bag over at the entrance counter
  { phase: 'walking_out', until: 23 }, // rider walks back to the scooter carrying the bag
  { phase: 'loading_box', until: 27 }, // bag goes into the delivery box
  { phase: 'mounting', until: 30 }, // rider gets on and pulls away
] as const;

export type PickupPhase = (typeof PICKUP_PHASES)[number]['phase'] | 'complete';

/** Length of the full schedule in seconds; the default for PICKUP_SECONDS. */
export const PICKUP_SECONDS = PICKUP_PHASES.at(-1)!.until;

/** Phase at `elapsedMs` after dispatch, for a pickup lasting `pickupMs` (schedule scaled to fit). */
export function pickupPhase(elapsedMs: number, pickupMs: number): PickupPhase {
  if (pickupMs <= 0 || elapsedMs >= pickupMs) return 'complete';
  const t = (Math.max(0, elapsedMs) / pickupMs) * PICKUP_SECONDS;
  return PICKUP_PHASES.find((p) => t < p.until)?.phase ?? 'complete';
}
