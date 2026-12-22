/**
 * The one place an order's charges are computed. Pure and integer-only: prices in this app are
 * whole rupees, every fee is a whole rupee, and tax is set in basis points (1/100 of a percent)
 * and rounded to the nearest rupee, so totals never pick up floating-point error. Payment records
 * store the same total in paise (total × 100).
 *
 * There are no coupons or discounts in Twiggy: none are invented here. Tax is applied only if
 * TAX_RATE_BPS is set; it defaults to 0, so the menu prices are what the customer pays for food.
 */
export interface PricingConfig {
  deliveryFee: number;
  platformFee: number;
  /** Tax in basis points: 500 = 5%. 0 means no tax is charged. */
  taxRateBps: number;
}

export interface PriceLine {
  code: 'ITEMS' | 'DELIVERY_FEE' | 'PLATFORM_FEE' | 'TAX';
  label: string;
  amount: number;
  explanation: string;
}

export interface PriceBreakdown {
  subtotal: number;
  delivery_fee: number;
  platform_fee: number;
  tax: number;
  tax_rate_percent: number;
  total: number;
  total_paise: number;
  lines: PriceLine[];
}

export function priceBreakdown(subtotal: number, cfg: PricingConfig): PriceBreakdown {
  if (!Number.isSafeInteger(subtotal) || subtotal < 0) throw new RangeError('subtotal must be a non-negative whole number of rupees');
  if (subtotal === 0) {
    return { subtotal: 0, delivery_fee: 0, platform_fee: 0, tax: 0, tax_rate_percent: cfg.taxRateBps / 100, total: 0, total_paise: 0, lines: [] };
  }
  // Integer maths: round half up on the basis-point product.
  const tax = cfg.taxRateBps > 0 ? Math.floor((subtotal * cfg.taxRateBps + 5000) / 10000) : 0;
  const total = subtotal + cfg.deliveryFee + cfg.platformFee + tax;
  const lines: PriceLine[] = [
    { code: 'ITEMS', label: 'Item total', amount: subtotal, explanation: 'Menu price × quantity for every dish in your cart.' },
  ];
  if (cfg.deliveryFee > 0) lines.push({ code: 'DELIVERY_FEE', label: 'Delivery fee', amount: cfg.deliveryFee, explanation: 'A flat fee per order for getting it to your address.' });
  if (cfg.platformFee > 0) lines.push({ code: 'PLATFORM_FEE', label: 'Platform fee', amount: cfg.platformFee, explanation: 'A flat fee per order for running Twiggy.' });
  if (tax > 0) lines.push({ code: 'TAX', label: `Taxes (${cfg.taxRateBps / 100}%)`, amount: tax, explanation: `${cfg.taxRateBps / 100}% of the item total, rounded to the nearest rupee.` });
  return {
    subtotal,
    delivery_fee: cfg.deliveryFee,
    platform_fee: cfg.platformFee,
    tax,
    tax_rate_percent: cfg.taxRateBps / 100,
    total,
    total_paise: total * 100,
    lines,
  };
}
