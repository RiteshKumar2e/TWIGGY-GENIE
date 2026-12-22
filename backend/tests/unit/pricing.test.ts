import { describe, expect, it } from 'vitest';
import { priceBreakdown } from '../../src/domain/pricing.js';

const base = { deliveryFee: 25, platformFee: 5, taxRateBps: 0 };

describe('priceBreakdown (server-side pricing)', () => {
  it('subtotal is passed through and the total adds each configured fee', () => {
    const p = priceBreakdown(343, base);
    expect(p.subtotal).toBe(343);
    expect(p.delivery_fee).toBe(25);
    expect(p.platform_fee).toBe(5);
    expect(p.total).toBe(373);
    expect(p.total_paise).toBe(37_300);
  });

  it('delivery fee is a flat amount per order, independent of the subtotal', () => {
    expect(priceBreakdown(100, base).delivery_fee).toBe(25);
    expect(priceBreakdown(5000, base).delivery_fee).toBe(25);
    expect(priceBreakdown(100, { ...base, deliveryFee: 40 }).total).toBe(145);
  });

  it('an empty cart costs nothing: no fees on ₹0', () => {
    expect(priceBreakdown(0, base)).toMatchObject({ total: 0, delivery_fee: 0, platform_fee: 0, tax: 0, lines: [] });
  });

  it('charges no tax unless a rate is configured', () => {
    const p = priceBreakdown(343, base);
    expect(p.tax).toBe(0);
    expect(p.lines.map((l) => l.code)).not.toContain('TAX');
  });

  it('applies a configured tax rate to the item total with integer rounding', () => {
    // 5% of 343 = 17.15 → 17; 5% of 350 = 17.5 → 18 (half up)
    expect(priceBreakdown(343, { ...base, taxRateBps: 500 }).tax).toBe(17);
    expect(priceBreakdown(350, { ...base, taxRateBps: 500 }).tax).toBe(18);
    const p = priceBreakdown(343, { ...base, taxRateBps: 500 });
    expect(p.total).toBe(343 + 25 + 5 + 17);
    expect(p.lines.find((l) => l.code === 'TAX')).toMatchObject({ amount: 17, label: 'Taxes (5%)' });
  });

  it('offers no discounts: totals are never reduced below the sum of charges', () => {
    for (const s of [1, 99, 343, 1999, 10_000]) {
      const p = priceBreakdown(s, base);
      expect(p.total).toBe(p.lines.reduce((sum, l) => sum + l.amount, 0));
      expect(p.lines.every((l) => l.amount > 0)).toBe(true);
    }
  });

  it('hides fees that are configured as zero, and explains every line it shows', () => {
    const p = priceBreakdown(200, { deliveryFee: 0, platformFee: 0, taxRateBps: 0 });
    expect(p.lines.map((l) => l.code)).toEqual(['ITEMS']);
    for (const l of priceBreakdown(200, { ...base, taxRateBps: 500 }).lines) expect(l.explanation.length).toBeGreaterThan(10);
  });

  it('stays exact in integers for large carts (no floating-point drift)', () => {
    const p = priceBreakdown(9_999_999, { ...base, taxRateBps: 1800 });
    expect(Number.isSafeInteger(p.total)).toBe(true);
    expect(Number.isSafeInteger(p.total_paise)).toBe(true);
    expect(p.total_paise).toBe(p.total * 100);
  });

  it('rejects a non-integer or negative subtotal', () => {
    expect(() => priceBreakdown(10.5, base)).toThrow();
    expect(() => priceBreakdown(-1, base)).toThrow();
  });
});
