import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataResult } from './data.worker';

vi.mock('../lib/buildings', () => ({ buildingsUrl: async () => 'https://example.test/buildings.pmtiles' }));

/**
 * A data worker whose downloads never finish on their own (a network that stalls after the first
 * tiles). On a flush it answers with what it "has", like data.worker.ts does.
 */
let flushReply: DataResult | null = null;
const posted: unknown[] = [];
class StalledWorker {
  onmessage: ((m: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  postMessage(msg: Record<string, unknown>) {
    posted.push(msg);
    if ('flush' in msg && flushReply) {
      const reply = flushReply;
      queueMicrotask(() => this.onmessage?.({ data: reply } as MessageEvent));
    }
  }
  terminate() {}
}

const road = { cls: 'primary' as const, oneway: false, bridge: false, pts: [0, 0, 50, 0] };
const route: Array<[number, number]> = [[77.58, 12.92], [77.59, 12.97]];

beforeEach(() => {
  vi.useFakeTimers();
  posted.length = 0;
  flushReply = null;
  vi.stubGlobal('Worker', StalledWorker);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (String(url).includes('openfreemap')) return new Response(JSON.stringify({ tiles: ['https://t.test/{z}/{x}/{y}.pbf'] }));
    if (String(url).includes('index.json')) return new Response('[]'); // no demo street for this route
    return new Response('', { status: 404 });
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('street data deadline', () => {
  it('opens with the roads that did load instead of throwing them away', async () => {
    flushReply = { id: 1, roads: [road], buildings: [], shops: [], errors: ['timed out: partial street data'] };
    const { loadStreetData } = await import('./streetData');
    const { promise } = loadStreetData(route);
    await vi.advanceTimersByTimeAsync(41_000);
    const d = await promise;
    expect(posted.some((m) => typeof m === 'object' && m !== null && 'flush' in m)).toBe(true);
    expect(d.source).toBe('live');
    expect(d.roads).toHaveLength(1);
    expect(d.errors.join()).toMatch(/partial/);
  });

  it('falls back (here: nothing cached) when the worker has no roads at the deadline', async () => {
    flushReply = { id: 1, roads: [], buildings: [], shops: [], errors: ['timed out: partial street data'] };
    const { loadStreetData } = await import('./streetData');
    const { promise } = loadStreetData(route);
    await vi.advanceTimersByTimeAsync(41_000);
    const d = await promise;
    expect(d.roads).toHaveLength(0);
    expect(d.source).toBe('none');
  });

  it('falls back when the worker does not answer the flush at all', async () => {
    const { loadStreetData } = await import('./streetData');
    const { promise } = loadStreetData(route);
    await vi.advanceTimersByTimeAsync(45_000);
    const d = await promise;
    expect(d.roads).toHaveLength(0);
    expect(d.errors.join()).toMatch(/timed out/);
  });
});
