/**
 * Grounding check for Genie's final reply.
 *
 * The model may only quote a rupee amount that Twiggy actually produced: a price, fee or total from a
 * tool result (this turn or earlier in the conversation), a number the user typed, or a number from
 * the trusted system prompt (profile budget, high-value threshold). Anything else is treated as
 * invented, and the reply is replaced by one built from real tool data.
 */

const RUPEE_AMOUNT = /(?:₹|\bRs\.?\s?|\bINR\s?)\s?(\d[\d,]*(?:\.\d+)?)/gi;
const NUMBER = /\d[\d,]*(?:\.\d+)?/g;

const toNum = (s: string) => Number(s.replace(/,/g, ''));

/** Every rupee amount quoted in a reply. */
export function quotedAmounts(reply: string): number[] {
  return [...reply.matchAll(RUPEE_AMOUNT)].map((m) => toNum(m[1]!)).filter((n) => Number.isFinite(n));
}

/** Every number that appears anywhere in the trusted sources. */
export function knownNumbers(sources: string[]): Set<number> {
  const out = new Set<number>();
  for (const s of sources) for (const m of s.matchAll(NUMBER)) {
    const n = toNum(m[0]);
    if (Number.isFinite(n)) out.add(n);
  }
  return out;
}

/**
 * Amounts in the reply that no trusted source supports. A small multiple of a known price
 * ("2 × ₹150 = ₹300") counts as supported, since the model is allowed to do that arithmetic.
 */
export function ungroundedAmounts(reply: string, known: Set<number>): number[] {
  const prices = [...known].filter((n) => n > 0 && n < 100_000);
  return quotedAmounts(reply).filter((amt) => {
    if (known.has(amt)) return false;
    for (const p of prices) for (let k = 2; k <= 10; k++) if (Math.abs(p * k - amt) < 0.01) return false;
    return true;
  });
}

/**
 * Dish names the reply lists that Twiggy never returned. Genie lists options as bullet or numbered
 * lines with the name in bold ("- **Paneer Tikka** from Spice Route, ₹240"); the bold name on such a
 * line must appear in the trusted sources (tool results, history, the user's words).
 */
export function ungroundedNames(reply: string, sources: string[]): string[] {
  const corpus = sources.join('\n').toLowerCase();
  const out: string[] = [];
  for (const line of reply.split('\n')) {
    if (!/^\s*([-*•]|\d+[.)])\s+/.test(line)) continue;
    const m = /\*\*([^*\n]{3,80})\*\*(.?)/.exec(line);
    if (!m) continue;
    // "**Delivery fee:** ₹30" is a label, not a dish.
    if (/:\s*$/.test(m[1]!) || m[2] === ':') continue;
    // "1 × Kadai Paneer" → "Kadai Paneer".
    const name = m[1]!.replace(/^\s*\d+\s*[×x*]\s*/i, '').replace(/[\-–—\s]+$/, '').trim();
    if (/₹|\d{2,}/.test(name)) continue; // a price or total in bold, checked by ungroundedAmounts
    if (!corpus.includes(name.toLowerCase())) out.push(name);
  }
  return out;
}

interface SearchMatch { name?: unknown; price?: unknown }
interface SearchResult { name?: unknown; accepting_orders?: unknown; top_matches?: unknown }

/** A reply built only from a real search_restaurants result, used when the model's reply was not grounded. */
export function replyFromSearch(data: Record<string, unknown> | null): string {
  const results = Array.isArray(data?.results) ? (data!.results as SearchResult[]) : [];
  const lines: string[] = [];
  for (const r of results.slice(0, 3)) {
    const matches = Array.isArray(r.top_matches) ? (r.top_matches as SearchMatch[]) : [];
    for (const d of matches.slice(0, 2)) {
      const line = `- **${String(d.name)}** at ₹${String(d.price)} from ${String(r.name)}`;
      if (typeof d.name === 'string' && typeof d.price === 'number' && !lines.includes(line)) lines.push(line);
    }
  }
  const hidden = Number(data?.hidden_for_safety ?? 0);
  if (!lines.length && hidden > 0) {
    const codes = Array.isArray(data?.hidden_reason_codes) ? (data!.hidden_reason_codes as string[]) : [];
    const why = [
      codes.includes('DIET_VIOLATION') ? "they don't fit your diet" : null,
      codes.some((c) => c.startsWith('ALLERGEN')) ? 'they contain, or may contain, something you are allergic to' : null,
    ].filter(Boolean).join(', and ');
    return `Twiggy does have ${hidden === 1 ? 'a matching dish' : 'matching dishes'}, but I've hidden ${hidden === 1 ? 'it' : 'them'} because ${why || 'of your dietary settings'}. Want me to look for a safe alternative?`;
  }
  if (!lines.length) {
    return "I couldn't confirm those dishes or prices on Twiggy, so I won't quote them. Tell me what you'd like (for example \"spicy paneer under 300\") and I'll search the live menu.";
  }
  return `Here is what Twiggy's live menu shows right now:\n\n${lines.join('\n')}\n\nTell me which one you'd like and I'll add it to your cart.`;
}
