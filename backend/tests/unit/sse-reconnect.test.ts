import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { within } from '../../src/lib/within.js';
import { cumulativeKm, type LngLat } from '../../src/domain/route.js';

/*
 * The live view must survive what real customers do: refresh the page (the browser reconnects with
 * Last-Event-ID), keep the order open in two tabs, and keep watching while the server restarts. The
 * rider comes from the order's clock, not from per-connection state, so every one of these must show
 * the same rider at the same moment, and never move it backwards.
 */
const ROUTE: LngLat[] = [[77.59, 12.97], [77.6, 12.97], [77.6, 12.98]];
const ROUTE_KM = cumulativeKm(ROUTE).at(-1)!;
const LEG_MS = 120_000;
/** The ride started 30 s before the suite: a fixed point on the order's clock for every server. */
const DISPATCHED_AT = Date.now() - 30_000;
let status = 'OUT_FOR_DELIVERY';
let deliveredAtMs: number | null = null;
const inputs = () => ({
  orderId: 'ord_live', status, dispatchedAtMs: DISPATCHED_AT, deliveredAtMs,
  restaurant: { name: 'Test Kitchen', lat: 12.97, lng: 77.59 }, destination: { lat: 12.98, lng: 77.6 },
  destProblem: null, needsLocation: false, route: ROUTE, routeKm: ROUTE_KM, routeProblem: null, legMs: LEG_MS,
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
  getOrderForUser: async () => ({ order_id: 'ord_live', status, events: [{ status, at: new Date().toISOString() }] }),
  listEventsSince: async () => [],
  advanceDueOrders: async () => 0,
}));
vi.mock('../../src/services/tracking.service.js', async (orig) => ({
  ...(await orig<object>()),
  loadTrackingInputs: async () => inputs(),
  persistPosition: async () => {},
}));

interface SseEvent { id: number; event: string; data: { type?: string; tracking?: { seq: number; state: string; rider: { progress: number } | null; computed_at: string; remaining_distance_km: number | null } } }

/** A fresh server process stand-in: the router module re-imported from scratch (no shared state). */
async function startServer(): Promise<{ url: string; server: Server }> {
  vi.resetModules();
  const { commerceRouter } = await import('../../src/routes/commerce.routes.js');
  const server = express().use('/api', commerceRouter()).listen(0);
  await new Promise((r) => server.once('listening', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

/** Open the stream and read events until `enough` says so (or the time runs out). */
async function read(url: string, enough: (evs: SseEvent[]) => boolean, headers: Record<string, string> = {}, ms = 8_000): Promise<SseEvent[]> {
  const ctrl = new AbortController();
  const res = await fetch(`${url}/api/orders/ord_live/stream?tracking=1`, { signal: ctrl.signal, headers });
  expect(res.status).toBe(200);
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const evs: SseEvent[] = [];
  const until = Date.now() + ms;
  while (Date.now() < until && !enough(evs)) {
    const chunk = await within(reader.read(), until - Date.now());
    if (!chunk || chunk.value.done) break;
    buf += dec.decode(chunk.value.value);
    let cut: number;
    while ((cut = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, cut);
      buf = buf.slice(cut + 2);
      const id = /^id: (\d+)$/m.exec(block)?.[1];
      const event = /^event: (.+)$/m.exec(block)?.[1];
      const data = /^data: (.+)$/m.exec(block)?.[1];
      if (id && event && data) evs.push({ id: Number(id), event, data: JSON.parse(data) });
    }
  }
  ctrl.abort();
  return evs;
}
const snapshot = (evs: SseEvent[]) => evs.find((e) => e.data.type === 'SNAPSHOT');
const hasSnapshot = (evs: SseEvent[]) => snapshot(evs) !== undefined;
/** Expected ride progress at a moment, from the order's clock alone (the route is ridden over LEG_MS). */
const progressAt = (iso: string) => Math.min(1, (Date.parse(iso) - DISPATCHED_AT) / LEG_MS);

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
  status = 'OUT_FOR_DELIVERY';
  deliveredAtMs = null;
});

describe('live tracking across refresh, tabs and restarts', () => {
  it('a refresh (reconnect with Last-Event-ID) gets a full snapshot, newer ids, and the rider further on', async () => {
    const { url, server } = await startServer();
    servers.push(server);
    const first = snapshot(await read(url, hasSnapshot))!;
    expect(first).toBeDefined();
    await new Promise((r) => setTimeout(r, 1_500));
    const again = await read(url, hasSnapshot, { 'Last-Event-ID': String(first.id) });
    const snap = snapshot(again)!;
    expect(snap).toBeDefined();
    // Every id after the reconnect is above the one the browser reported.
    expect(Math.min(...again.map((e) => e.id))).toBeGreaterThan(first.id);
    expect(snap.data.tracking!.state).toBe(first.data.tracking!.state);
    expect(snap.data.tracking!.rider!.progress).toBeGreaterThan(first.data.tracking!.rider!.progress);
  }, 20_000);

  it('two tabs open at once show the same rider for the same moment', async () => {
    const { url, server } = await startServer();
    servers.push(server);
    const [a, b] = await Promise.all([read(url, hasSnapshot), read(url, hasSnapshot)]);
    const ta = snapshot(a)!.data.tracking!;
    const tb = snapshot(b)!.data.tracking!;
    // Each tab's position is exactly what the clock gives for its own computation time.
    for (const t of [ta, tb]) expect(t.rider!.progress).toBeCloseTo(progressAt(t.computed_at), 2);
    // And the two differ only by the time between their computations.
    const dt = Math.abs(Date.parse(ta.computed_at) - Date.parse(tb.computed_at));
    expect(Math.abs(ta.rider!.progress - tb.rider!.progress)).toBeLessThanOrEqual(dt / LEG_MS + 0.002);
  }, 20_000);

  it('a server restart neither resets nor rewinds the ride', async () => {
    const one = await startServer();
    const before = snapshot(await read(one.url, hasSnapshot))!.data.tracking!;
    one.server.close();
    // New process: nothing carried over in memory.
    const two = await startServer();
    servers.push(two.server);
    const after = snapshot(await read(two.url, hasSnapshot))!.data.tracking!;
    expect(after.state).toBe(before.state);
    expect(after.rider!.progress).toBeGreaterThanOrEqual(before.rider!.progress);
    expect(after.rider!.progress).toBeCloseTo(progressAt(after.computed_at), 2);
    expect(after.seq).toBeGreaterThan(before.seq);
  }, 25_000);

  it('a delivered order stays delivered on every reconnect, with the rider at the door', async () => {
    status = 'DELIVERED';
    deliveredAtMs = DISPATCHED_AT + LEG_MS + 60_000;
    const { url, server } = await startServer();
    servers.push(server);
    for (let i = 0; i < 2; i++) {
      const t = snapshot(await read(url, hasSnapshot))!.data.tracking!;
      expect(t.state).toBe('delivered');
      expect(t.rider === null || t.rider.progress === 1).toBe(true);
      expect(t.remaining_distance_km ?? 0).toBe(0);
    }
  }, 20_000);
});
