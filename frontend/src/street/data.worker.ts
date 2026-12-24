/// <reference lib="webworker" />
/**
 * Geographic data for the street scene, read off the main thread from two open sources:
 *   - OpenStreetMap roads and businesses: OpenFreeMap vector tiles (OpenMapTiles schema, no key, no
 *     usage cap; the same tiles the overview map draws).
 *   - Building footprints and heights: Overture Maps buildings (PMTiles, CDLA-Permissive / ODbL),
 *     the same archive the overview map extrudes.
 * Everything is returned in local metres around the delivery address: x east, z south (three.js).
 * Only a corridor along the route is kept: the street scene never shows anything farther away.
 */
import { PMTiles } from 'pmtiles';
import { VectorTile } from '@mapbox/vector-tile';
import Pbf from 'pbf';
import { fetchRetry, pool, withRetry } from './fetchRetry';
import { localFrame } from './geo'; // [city]

export type RoadClass = 'trunk' | 'primary' | 'secondary' | 'tertiary' | 'minor' | 'service';
export interface DataRequest {
  id: number;
  route: Array<[number, number]>;
  origin: [number, number];
  corridor: number;
  roadTiles: string; // {z}/{x}/{y} template
  buildings: string | null; // Overture PMTiles URL
  /** [ux] Where the rider is now (share of the route, 0..1): tiles around it and ahead load first. */
  focus?: number;
}
/** [ux] Sent by the loader to cancel a download (route changed, page closed). */
export interface DataAbort { abort: true }
/**
 * Sent by the loader when its deadline passes: reply now with whatever has loaded so far (marked
 * partial) and stop, so roads that did arrive are used instead of being thrown away.
 */
export interface DataFlush { flush: true }
export interface RoadLine { cls: RoadClass; oneway: boolean; bridge: boolean; pts: number[] }
export interface BuildingFoot {
  id: string;
  ring: number[];
  height: number;
  floors: number;
  seed: number;
  /** [city] Where the height comes from: 0 mapped height, 1 mapped floor count × 3.2 m, 2 estimated (no data). */
  hsrc?: 0 | 1 | 2;
}
export interface DataResult {
  id: number;
  roads: RoadLine[];
  buildings: BuildingFoot[];
  /** Mapped businesses: x, z, kind (0 shop, 1 food, 2 market). */
  shops: number[];
  errors: string[];
}
/** Sent while loading: how far along the tile downloads are. */
export interface DataProgress { id: number; progress: string }

const Z = 14;
const N = 2 ** Z;
// Service ways (driveways, parking aisles) are left out: at this zoom they are generalised and clutter the street.
const KEEP: Record<string, RoadClass> = { motorway: 'trunk', trunk: 'trunk', primary: 'primary', secondary: 'secondary', tertiary: 'tertiary', minor: 'minor' };
const FOOD = /restaurant|fast_food|cafe|food_court|bakery|ice_cream|bar|pub/;
const MARKET = /marketplace|greengrocer|grocery|supermarket|convenience|butcher|kiosk/;

const num = (v: unknown, d: number) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : d;
};
function hash(s: string, salt = 0): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h >>> 0) % 100000) / 100000;
}
const lon2x = (lng: number) => ((lng + 180) / 360) * N;
const lat2y = (lat: number) => ((1 - Math.log(Math.tan((lat * Math.PI) / 180) + 1 / Math.cos((lat * Math.PI) / 180)) / Math.PI) / 2) * N;
const x2lon = (x: number) => (x / N) * 360 - 180;
const y2lat = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / N))) * 180) / Math.PI;

// [ux] Network: every tile request has a timeout, bounded retries with backoff, and is cancelled
// with the whole download. At most TILE_CONCURRENCY requests are in flight (free public services),
// in priority order: around the rider first, then the route ahead, then the part already ridden.
const TILE_CONCURRENCY = 6;
/** A bounded corridor: never more tiles than this (a long route keeps the rider's end first). */
const MAX_TILES = 48;
async function fetchTile(url: string, signal: AbortSignal): Promise<VectorTile | null> {
  const r = await fetchRetry(url, { timeoutMs: 12000, retries: 2, signal });
  if (r.status === 204 || r.status === 404) return null;
  return new VectorTile(new Pbf(new Uint8Array(await r.arrayBuffer())));
}
let current: AbortController | null = null;
/** What the running download has collected so far (for a flush). */
let snapshot: (() => DataResult) | null = null;

self.onmessage = async (ev: MessageEvent<DataRequest | DataAbort | DataFlush>) => {
  if ('abort' in ev.data) {
    current?.abort(new DOMException('Cancelled', 'AbortError'));
    snapshot = null;
    return;
  }
  if ('flush' in ev.data) {
    const take = snapshot;
    snapshot = null;
    current?.abort(new DOMException('Deadline', 'AbortError'));
    const res: DataResult = take ? take() : { id: 0, roads: [], buildings: [], shops: [], errors: [] };
    res.errors = [...res.errors, 'timed out: partial street data'];
    (self as unknown as Worker).postMessage(res);
    return;
  }
  const req = ev.data;
  current?.abort();
  const ctl = new AbortController();
  current = ctl;
  const signal = ctl.signal;
  const errors: string[] = [];
  // [city] one coordinate adapter shared with engine.ts (WGS84 metres per degree at the origin).
  const frame = localFrame(req.origin);
  const { mx, mz } = frame;
  const local = frame.toLocal;
  const route = req.route.map(([a, b]) => local(a, b));

  // Distance to the route, through a coarse grid of its segments.
  const CELL = 60;
  const grid = new Map<string, number[]>();
  for (let i = 0; i + 1 < route.length; i++) {
    const [ax, az] = route[i]!;
    const [bx, bz] = route[i + 1]!;
    const pad = req.corridor + 40;
    for (let gx = Math.floor((Math.min(ax, bx) - pad) / CELL); gx <= Math.floor((Math.max(ax, bx) + pad) / CELL); gx++)
      for (let gz = Math.floor((Math.min(az, bz) - pad) / CELL); gz <= Math.floor((Math.max(az, bz) + pad) / CELL); gz++) {
        const k = `${gx},${gz}`;
        const list = grid.get(k);
        if (list) list.push(i);
        else grid.set(k, [i]);
      }
  }
  const distToRoute = (x: number, z: number) => {
    const segs = grid.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`);
    if (!segs) return Infinity;
    let best = Infinity;
    for (const i of segs) {
      const [ax, az] = route[i]!;
      const [bx, bz] = route[i + 1]!;
      const ex = bx - ax;
      const ez = bz - az;
      const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez || 1)));
      best = Math.min(best, Math.hypot(ax + t * ex - x, az + t * ez - z));
    }
    return best;
  };

  // Tiles covering the corridor.
  const pad = (req.corridor + 60) / mz;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [lng, lat] of req.route) {
    x0 = Math.min(x0, Math.floor(lon2x(lng - pad * (mz / mx))));
    x1 = Math.max(x1, Math.floor(lon2x(lng + pad * (mz / mx))));
    y0 = Math.min(y0, Math.floor(lat2y(lat + pad)));
    y1 = Math.max(y1, Math.floor(lat2y(lat - pad)));
  }
  // [ux] Only tiles the corridor actually crosses (not the whole bounding box), ranked by how far
  // along the route from the rider they are first needed: the rider's tile, then the route ahead,
  // then what is already behind. Capped at MAX_TILES.
  const focusIdx = (() => {
    const f = Math.min(1, Math.max(0, req.focus ?? 0));
    let total = 0;
    const cum = [0];
    for (let i = 1; i < route.length; i++) cum.push((total += Math.hypot(route[i]![0] - route[i - 1]![0], route[i]![1] - route[i - 1]![1])));
    const want = f * total;
    let i = 0;
    while (i < cum.length - 1 && cum[i + 1]! < want) i++;
    return i;
  })();
  const rank = new Map<string, number>();
  const padLng = pad * (mz / mx);
  for (let i = 0; i < req.route.length; i++) {
    const [lng, lat] = req.route[i]!;
    const order = i >= focusIdx ? i - focusIdx : req.route.length + (focusIdx - i); // ahead first, behind last
    for (const dl of [-padLng, 0, padLng])
      for (const dt of [-pad, 0, pad]) {
        const k = `${Math.floor(lon2x(lng + dl))},${Math.floor(lat2y(lat + dt))}`;
        const prev = rank.get(k);
        if (prev === undefined || order < prev) rank.set(k, order);
      }
  }
  const tilesXY: Array<[number, number]> = [...rank.entries()]
    .filter(([k]) => {
      const [x, y] = k.split(',').map(Number) as [number, number];
      return x >= x0 && x <= x1 && y >= y0 && y <= y1;
    })
    .sort((a, b) => a[1] - b[1])
    .slice(0, MAX_TILES)
    .map(([k]) => k.split(',').map(Number) as [number, number]);
  if (rank.size > MAX_TILES) errors.push(`corridor capped at ${MAX_TILES} tiles`);

  const toLocalFn = (tx: number, ty: number, ext: number) => (p: { x: number; y: number }) => local(x2lon(tx + p.x / ext), y2lat(ty + p.y / ext));

  // ---- Roads and businesses (OpenStreetMap via OpenFreeMap) ----
  const roads: RoadLine[] = [];
  const shops: number[] = [];
  const total = tilesXY.length * (req.buildings ? 2 : 1);
  let done = 0;
  const tick = () => {
    done++;
    (self as unknown as Worker).postMessage({ id: req.id, progress: `Downloading map data: ${Math.round((done / total) * 100)}%` } satisfies DataProgress);
  };
  const roadsDone = pool(tilesXY, TILE_CONCURRENCY, async ([tx, ty]) => {
      let vt: VectorTile | null = null;
      try {
        if (signal.aborted) return;
        vt = await fetchTile(req.roadTiles.replace('{z}', String(Z)).replace('{x}', String(tx)).replace('{y}', String(ty)), signal);
      } catch (e) {
        errors.push(`roads ${tx}/${ty}: ${String(e)}`);
        return;
      } finally {
        tick();
      }
      const tr = vt?.layers['transportation'];
      if (tr) {
        const conv = toLocalFn(tx, ty, tr.extent);
        for (let f = 0; f < tr.length; f++) {
          const feat = tr.feature(f);
          if (feat.type !== 2) continue;
          const cls = KEEP[String(feat.properties['class'])];
          if (!cls || feat.properties['brunnel'] === 'tunnel') continue;
          for (const line of feat.loadGeometry()) {
            // Keep the parts within the corridor, split where the line leaves it.
            let cur: number[] = [];
            const flush = () => {
              // [traffic] OpenMapTiles oneway = -1 means traffic runs against the drawing direction:
              // reverse the points so a one-way road's direction is always its point order.
              const ow = Number(feat.properties['oneway'] ?? 0);
              if (ow < 0) for (let a = 0, b = cur.length - 2; a < b; a += 2, b -= 2) [cur[a], cur[a + 1], cur[b], cur[b + 1]] = [cur[b]!, cur[b + 1]!, cur[a]!, cur[a + 1]!];
              if (cur.length >= 4) roads.push({ cls, oneway: ow !== 0, bridge: feat.properties['brunnel'] === 'bridge', pts: cur });
              cur = [];
            };
            for (const p of line) {
              const [x, z] = conv(p);
              if (distToRoute(x, z) <= req.corridor) cur.push(x, z);
              else flush();
            }
            flush();
          }
        }
      }
      const poi = vt?.layers['poi'];
      if (poi) {
        const conv = toLocalFn(tx, ty, poi.extent);
        for (let f = 0; f < poi.length; f++) {
          const feat = poi.feature(f);
          const p = feat.loadGeometry()[0]?.[0];
          if (!p) continue;
          const [x, z] = conv(p);
          if (distToRoute(x, z) > req.corridor) continue;
          const cls = `${feat.properties['class'] ?? ''} ${feat.properties['subclass'] ?? ''}`;
          if (/school|college|hospital|place_of_worship|park|bus|parking|fuel|atm|toilets|police|post/.test(cls)) continue;
          shops.push(x, z, MARKET.test(cls) ? 2 : FOOD.test(cls) ? 1 : 0);
        }
      }
    });

  // ---- Buildings (Overture) ----
  const buildings: BuildingFoot[] = [];
  snapshot = () => ({ id: req.id, roads: [...roads], buildings: [...buildings], shops: [...shops], errors: [...errors] });
  let buildingsDone: Promise<unknown> = Promise.resolve();
  if (req.buildings) {
    const pm = new PMTiles(req.buildings);
    const seen = new Set<string>();
    buildingsDone = pool(tilesXY, TILE_CONCURRENCY, async ([tx, ty]) => {
        let vt: VectorTile | null = null;
        try {
          if (signal.aborted) return;
          const r = await withRetry((s) => pm.getZxy(Z, tx, ty, s), { timeoutMs: 15000, retries: 2, signal });
          vt = r?.data ? new VectorTile(new Pbf(new Uint8Array(r.data))) : null;
        } catch (e) {
          errors.push(`buildings ${tx}/${ty}: ${String(e)}`);
          return;
        } finally {
          tick();
        }
        const layer = vt?.layers['building'];
        if (!layer) return;
        const conv = toLocalFn(tx, ty, layer.extent);
        for (let f = 0; f < layer.length; f++) {
          const feat = layer.feature(f);
          if (feat.type !== 3 || feat.properties['is_underground'] === true) continue;
          const props = feat.properties;
          const id = String(props['id'] ?? `${tx}/${ty}/${f}`);
          if (seen.has(id)) continue;
          const outer = feat.loadGeometry()[0];
          if (!outer || outer.length < 4) continue;
          const ring: number[] = [];
          let cx = 0, cz = 0;
          for (const p of outer) {
            const [x, z] = conv(p);
            ring.push(x, z);
            cx += x;
            cz += z;
          }
          // Drop the closing duplicate vertex.
          if (ring[0] === ring[ring.length - 2] && ring[1] === ring[ring.length - 1]) ring.length -= 2;
          const n = ring.length / 2;
          if (n < 3 || distToRoute(cx / outer.length, cz / outer.length) > req.corridor) continue;
          seen.add(id);
          // Same height rules as the overview map's extrusion (lib/buildings.ts).
          const floorsTag = props['num_floors'];
          const h = props['height'] !== undefined ? num(props['height'], 6) : floorsTag !== undefined ? 3.2 * num(floorsTag, 2) : 3.4 + 0.62 * Math.max(0, '0123456789abcdef'.indexOf(id.toLowerCase()[1] ?? '0'));
          if (h < 2.6) continue;
          const floors = floorsTag !== undefined ? Math.max(1, Math.round(num(floorsTag, 1))) : Math.max(1, Math.round(h / 3.2));
          buildings.push({ id, ring, height: h, floors, seed: hash(id), hsrc: props['height'] !== undefined ? 0 : floorsTag !== undefined ? 1 : 2 }); // [city] hsrc
        }
      });
  }

  await Promise.all([roadsDone, buildingsDone]);
  if (signal.aborted) return; // [ux] cancelled or flushed: the loader has already moved on
  snapshot = null;
  const res: DataResult = { id: req.id, roads, buildings, shops, errors };
  (self as unknown as Worker).postMessage(res);
};
