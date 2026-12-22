/**
 * Deterministic human-confirmation gate for Genie.
 *
 * The LLM never decides that the user approved an order. Genie places an order only when
 * server code sees, in the user's own latest message, an explicit and unconditional approval
 * of a preview that was displayed in an earlier turn. Orders above the high-value threshold
 * need a second, separate approval after a warning.
 */

export interface PendingPreview {
  confirmationId: string;
  total: number;
  highValue: boolean;
  restaurantName: string | null;
  /** Turn number (count of user messages) in which the preview was shown. */
  shownInTurn: number;
  expiresAt: string;
}

export interface GenieState {
  pending?: PendingPreview | null;
  /** Turn in which the user gave the first of two high-value approvals. */
  highValueFirstAckTurn?: number | null;
  lastOrderId?: string | null;
}

const AFFIRM = [
  /\b(yes|yeah|yep|yup|ya|yess+|sure|ok(ay)?|okk+|confirm(ed)?|proceed|go ahead|go for it|do it|place (it|the order|my order|order)|order it|sounds good|perfect|done|correct|approved?)\b/i,
  /\b(haan|haa|ha+n?ji|ji haan|theek hai|thik hai|chalega|kar do|kardo|order kar do|order karo|bilkul|pakka)\b/i,
];

/** Words that make an approval conditional or turn it into a modification request. */
const NOT_PURE = /\b(no|not|don'?t|dont|wait|hold|stop|cancel|change|instead|but|remove|add|swap|replace|make it|cheaper|less|more|another|other|different|only|without|nahi|nahin|mat|ruko|ruk|badal|aur)\b|\?/i;

/** True only for short, unconditional approvals such as "yes", "confirm", "haan, order kar do". */
export function isExplicitApproval(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 80 || t.split(/\s+/).length > 10) return false;
  if (NOT_PURE.test(t)) return false;
  return AFFIRM.some((r) => r.test(t));
}

export type GateDecision =
  | { action: 'none' }
  | { action: 'place'; confirmationId: string }
  | { action: 'need_second_ack'; confirmationId: string; total: number }
  | { action: 'expired' };

/** Decide, before the LLM runs, whether this user turn authorises the pending preview. */
export function decide(state: GenieState, userText: string, turn: number, now = Date.now()): GateDecision {
  const p = state.pending;
  if (!p || p.shownInTurn >= turn || !isExplicitApproval(userText)) return { action: 'none' };
  // "Yes" answers only the message right before it: the preview itself, or the high-value
  // double-check. A yes to anything later (e.g. "raise the budget?") never approves an older preview.
  const firstAck = state.highValueFirstAckTurn ?? null;
  const answersSecondAck = p.highValue && firstAck !== null && firstAck > p.shownInTurn && firstAck === turn - 1;
  if (p.shownInTurn !== turn - 1 && !answersSecondAck) return { action: 'none' };
  if (Date.parse(p.expiresAt) <= now) return { action: 'expired' };
  if (!p.highValue) return { action: 'place', confirmationId: p.confirmationId };
  if (answersSecondAck) return { action: 'place', confirmationId: p.confirmationId };
  return { action: 'need_second_ack', confirmationId: p.confirmationId, total: p.total };
}
