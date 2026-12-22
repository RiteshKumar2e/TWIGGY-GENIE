import { db, schema } from '../db/client.js';
import { newId } from '../lib/ids.js';
import { logger } from '../lib/logger.js';

/** Refusal codes that count as a guardrail doing its job (not validation noise or auth). */
export const GUARDRAIL_CODES = new Set([
  'PRICE_MISMATCH',
  'ALLERGEN_VIOLATION',
  'ALLERGEN_INFO_MISSING',
  'DIET_VIOLATION',
  'DIET_RELAXATION_REJECTED',
  'BUDGET_EXCEEDED',
  'HIGH_VALUE_CONFIRMATION_REQUIRED',
  'CONFIRMATION_REQUIRED',
  'CONFIRMATION_INVALID',
  'CONFIRMATION_EXPIRED',
  'CONFIRMATION_USED',
  'CART_CHANGED',
  'RESTAURANT_CLOSED',
  'NOT_CANCELLABLE',
]);

export type GuardrailChannel = 'genie' | 'mcp' | 'web';

let tableMissingLogged = false;

/**
 * Records one refusal. Never throws and never blocks the refusal itself: if the table is missing
 * (migration 0006 not applied) it logs once and carries on.
 */
export async function recordGuardrail(e: { userId: string | null; code: string; channel: GuardrailChannel; tool?: string | null; message: string; details?: unknown }): Promise<void> {
  if (!GUARDRAIL_CODES.has(e.code)) return;
  try {
    let details: string | null = null;
    if (e.details !== undefined) {
      const s = JSON.stringify(e.details);
      details = s.length > 2000 ? `${s.slice(0, 2000)}…` : s;
    }
    await db.insert(schema.guardrailEvents).values({
      id: newId('grd'),
      userId: e.userId,
      code: e.code,
      channel: e.channel,
      tool: e.tool ?? null,
      message: e.message.slice(0, 500),
      detailsJson: details,
      createdAt: Date.now(),
    });
  } catch (err) {
    if (!tableMissingLogged) {
      tableMissingLogged = true;
      logger.warn('guardrail.log_unavailable', { error: String(err).slice(0, 200), hint: 'run npm run db:migrate (0006_guardrail_events)' });
    }
  }
}
