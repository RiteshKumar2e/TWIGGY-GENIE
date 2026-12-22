import type { AddressLabel, PaymentMethod, PaymentStatus } from './types';

/** Every payment method is a demo. Nothing is ever charged, and no card or UPI details are asked for. */
export const PAYMENT_METHODS: Array<{ id: PaymentMethod; title: string; tag: string; description: string; outcome: string }> = [
  {
    id: 'upi_demo',
    title: 'UPI',
    tag: 'Demo',
    description: 'Shows a demo QR that pays itself after a few seconds. No UPI app, no PIN, no money moves.',
    outcome: 'Marked "simulated success" once the order is placed.',
  },
  {
    id: 'card_demo',
    title: 'Card',
    tag: 'Demo',
    description: 'Simulates a card payment. No card number, expiry or CVV is asked for or stored.',
    outcome: 'Marked "simulated success" once the order is placed.',
  },
  {
    id: 'cod_demo',
    title: 'Cash on Delivery',
    tag: 'Demo',
    description: 'Pay when the food arrives. The app does not collect any payment.',
    outcome: 'Payment stays "due on delivery". It is never marked paid.',
  },
];

export const METHOD_LABEL: Record<PaymentMethod, string> = {
  upi_demo: 'UPI (demo)',
  card_demo: 'Card (demo)',
  cod_demo: 'Cash on Delivery (demo)',
};

export const PAYMENT_STATUS_LABEL: Record<PaymentStatus, string> = {
  SIMULATED_SUCCESS: 'Simulated payment',
  PAYMENT_DUE: 'Due on delivery',
  REFUNDED_SIMULATION: 'Refunded (simulated)',
  CANCELLED: 'Nothing due',
};

export const PAYMENT_STATUS_TONE: Record<PaymentStatus, 'success' | 'warning' | 'neutral' | 'brand'> = {
  SIMULATED_SUCCESS: 'success',
  PAYMENT_DUE: 'warning',
  REFUNDED_SIMULATION: 'neutral',
  CANCELLED: 'neutral',
};

/** The exact result sentences shown after placement. */
export function paymentResultMessage(method: PaymentMethod): string {
  return method === 'cod_demo'
    ? 'Cash on Delivery selected — payment is due on delivery. No payment was collected.'
    : 'Payment simulated successfully — no real money was charged.';
}

export const ADDRESS_LABEL: Record<AddressLabel, string> = { home: 'Home', work: 'Work', other: 'Other' };

/** A random key per payment attempt, so a double click or a retry cannot create a second order. */
export function newIdempotencyKey(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID().replace(/-/g, '');
  const bytes = new Uint8Array(16);
  c.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
