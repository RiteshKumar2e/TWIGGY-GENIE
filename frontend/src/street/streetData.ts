/**
 * Street data for one route (roads, businesses, building footprints), loaded once per route and
 * shared: the tracking page starts it in the background as soon as the route is known, so the 3D
 * scene is usually ready before the rider sets off. Every step has a deadline, so this always
 * settles: with whatever loaded, or empty (the scene then draws the route alone).
 */
import { buildingsUrl } from '../lib/buildings';
import type { DataProgress, DataRequest, DataResult } from './data.worker';

const TILEJSON = 'https://tiles.openfreemap.org/planet';
/** Metres either side of the route that the street scene shows. */
export const CORRIDOR = 140;
/** Hard ceiling for the whole download: the scene opens by then whatever happened. */
const DEADLINE_MS = 40_000;

type LngLat = [number, number];
interface Entry {
  promise: Promise<DataResult>;
  progress: string;
  listeners: Set<(p: string) => void>;
  startedAt: number;
}
const cache = new Map<string, Entry>();

const keyOf = (route: LngLat[]) => {
  const a = route[0];
  const b = route.at(-1);
  return a && b ? `${route.length}:${a[0].toFixed(5)},${a[1].toFixed(5)}:${b[0].toFixed(5)},${b[1].toFixed(5)}` : '';
};

const capped = <T,>(p: Promise<T>, ms: number, fallback: T) =>
  Promise.race([p.catch(() => fallback), new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);

/** The origin of the scene's local metres: the delivery address (end of the route). */
export const streetOrigin = (route: LngLat[]): LngLat => route.at(-1) ?? [0, 0];

const empty = (errors: string[]): DataResult => ({ id: 1, roads: [], buildings: [], shops: [], errors });

/**
 * Start (or join) the download for this route. `onProgress` hears the current progress text now
 * and on every change; the returned function stops listening.
 */
export function loadStreetData(route: LngLat[], onProgress?: (p: string) => void): { promise: Promise<DataResult>; unlisten: () => void } {
  const key = keyOf(route);
  let e = cache.get(key);
  if (!e) {
    const entry: Entry = { promise: Promise.resolve(empty([])), progress: 'Finding the streets along your route…', listeners: new Set(), startedAt: performance.now() };
    const say = (p: string) => {
      entry.progress = p;
      for (const l of entry.listeners) l(p);
    };
    entry.promise = new Promise<DataResult>((resolve) => {
      let worker: Worker | null = null;
      let settled = false;
      const done = (d: DataResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        worker?.terminate();
        // A failed download is not kept: the next attempt (retry, or reopening) starts afresh.
        if (d.roads.length === 0) cache.delete(key);
        resolve(d);
      };
      const deadline = setTimeout(() => done(empty(['map data timed out'])), DEADLINE_MS);
      void (async () => {
        // Both lookups at once, each with its own deadline.
        const [roadTiles, bUrl] = await Promise.all([
          capped(
            fetch(TILEJSON, { signal: AbortSignal.timeout(8000) })
              .then((r) => r.json() as Promise<{ tiles?: string[] }>)
              .then((tj) => String(tj.tiles?.[0] ?? '')),
            8000,
            '',
          ),
          capped(buildingsUrl(), 8000, null),
        ]);
        if (settled) return;
        if (!roadTiles) return done(empty(['street tiles unavailable']));
        try {
          worker = new Worker(new URL('./data.worker.ts', import.meta.url), { type: 'module' });
        } catch (err) {
          return done(empty([`worker: ${String(err)}`]));
        }
        worker.onerror = () => done(empty(['worker failed']));
        worker.onmessage = (m: MessageEvent<DataResult | DataProgress>) => {
          if ('progress' in m.data) say(m.data.progress);
          else done(m.data);
        };
        const req: DataRequest = { id: 1, route, origin: streetOrigin(route), corridor: CORRIDOR, roadTiles, buildings: bUrl };
        worker.postMessage(req);
      })();
    });
    cache.set(key, entry);
    e = entry;
  }
  const entry = e;
  if (onProgress) {
    entry.listeners.add(onProgress);
    onProgress(entry.progress);
  }
  return { promise: entry.promise, unlisten: () => onProgress && entry.listeners.delete(onProgress) };
}

/** Background warm-up from the tracking page: street data plus the scene's code. */
export function prefetchStreet(route: LngLat[] | undefined | null) {
  if (!route || route.length < 2) return;
  loadStreetData(route);
}
