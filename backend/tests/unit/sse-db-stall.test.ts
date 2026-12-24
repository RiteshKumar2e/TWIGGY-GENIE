import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { within } from '../../src/lib/within.js';
import { cumulativeKm, type LngLat } from '../../src/domain/route.js';

/*
 * Seen live against a slow hosted database: the stream's tick awaited a status query that hung for
 * minutes; the heartbeat kept the connection "healthy" so the client never polled, and the rider sat
 * at the restaurant for 12 minutes while the server's own clock had it riding. The rider comes from
 * the clock, so the stream must keep sending positions while a query hangs.
 */
const ROUTE: LngLat[] = [[77.59, 12.97], [77.6, 12.97], [77.6, 12.98]];
const never = () => new Promise<never>(() => {});
const listEventsSince = vi.fn<() => Promise<unknown[]>>(never);
const persistPosition = vi.fn(never);
/** Overridable per test: the inputs a (re)load returns. */
const loadTrackingInputs = vi.fn(async () => inputs('OUT_FOR_DELIVERY'));
const inputs = (status: string) => ({
  orderId: 'ord_stall', status, dispatchedAtMs: status === 'OUT_FOR_DELIVERY' ? Date.now() - 1_000 : null, deliveredAtMs: null,
  restaurant: { name: 'Test Kitchen', lat: 12.97, lng: 77.59 }, destination: { lat: 12.98, lng: 77.6 },
  destProblem: null, needsLocation: false, route: ROUTE, routeKm: cumulativeKm(ROUTE).at(-1)!, routeProblem: null, legMs: 120_000,
});

vi.mock('../../src/middleware/auth.js', () => {
  const pass = (req: { user?: unknown }, _res: unknown, next: () => void) => {
    req.user = { id: 'usr_test', role: 'customer' };
    next();
  };
  return { requireAuth: pass, optionalAuth: pass, requireAdmin: pass, currentUser: (req: { user: unknown }) => req.user };
});
vi.mock('../../src/services/order.service.js', async (orig) => ({
  ...(await orig<object>()),
  lazySimulator: false,
  getOrderForUser: async () => ({ order_id: 'ord_stall', status: 'OUT_FOR_DELIVERY', events: [{ status: 'OUT_FOR_DELIVERY', at: new Date().toISOString() }] }),
  listEventsSince: () => listEventsSince(),
  advanceDueOrders: async () => 0,
}));
vi.mock('../../src/services/tracking.service.js', async (orig) => ({
  ...(await orig<object>()),
  loadTrackingInputs: () => loadTrackingInputs(),
  persistPosition: () => persistPosition(),
}));

describe('within', () => {
  it('passes a timely value or rejection on, and gives null once the budget is spent', async () => {
    await expect(within(Promise.resolve(7), 50)).resolves.toEqual({ value: 7 });
    await expect(within(Promise.reject(new Error('boom')), 50)).rejects.toThrow('boom');
    await expect(within(never(), 20)).resolves.toBeNull();
  });
});

describe('SSE tracking stream with a hung database query', () => {
  let url = '';
  let close = () => {};
  beforeAll(async () => {
    const { commerceRouter } = await import('../../src/routes/commerce.routes.js');
    const app = express().use('/api', commerceRouter());
    const server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });
  afterAll(() => close());

  it('keeps sending rider positions from the clock while the status query never answers', async () => {
    const ctrl = new AbortController();
    const res = await fetch(`${url}/api/orders/ord_stall/stream?tracking=1`, { signal: ctrl.signal });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let text = '';
    const until = Date.now() + 15_000;
    while (Date.now() < until && (text.match(/RIDER_LOCATION_UPDATED/g)?.length ?? 0) < 4) {
      const chunk = await within(reader.read(), until - Date.now());
      if (!chunk || chunk.value.done) break;
      text += dec.decode(chunk.value.value);
    }
    ctrl.abort();
    expect(listEventsSince).toHaveBeenCalledTimes(1); // the hung query is not stacked tick after tick
    expect(text.match(/RIDER_LOCATION_UPDATED/g)?.length ?? 0).toBeGreaterThanOrEqual(4); // the opening burst has 2: later ticks must add more
  }, 20_000);
});

describe('SSE tracking stream when a reload is slower than the tick budget', () => {
  let url = '';
  let close = () => {};
  beforeAll(async () => {
    const { commerceRouter } = await import('../../src/routes/commerce.routes.js');
    const server = express().use('/api', commerceRouter()).listen(0);
    await new Promise((r) => server.once('listening', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });
  afterAll(() => close());

  it('still takes the late answer: the ride starts on the stream after a 6 s reload', async () => {
    // Seen live: the order went out for delivery, every reload took longer than the budget and was
    // dropped, and the page stayed at "being prepared" while the server's rider was riding.
    loadTrackingInputs.mockImplementationOnce(async () => inputs('PREPARING'));
    loadTrackingInputs.mockImplementation(() => new Promise((r) => setTimeout(() => r(inputs('OUT_FOR_DELIVERY')), 6_000)));
    let sent = false;
    listEventsSince.mockImplementation(async () => {
      if (sent) return [];
      sent = true;
      return [{ status: 'OUT_FOR_DELIVERY', createdAt: Date.now(), note: 'Simulated: out for delivery.' }];
    });
    const ctrl = new AbortController();
    const res = await fetch(`${url}/api/orders/ord_stall/stream?tracking=1`, { signal: ctrl.signal });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let text = '';
    const until = Date.now() + 16_000;
    while (Date.now() < until && !text.includes('DELIVERY_STARTED')) {
      const chunk = await within(reader.read(), until - Date.now());
      if (!chunk || chunk.value.done) break;
      text += dec.decode(chunk.value.value);
    }
    ctrl.abort();
    expect(text).toContain('"status":"OUT_FOR_DELIVERY"');
    expect(text).toContain('DELIVERY_STARTED');
    // One slow reload at a time: not one more per 2 s tick while it runs.
    expect(loadTrackingInputs.mock.calls.length).toBeLessThanOrEqual(3);
  }, 25_000);
});
