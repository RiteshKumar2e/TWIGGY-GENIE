/**
 * The street scene's one coordinate convention. Everything in src/street uses it; data.worker.ts
 * (which runs in a worker and cannot import from here without pulling three.js into the worker)
 * repeats exactly the same two constants, see `localFrame` below.
 *
 *   Geographic      WGS84 lon/lat in degrees, as OSRM, OpenFreeMap tiles and Overture PMTiles give it.
 *   Local metres    a flat tangent frame centred on the ORIGIN = the last route vertex (the delivery
 *                   address). One unit = one metre on the ground, for every object: roads, buildings,
 *                   vehicles, people, the scooter, the camera.
 *                     x  = east  (metres)
 *                     z  = south (metres)  — so north is −z
 *                     y  = up    (metres), 0 = carriageway surface; sidewalks are at KERB (0.15 m)
 *                   2D helpers use V2 = [x, z]. Headings in three.js are rotation.y about +y; an object
 *                   "facing −Z" (the scooter, traffic models after prepare) with rotation.y = h points
 *                   along (−sin h, −cos h). Left of a direction (dx, dz) is (dz, −dx) (network.offset).
 *   Projection      equirectangular about the origin: x = (lng − lng0)·111 320·cos(lat0),
 *                   z = −(lat − lat0)·110 540. Over a corridor of ±10 km the scale error from the fixed
 *                   cos(lat0) is below 0.05 % at Indian latitudes (Δlat·tan(lat) ≈ 1.6e-3·0.25), and
 *                   the difference to the haversine kilometres the backend uses is a few metres over a
 *                   whole route; the rider never mixes the two (see riderRoute.ts: authority is mapped
 *                   by *fraction* of the route, not by absolute kilometres).
 *   Precision       routes are a few km long, so every world coordinate is within ~±10 km of the origin.
 *                   float32 (GPU vertex) spacing at 10 km is ~1 mm, and the camera never sits far from
 *                   the geometry it looks at: no visible jitter, so no rebasing is needed. Positions are
 *                   computed in float64 on the CPU; only the final matrices go to the GPU.
 *   Time            one simulation clock (simClock.ts): monotonic seconds from performance.now(),
 *                   bounded steps. The *server* clock (Date.now() + offset) is only used to read the
 *                   authoritative tracking state (progress, pickup/hand-over phase, signal phase).
 */


export type LngLat = [number, number];

// One frame for every object: the WGS84 adapter in geo.ts (also used by data.worker.ts), so the rider,
// roads and buildings share the same metres.
export { localFrame, type LocalFrame } from './geo';

/** Shortest signed angle from a to b (radians), in (−π, π]. Wraparound-safe. */
export function angleDelta(a: number, b: number): number {
  return Math.atan2(Math.sin(b - a), Math.cos(b - a));
}

/** Frame-rate independent exponential smoothing factor for rate k (1/s) over dt seconds. */
export const damp = (k: number, dt: number) => 1 - Math.exp(-k * dt);
