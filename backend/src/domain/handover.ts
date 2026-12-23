/**
 * The doorstep hand-over that follows a simulated ride: the rider parks, walks to the door, the
 * customer comes out, takes the order and goes back in, and the rider returns to the scooter.
 *
 * Pure and time-based, like the ride itself: the phase is derived from the persisted dispatch time,
 * so every client (and a page refresh) sees the same moment. The order becomes DELIVERED only when
 * the hand-over is complete (order.service advances OUT_FOR_DELIVERY after leg + hand-over time).
 *
 * The frontend animation (frontend/src/lib/handover.ts) uses the same schedule: keep them in step.
 */
export const HANDOVER_PHASES = [
  { phase: 'parking', until: 3 }, // scooter pulls up at the kerb, rider gets off
  { phase: 'walking_to_door', until: 10 }, // rider walks through the gate to the front steps
  { phase: 'door_opening', until: 12 },
  { phase: 'customer_coming_out', until: 17 }, // customer walks out of the house to the rider
  { phase: 'handing_over', until: 22 }, // food bag passes from rider to customer
  { phase: 'customer_going_in', until: 27 },
  { phase: 'door_closing', until: 29 },
  { phase: 'rider_leaving', until: 36 }, // rider walks back to the scooter and rides off
] as const;

export type HandoverPhase = (typeof HANDOVER_PHASES)[number]['phase'] | 'complete';

/** Length of the full schedule in seconds; the default for HANDOVER_SECONDS. */
export const HANDOVER_SECONDS = HANDOVER_PHASES.at(-1)!.until;

/** Phase at `elapsedMs` after the rider arrived, for a hand-over lasting `handoverMs` (schedule scaled to fit). */
export function handoverPhase(elapsedMs: number, handoverMs: number): HandoverPhase {
  if (handoverMs <= 0 || elapsedMs >= handoverMs) return 'complete';
  const t = (Math.max(0, elapsedMs) / handoverMs) * HANDOVER_SECONDS;
  return HANDOVER_PHASES.find((p) => t < p.until)?.phase ?? 'complete';
}
