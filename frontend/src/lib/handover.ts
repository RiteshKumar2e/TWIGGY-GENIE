import type { HandoverPhase, Tracking } from './types';

/**
 * The doorstep hand-over schedule, in seconds after the rider arrives. Mirrors
 * backend/src/domain/handover.ts: keep the two in step. The 3D scene (homeModel.ts) times every
 * move to these boundaries, so what you see matches the phase the server reports.
 */
export const HANDOVER_PHASES: ReadonlyArray<{ phase: Exclude<HandoverPhase, 'complete'>; until: number }> = [
  { phase: 'parking', until: 3 },
  { phase: 'walking_to_door', until: 10 },
  { phase: 'door_opening', until: 12 },
  { phase: 'customer_coming_out', until: 17 },
  { phase: 'handing_over', until: 22 },
  { phase: 'customer_going_in', until: 27 },
  { phase: 'door_closing', until: 29 },
  { phase: 'rider_leaving', until: 36 },
];
export const HANDOVER_SECONDS = 36;

export const HANDOVER_LABEL: Record<HandoverPhase, string> = {
  parking: 'Rider parking at your gate',
  walking_to_door: 'Rider walking to your door',
  door_opening: 'Rider at your door',
  customer_coming_out: 'Coming out to collect the order',
  handing_over: 'Handing over your order',
  customer_going_in: 'Order received',
  door_closing: 'Order received',
  rider_leaving: 'Rider heading back',
  complete: 'Completing delivery',
};

/** Start (in schedule seconds) of a phase. */
export const phaseStart = (p: HandoverPhase) => {
  const i = HANDOVER_PHASES.findIndex((x) => x.phase === p);
  return i <= 0 ? 0 : HANDOVER_PHASES[i - 1]!.until;
};

/**
 * Seconds into the hand-over schedule at this moment, on the server clock (`offsetMs` = server −
 * device), scaled to the schedule when the server runs a different HANDOVER_SECONDS. Null before
 * the rider arrives. Large once the hand-over is long over (the settled scene).
 */
export function handoverClock(t: Pick<Tracking, 'handover'>, offsetMs: number, now = Date.now()): number | null {
  const h = t.handover;
  if (!h) return null;
  const start = Date.parse(h.arrived_at);
  const end = Date.parse(h.ends_at);
  if (!Number.isFinite(start)) return null;
  const span = Number.isFinite(end) && end > start ? end - start : HANDOVER_SECONDS * 1000;
  return ((now + offsetMs - start) / span) * HANDOVER_SECONDS;
}
