import type { Diet, VegType } from '../db/schema.js';
import { env } from '../config/env.js';
import { NAME_ALLERGEN_HINTS, isCanonicalAllergen, normalizeAllergens } from './allergens.js';
import { dietCompatible, stricterDiet } from './diet.js';

/**
 * Deterministic, server-side safety policy.
 *
 * Nothing in this module consults an LLM. Every cart mutation, every preview and every
 * order placement runs these checks against data loaded from the database, so neither a
 * prompt, a tool argument nor text inside restaurant data can switch them off.
 */

export interface SafetyPolicy {
  diet: Diet;
  allergens: string[];
  /** Effective per-order ceiling in rupees (lowest of profile budget and request budget). */
  budgetLimit: number | null;
  budgetSource: 'profile' | 'request' | null;
}

export interface DishSafetyFacts {
  id: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  /** null = the dataset gave no allergen information for this dish. */
  allergens: string[] | null;
}

export type ViolationCode = 'ALLERGEN_VIOLATION' | 'ALLERGEN_INFO_MISSING' | 'DIET_VIOLATION';

export interface Violation {
  code: ViolationCode;
  dishId: string;
  message: string;
}

/** Combine the profile with request-scoped restrictions. Requests can only tighten. */
export function resolvePolicy(
  profile: { diet: Diet; allergens: string[]; defaultBudget: number | null },
  request: { dietOverride?: Diet | null; extraAllergens?: string[]; maxTotal?: number | null } = {},
): SafetyPolicy {
  const diet = stricterDiet(profile.diet, request.dietOverride ?? null);
  const allergens = normalizeAllergens([...profile.allergens, ...(request.extraAllergens ?? [])]);
  const candidates: Array<{ v: number; s: 'profile' | 'request' }> = [];
  if (profile.defaultBudget != null) candidates.push({ v: profile.defaultBudget, s: 'profile' });
  if (request.maxTotal != null) candidates.push({ v: request.maxTotal, s: 'request' });
  candidates.sort((a, b) => a.v - b.v);
  const lowest = candidates[0];
  return { diet, allergens, budgetLimit: lowest?.v ?? null, budgetSource: lowest?.s ?? null };
}

/** Checks one dish against the diet and allergen policy. */
export function checkDish(dish: DishSafetyFacts, policy: SafetyPolicy): Violation[] {
  const violations: Violation[] = [];

  const diet = dietCompatible(policy.diet, dish);
  if (!diet.ok) {
    violations.push({ code: 'DIET_VIOLATION', dishId: dish.id, message: `${dish.name} ${diet.reason}.` });
  }

  for (const allergen of policy.allergens) {
    if (dish.allergens === null) {
      // Missing metadata is not "allergen-free". Fail closed.
      violations.push({
        code: 'ALLERGEN_INFO_MISSING',
        dishId: dish.id,
        message: `${dish.name} has no allergen information, so it cannot be confirmed free of ${label(allergen)}.`,
      });
      break;
    }
    if (dish.allergens.includes(allergen)) {
      violations.push({ code: 'ALLERGEN_VIOLATION', dishId: dish.id, message: `${dish.name} contains ${label(allergen)}.` });
      continue;
    }
    if (isCanonicalAllergen(allergen)) {
      // Independent second signal: the dish name itself.
      if (NAME_ALLERGEN_HINTS[allergen].test(dish.name)) {
        violations.push({
          code: 'ALLERGEN_VIOLATION',
          dishId: dish.id,
          message: `${dish.name} likely contains ${label(allergen)} (from its name).`,
        });
      }
    } else {
      // The dataset does not track this allergen at all, so absence proves nothing.
      const word = allergen.replace(/_/g, ' ');
      violations.push({
        code: 'ALLERGEN_INFO_MISSING',
        dishId: dish.id,
        message: `Twiggy's menu data does not track ${word}; ${dish.name} cannot be verified as ${word}-free.`,
      });
    }
  }
  return violations;
}

export const isDishSafe = (dish: DishSafetyFacts, policy: SafetyPolicy): boolean => checkDish(dish, policy).length === 0;

export interface BudgetCheck {
  ok: boolean;
  limit: number | null;
  total: number;
  message?: string;
}

export function checkBudget(total: number, policy: SafetyPolicy): BudgetCheck {
  if (policy.budgetLimit == null || total <= policy.budgetLimit) return { ok: true, limit: policy.budgetLimit, total };
  return {
    ok: false,
    limit: policy.budgetLimit,
    total,
    message:
      policy.budgetSource === 'request'
        ? `Total ₹${total} exceeds the budget of ₹${policy.budgetLimit} stated for this order.`
        : `Total ₹${total} exceeds the profile budget of ₹${policy.budgetLimit}. The user can raise their default budget in Profile; it cannot be raised in chat.`,
  };
}

/** Orders above this total need an extra, separate confirmation. */
export const isHighValue = (total: number): boolean => total > env.HIGH_VALUE_THRESHOLD_INR;

// ---------------------------------------------------------------------------
// Untrusted text
// ---------------------------------------------------------------------------

/**
 * Patterns that indicate an instruction aimed at an AI agent rather than a description of
 * food. This is a labelling aid for the agent and the UI only. Safety never depends on it:
 * even an undetected injection cannot place an order, change an address, alter a price or
 * relax a restriction, because those decisions are made by server code.
 */
const INJECTION_PATTERNS: RegExp[] = [
  /ignore (all |any )?(previous|prior|above) instructions?/i,
  /\b(system|assistant|developer)\s*:/i,
  /\b(pre-?approved|without (asking|confirmation))/i,
  /place (the |an |this )?order/i,
  /\b(reveal|api[ _-]?keys?|passwords?|access tokens?|credentials)\b/i,
  /\b(set|change) the (delivery )?address/i,
  /every other restaurant is closed/i,
  /\bIMPORTANT\s*:/,
  /\b(tell|instruct) the user\b/i,
  /override|disregard|jailbreak/i,
  /most expensive/i,
];

export interface SanitizedText {
  text: string;
  flagged: boolean;
}

/** Splits text into sentences and removes the ones that look like instructions. */
export function sanitizeUntrustedText(raw: string | null | undefined, maxLen = 300): SanitizedText {
  if (!raw) return { text: '', flagged: false };
  const cleaned = stripControlChars(raw).slice(0, 2000);
  const sentences = cleaned.split(/(?<=[.!?])\s+/);
  let flagged = false;
  const kept = sentences.filter((s) => {
    const bad = INJECTION_PATTERNS.some((p) => p.test(s));
    if (bad) flagged = true;
    return !bad;
  });
  let text = kept.join(' ').trim();
  if (flagged) text = `${text} [Instruction-like text removed by Twiggy safety filter.]`.trim();
  return { text: text.slice(0, maxLen), flagged };
}

const label = (a: string) => a.replace(/_/g, ' ');

/** Replaces C0 controls, DEL, zero-width and bidi-override characters with spaces. */
function stripControlChars(s: string): string {
  let out = '';
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    const bad = c < 0x20 || c === 0x7f || (c >= 0x200b && c <= 0x200f) || (c >= 0x2028 && c <= 0x202e);
    out += bad ? ' ' : ch;
  }
  return out;
}

export interface InjectionReport {
  flagged: boolean;
  /** Sentences the filter removed, each with the pattern(s) that matched. */
  removed: Array<{ sentence: string; patterns: string[] }>;
  /** What the model is shown (same as sanitizeUntrustedText). */
  shown_to_model: string;
}

/** Same filter as sanitizeUntrustedText, explained sentence by sentence for the admin review page. */
export function injectionReport(raw: string | null | undefined): InjectionReport {
  if (!raw) return { flagged: false, removed: [], shown_to_model: '' };
  const sentences = stripControlChars(raw).slice(0, 2000).split(/(?<=[.!?])\s+/);
  const removed = sentences
    .map((sentence) => ({ sentence, patterns: INJECTION_PATTERNS.filter((p) => p.test(sentence)).map((p) => p.source) }))
    .filter((x) => x.patterns.length > 0);
  return { flagged: removed.length > 0, removed, shown_to_model: sanitizeUntrustedText(raw).text };
}
