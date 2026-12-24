/**
 * Street data for one route (roads, businesses, building footprints), loaded once per route and
 * shared: the tracking page starts it in the background as soon as the route is known, so the 3D
 * scene is usually ready before the rider sets off. Every step has a deadline, so this always
 * settles: with whatever loaded, the cached demo street (labelled) when the live services fail for
 * the demo route, or empty (the scene then draws the route alone).
 *
 * Network behaviour: one download per route however many callers ask (dedupe); each request has a
 * timeout and bounded retries with backoff + jitter; a download nobody holds any more (route change,
 * page closed) is cancelled; at most MAX_ENTRIES routes are kept (LRU); failed or partial results
 * expire quickly so a retry, or the browser coming back online, fetches afresh.
 */
import { buildingsUrl } from '../lib/buildings';
import type { DataAbort, DataFlush, DataProgress, DataRequest, DataResult } from './data.worker';
import { fetchRetry } from './fetchRetry';
import { metresPerDegree } from './geo';

const TILEJSON = 'https://tiles.openfreemap.org/planet';
/** Metres either side of the route that the street scene shows. */
export const CORRIDOR = 140;
/** Hard ceiling for the whole download: the scene opens by then whatever happened. */
const DEADLINE_MS = 40_000;
/** After the deadline, how long the worker gets to hand over what it has. */
const FLUSH_MS = 3_000;
/** Routes kept in memory (each holds thousands of footprints). */
const MAX_ENTRIES = 3;
/** A partial result (some tiles failed) or the demo fallback is reused only this long. */
const PARTIAL_TTL_MS = 60_000;
/** A download nobody listens to any more is cancelled after this grace (covers remounts). */
const RELEASE_GRACE_MS = 2_500;

type LngLat = [number, number];
/** Where the data came from: the live open services, or the bundled demo street. */
export type StreetSource = 'live' | 'demo' | 'none';
export type StreetResult = DataResult & { source?: StreetSource; attribution?: string };

interface Entry {
  key: string;
  promise: Promise<StreetResult>;
  progress: string;
  listeners: Set<(p: string) => void>;
  holders: number;
  settled: boolean;
  /** When a settled entry stops being reusable (Infinity = complete live data). */
  expires: number;
  cancel: () => void;
  releaseTimer?: ReturnType<typeof setTimeout>;
}
const cache = new Map<string, Entry>(); // insertion order = least recently used first

const keyOf = (route: LngLat[]) => {
  const a = route[0];
  const b = route.at(-1);
  return a && b ? `${route.length}:${a[0].toFixed(5)},${a[1].toFixed(5)}:${b[0].toFixed(5)},${b[1].toFixed(5)}` : '';
};

/** The origin of the scene's local metres: the delivery address (end of the route). */
export const streetOrigin = (route: LngLat[]): LngLat => route.at(-1) ?? [0, 0];

const empty = (errors: string[]): StreetResult => ({ id: 1, roads: [], buildings: [], shops: [], errors, source: 'none' });

function touch(e: Entry) {
  cache.delete(e.key);
  cache.set(e.key, e);
  // LRU: drop the oldest settled entries nobody holds.
  for (const [k, old] of cache) {
    if (cache.size <= MAX_ENTRIES) break;
    if (old !== e && old.settled && old.holders <= 0) cache.delete(k);
  }
}

/* ---------- Demo fallback: licensed cached street data for the demo route (see public/street-demo) ---------- */

interface DemoIndexEntry { file: string; start: LngLat; end: LngLat; label: string }
interface DemoFile { origin: LngLat; attribution: string; roads: DataResult['roads']; buildings: DataResult['buildings']; shops: number[] }
const DEMO_BASE = `${import.meta.env.BASE_URL ?? '/'}street-demo/`;
const metres = (a: LngLat, b: LngLat) => Math.hypot((a[0] - b[0]) * metresPerDegree(a[1]).lon, (a[1] - b[1]) * metresPerDegree(a[1]).lat);

/** The cached demo street for this route, moved into this route's local frame; null if none matches. */
async function demoFallback(route: LngLat[], origin: LngLat, signal: AbortSignal): Promise<StreetResult | null> {
  try {
    const idx = (await (await fetchRetry(`${DEMO_BASE}index.json`, { timeoutMs: 6000, retries: 1, signal })).json()) as DemoIndexEntry[];
    const a = route[0]!;
    const b = route.at(-1)!;
    const hit = idx.find((e) => metres(e.start, a) < 80 && metres(e.end, b) < 80);
    if (!hit) return null;
    const f = (await (await fetchRetry(`${DEMO_BASE}${hit.file}`, { timeoutMs: 10000, retries: 1, signal })).json()) as DemoFile;
    // Stored in metres around its own origin: shift to this route's origin (a few metres at most).
    const mx = metresPerDegree(origin[1]).lon;
    const dx = (f.origin[0] - origin[0]) * mx;
    const dz = -(f.origin[1] - origin[1]) * metresPerDegree(origin[1]).lat;
    const shift = (pts: number[]) => pts.map((v, i) => v + (i % 2 === 0 ? dx : dz));
    return {
      id: 1,
      roads: f.roads.map((r) => ({ ...r, pts: shift(r.pts) })),
      buildings: f.buildings.map((bd) => ({ ...bd, ring: shift(bd.ring) })),
      shops: f.shops.map((v, i) => (i % 3 === 0 ? v + dx : i % 3 === 1 ? v + dz : v)),
      errors: [`live street data unavailable: showing the cached demo street (${hit.label})`],
      source: 'demo',
      attribution: f.attribution,
    };
  } catch {
    return null;
  }
}

/* ---------- Loader ---------- */

/**
 * Start (or join) the download for this route. `onProgress` hears the current progress text now
 * and on every change. Call the returned `unlisten` when done: once nobody holds a download that is
 * still running, it is cancelled. `focus` (0..1, the rider's share of the route) makes the tiles
 * around the rider and ahead of it load first.
 */
export function loadStreetData(route: LngLat[], onProgress?: (p: string) => void, focus?: number): { promise: Promise<StreetResult>; unlisten: () => void } {
  const key = keyOf(route);
  let e = cache.get(key);
  if (e && e.settled && Date.now() > e.expires) {
    cache.delete(key);
    e = undefined;
  }
  if (!e) e = start(key, route, focus);
  const entry = e;
  touch(entry);
  entry.holders++;
  clearTimeout(entry.releaseTimer);
  if (onProgress) {
    entry.listeners.add(onProgress);
    onProgress(entry.progress);
  }
  let released = false;
  return {
    promise: entry.promise,
    unlisten: () => {
      if (released) return;
      released = true;
      if (onProgress) entry.listeners.delete(onProgress);
      entry.holders--;
      if (entry.holders <= 0 && !entry.settled) {
        clearTimeout(entry.releaseTimer);
        entry.releaseTimer = setTimeout(() => entry.holders <= 0 && !entry.settled && entry.cancel(), RELEASE_GRACE_MS);
      }
    },
  };
}

function start(key: string, route: LngLat[], focus?: number): Entry {
  const ctl = new AbortController();
  const entry: Entry = {
    key,
    promise: Promise.resolve(empty([])),
    progress: 'Finding the streets along your route…',
    listeners: new Set(),
    holders: 0,
    settled: false,
    expires: Infinity,
    cancel: () => ctl.abort(new DOMException('Cancelled', 'AbortError')),
  };
  const say = (p: string) => {
    entry.progress = p;
    for (const l of entry.listeners) l(p);
  };
  entry.promise = new Promise<StreetResult>((resolve) => {
    let worker: Worker | null = null;
    let settled = false;
    let fellBack = false;
    const finish = (d: StreetResult) => {
      if (settled) return;
      settled = true;
      entry.settled = true;
      clearTimeout(deadline);
      clearTimeout(flushTimer);
      worker?.terminate();
      worker = null;
      if (ctl.signal.aborted || d.roads.length === 0) {
        // Not kept: the next attempt (retry, reopening, coming back online) starts afresh.
        if (cache.get(key) === entry) cache.delete(key);
      } else if (d.source === 'demo' || d.errors.some((x) => !x.startsWith('corridor capped'))) {
        entry.expires = Date.now() + PARTIAL_TTL_MS;
      }
      resolve(d);
    };
    // Live services failed: try the bundled demo street before giving up.
    const fallback = async (errors: string[]) => {
      if (settled || fellBack) return;
      fellBack = true;
      worker?.postMessage({ abort: true } satisfies DataAbort);
      if (ctl.signal.aborted) return finish(empty(['cancelled']));
      say('Live map data unavailable: loading the cached demo street…');
      const demo = await demoFallback(route, streetOrigin(route), ctl.signal);
      finish(demo ?? empty(errors));
    };
    // Deadline: take what the worker has so far (roads that arrived are worth showing); only when
    // it has nothing, or does not answer within FLUSH_MS, fall back to the demo street / route only.
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    const deadline = setTimeout(() => {
      if (settled || fellBack) return;
      if (!worker) return void fallback(['map data timed out']);
      say('Map data is slow: opening with what has loaded…');
      worker.postMessage({ flush: true } satisfies DataFlush);
      flushTimer = setTimeout(() => void fallback(['map data timed out']), FLUSH_MS);
    }, DEADLINE_MS);
    ctl.signal.addEventListener('abort', () => {
      worker?.postMessage({ abort: true } satisfies DataAbort);
      finish(empty(['cancelled']));
    }, { once: true });
    void (async () => {
      // Both lookups at once, each with a timeout and bounded retries.
      const [roadTiles, bUrl] = await Promise.all([
        fetchRetry(TILEJSON, { timeoutMs: 8000, retries: 2, signal: ctl.signal })
          .then((r) => r.json() as Promise<{ tiles?: string[] }>)
          .then((tj) => String(tj.tiles?.[0] ?? ''))
          .catch(() => ''),
        Promise.race([buildingsUrl().catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 8000))]),
      ]);
      if (settled || fellBack) return;
      if (!roadTiles) return fallback(['street tiles unavailable']);
      try {
        worker = new Worker(new URL('./data.worker.ts', import.meta.url), { type: 'module' });
      } catch (err) {
        return fallback([`worker: ${String(err)}`]);
      }
      worker.onerror = () => void fallback(['worker failed']);
      worker.onmessage = (m: MessageEvent<DataResult | DataProgress>) => {
        if ('progress' in m.data) {
          if (!fellBack) say(m.data.progress);
        } else if (m.data.roads.length === 0) void fallback(m.data.errors.length ? m.data.errors : ['no streets found']);
        else finish({ ...m.data, source: 'live' });
      };
      const req: DataRequest = { id: 1, route, origin: streetOrigin(route), corridor: CORRIDOR, roadTiles, buildings: bUrl, focus };
      worker.postMessage(req);
    })();
  });
  return entry;
}

/**
 * Background warm-up from the tracking page. Returns a release function: call it when the page no
 * longer needs this route (route change, unmount) so an unfinished download can be cancelled.
 */
export function prefetchStreet(route: LngLat[] | undefined | null, focus?: number): () => void {
  if (!route || route.length < 2) return () => {};
  return loadStreetData(route, undefined, focus).unlisten;
}

/** Textures every street needs (road, pavement, kerb, walls, roofs, ground), warmed into the HTTP cache. */
const ESSENTIAL_TEXTURES = ['asphalt_02', 'hexagonal_concrete_paving', 'concrete_pavement_02', 'white_plaster_rough_01', 'dirty_concrete', 'red_laterite_soil_stones'];
let assetsPrefetched = false;
/**
 * Low-priority prefetch of the street's essential materials while the overview is on screen (the
 * rider figure is preloaded by the map itself; the scooter is procedural). Skipped on Save-Data.
 * Optional: a failure here only means the scene fetches them itself later.
 */
export function prefetchStreetAssets() {
  if (assetsPrefetched || typeof document === 'undefined') return;
  if ((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
  assetsPrefetched = true;
  const base = `${import.meta.env.BASE_URL ?? '/'}textures/city/`;
  for (const id of ESSENTIAL_TEXTURES)
    for (const kind of ['diff', 'nor', 'rough']) {
      const l = document.createElement('link');
      l.rel = 'prefetch';
      l.as = 'image';
      l.href = `${base}${id}_${kind}.webp`;
      document.head.appendChild(l);
    }
}

/** Forget results that were only partial / fallback, e.g. when the network comes back. */
export function dropIncompleteStreetData() {
  for (const [k, e] of cache) if (e.settled && e.expires !== Infinity) cache.delete(k);
}

if (typeof window !== 'undefined') window.addEventListener('online', dropIncompleteStreetData);
