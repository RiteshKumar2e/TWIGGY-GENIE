import { describe, expect, it } from 'vitest';
import { knownNumbers, quotedAmounts, replyFromSearch, ungroundedAmounts, ungroundedNames } from '../../src/agent/grounding.js';
import { queryTokens, spiceHint } from '../../src/services/catalog.service.js';

describe('reply grounding', () => {
  const toolJson = JSON.stringify({ results: [{ name: 'Spice Route', top_matches: [{ name: 'Paneer Tikka', price: 240 }] }], delivery_fee: 30, total: 1_250 });

  it('reads rupee amounts in the usual spellings', () => {
    expect(quotedAmounts('₹240, Rs. 1,250 and INR 30')).toEqual([240, 1250, 30]);
  });

  it('accepts prices the tools returned, and simple multiples of them', () => {
    const known = knownNumbers([toolJson]);
    expect(ungroundedAmounts('Paneer Tikka is ₹240; two of them are ₹480. Total ₹1,250.', known)).toEqual([]);
  });

  it('flags a price no tool returned', () => {
    const known = knownNumbers([toolJson, 'show me paneer']);
    expect(ungroundedAmounts('Try the Paneer Butter Masala for ₹199.', known)).toEqual([199]);
  });

  it('accepts a budget the user typed', () => {
    const known = knownNumbers([toolJson, 'something under 350']);
    expect(ungroundedAmounts('All of these fit ₹350 including fees.', known)).toEqual([]);
  });

  it('builds the replacement reply only from real search results', () => {
    const reply = replyFromSearch(JSON.parse(toolJson));
    expect(reply).toContain('**Paneer Tikka** at ₹240 from Spice Route');
    expect(replyFromSearch(null)).not.toMatch(/₹\d{3}/);
  });
});

describe('search query words', () => {
  it('drops describing words so "spicy paneer" still matches paneer dishes', () => {
    expect(queryTokens('spicy paneer')).toEqual(['paneer']);
    expect(queryTokens('something tasty and cheap')).toEqual([]);
  });

  it('turns spice words into a spice filter', () => {
    expect(spiceHint('spicy paneer')).toEqual({ minSpice: 3 });
    expect(spiceHint('kuch teekha')).toEqual({ minSpice: 3 });
    expect(spiceHint('less spicy biryani')).toEqual({ maxSpice: 2 });
    expect(spiceHint('mild curry')).toEqual({ maxSpice: 2 });
    expect(spiceHint('paneer')).toEqual({});
  });
});

describe('dish-name grounding', () => {
  const sources = [JSON.stringify({ items: [{ name: 'Kadai Paneer (Regular)' }] })];

  it('accepts names Twiggy returned, with a quantity prefix, and ignores bold labels', () => {
    const reply = '- **1× Kadai Paneer (Regular)** from Tadka Cafe\n- **Delivery Fee:** ₹30\n- **Diet & Allergens**: all veg';
    expect(ungroundedNames(reply, sources)).toEqual([]);
  });

  it('flags a dish no tool returned', () => {
    expect(ungroundedNames('1. **Veg Chinese Platter** is great tonight', sources)).toEqual(['Veg Chinese Platter']);
  });
});

describe('fallback reply for hidden dishes', () => {
  it('says a dish is hidden for the diet, not that it is unavailable', () => {
    const reply = replyFromSearch({ results: [], hidden_for_safety: 3, hidden_reason_codes: ['DIET_VIOLATION'] });
    expect(reply).toContain("don't fit your diet");
    expect(reply).not.toMatch(/couldn't confirm|not available/);
  });
});
