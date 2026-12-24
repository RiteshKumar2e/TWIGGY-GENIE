/**
 * The street scene's one coordinate adapter: longitude/latitude (WGS84) <-> local metres.
 *
 * Axes and units: x = metres east, z = metres south (three.js, y up), origin = the route's end (the
 * delivery address, see streetData.streetOrigin). Both the data worker (roads, buildings, shops) and
 * the engine (route, rider) must convert through this module, so every object shares one frame.
 *
 * Scale: metres per degree of the WGS84 ellipsoid at the origin's latitude (standard series, accurate
 * to centimetres). The earlier constants (111 320 · cos φ east, 110 540 north) were the equatorial
 * spherical values: at Indian latitudes (12–29°N) they made a metre north 0.1–0.27 % short, i.e. up to
 * ~13 m of error at the far end of a 5 km route compared with the overview map. What remains is the
 * flat-plane approximation itself: east-west scale drifts by tan φ · Δφ away from the origin's
 * latitude, under 0.05 % (≈1–2 m at the far end of a 5 km route; centimetres around the rider's street).
 */
export type LngLat = [number, number];

/** Metres per degree of longitude and of latitude on the WGS84 ellipsoid at latitude `lat`. */
export function metresPerDegree(lat: number): { lon: number; lat: number } {
  const p = (lat * Math.PI) / 180;
  return {
    lon: 111412.84 * Math.cos(p) - 93.5 * Math.cos(3 * p) + 0.118 * Math.cos(5 * p),
    lat: 111132.92 - 559.82 * Math.cos(2 * p) + 1.175 * Math.cos(4 * p) - 0.0023 * Math.cos(6 * p),
  };
}

export interface LocalFrame {
  origin: LngLat;
  /** Metres per degree (east, north) used by this frame. */
  mx: number;
  mz: number;
  toLocal: (lng: number, lat: number) => [number, number];
  toLngLat: (x: number, z: number) => LngLat;
}

export function localFrame(origin: LngLat): LocalFrame {
  const [lng0, lat0] = origin;
  const k = metresPerDegree(lat0);
  const mx = k.lon;
  const mz = k.lat;
  return {
    origin,
    mx,
    mz,
    toLocal: (lng, lat) => [(lng - lng0) * mx, -(lat - lat0) * mz],
    toLngLat: (x, z) => [lng0 + x / mx, lat0 - z / mz],
  };
}
