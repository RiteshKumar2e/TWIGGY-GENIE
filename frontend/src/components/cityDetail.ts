import * as THREE from 'three';
import maplibregl, { type Map as MLMap } from 'maplibre-gl';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { DetailRequest, DetailResult } from './cityDetail.worker';
import { metresPerDegree } from '../street/geo';

/**
 * Close-range detail on the real (Overture) buildings: windows, sunshades and shop fronts on the walls,
 * parapets and concrete roofs, water tanks and stair rooms on top. The map keeps drawing the buildings
 * themselves; this adds what a street-level view needs, for the buildings within RADIUS of the view.
 * The geometry is built in a worker (cityDetail.worker.ts), so panning never stalls on it.
 */
const RADIUS = 650; // metres around the view centre
const MIN_ZOOM = 15.6; // from here windows are a few pixels tall
const REBUILD_AT = RADIUS * 0.35; // move this far and the area is rebuilt around the new centre

const WALL_VERTEX = /* glsl */ `
attribute vec4 aA;
attribute vec4 aB;
attribute vec4 aC;
varying vec4 vA;
varying vec4 vB;
varying vec4 vC;
void main() {
  vA = aA;
  vB = aB;
  vC = aC;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

// A complete, opaque façade over the map's plain wall, laid out in wall metres: the wall finish
// (plaster, paint, exposed brick or board-marked concrete, with weathering), floor bands, and per
// storey and bay recessed windows with frames, sills and sunshades. The street side (kind 1) gets the
// entrance; a street side with a mapped business (kind 2) gets shop shutters, open fronts and signs.
const WALL_FRAGMENT = /* glsl */ `
uniform float uFade;
uniform float uEvening;
varying vec4 vA;
varying vec4 vB;
varying vec4 vC;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
vec3 finishColour(float u, float v, vec3 base, float finish, float seed) {
  float n = noise(vec2(u, v) * 1.3 + seed * 40.0);
  vec3 c = base;
  if (finish < 0.5) {
    c *= 0.92 + 0.08 * n + 0.03 * noise(vec2(u, v) * 7.0);
  } else if (finish < 1.5) {
    c *= 0.95 + 0.05 * n;
  } else if (finish < 2.5) {
    float row = floor(v / 0.09);
    float bx = (u + mod(row, 2.0) * 0.12) / 0.24;
    vec2 g = vec2(fract(bx), fract(v / 0.09));
    vec2 fw = fwidth(vec2(bx, v / 0.09));
    float brick = smoothstep(0.0, 0.07 + fw.x, min(g.x, 1.0 - g.x)) * smoothstep(0.0, 0.12 + fw.y, min(g.y, 1.0 - g.y));
    vec3 tone = base * (0.82 + 0.32 * hash(vec2(floor(bx), row)));
    float far = clamp(max(fw.x, fw.y) * 1.5, 0.0, 1.0); // pattern smaller than a pixel: average it
    c = mix(mix(vec3(0.72, 0.69, 0.63), tone, brick), base * 0.93, far);
  } else {
    c *= 0.88 + 0.12 * n;
    float board = abs(fract(v / 0.6) - 0.5);
    c *= 1.0 - 0.06 * smoothstep(0.46, 0.49, board) * (1.0 - clamp(fwidth(v / 0.6) * 3.0, 0.0, 1.0));
  }
  // Monsoon streaks and grime at the foot of the wall.
  c *= 1.0 - 0.09 * smoothstep(0.62, 0.92, noise(vec2(u * 2.5, v * 0.12 + seed * 9.0)));
  c *= mix(0.78, 1.0, smoothstep(0.0, 0.8, v));
  return c;
}
void main() {
  float u = vA.x, v = vA.y, len = vA.z, total = vA.w;
  float storey = vB.x, seed = vB.y, light = vB.z, kind = vB.w;
  vec3 wall = finishColour(u, v, vC.rgb, vC.a, seed) * light;
  vec3 c = wall;
  c *= mix(0.86, 1.0, smoothstep(0.0, 0.35, min(u, len - u))); // corners
  float fl = floor(v / storey);
  float fv = v - fl * storey;
  // Floor slab bands, with a little shadow under each.
  if (fl >= 1.0 && v < total - 0.3) {
    if (fv < 0.15) c = mix(c, vec3(0.88, 0.87, 0.84) * light, 0.8);
    else if (fv < 0.22) c *= 0.86;
  }
  if (len >= 1.8 && v < total - 0.45 && u > 0.45 && u < len - 0.45) {
    float bay = mix(2.7, 3.7, seed);
    float n = max(1.0, floor(len / bay));
    float bw = len / n;
    float bi = floor(u / bw);
    float bu = u - (bi + 0.5) * bw;
    float ax = abs(bu);
    float r = hash(vec2(bi + seed * 97.0, fl + seed * 13.0));
    bool ground = fl < 0.5;
    if (ground && kind > 1.5) {
      // Shop fronts: shutters (some up, lit inside), a sign board above.
      float half_ = bw * 0.5 - 0.25;
      if (ax < half_ && fv < 2.45) {
        if (r < 0.45) {
          c = mix(vec3(0.24, 0.2, 0.16), vec3(0.88, 0.76, 0.55), smoothstep(0.0, 2.4, fv) * 0.7);
          c *= 0.85 + 0.15 * step(0.5, fract(bu * 1.7 + r * 3.0));
        } else {
          float rib = smoothstep(0.35, 0.5, abs(fract(fv * 8.0) - 0.5));
          c = mix(vec3(0.47, 0.49, 0.5), vec3(0.62, 0.64, 0.65), rib) * light;
        }
      } else if (ax < bw * 0.5 - 0.1 && fv > 2.5 && fv < 3.0 && storey > 3.0) {
        c = 0.5 + 0.42 * cos(6.2831 * (hash(vec2(bi, seed)) + vec3(0.0, 0.33, 0.67)));
        c = mix(c, vec3(0.97), step(0.38, abs(fv - 2.75)) * 0.0 + 0.15);
      }
    } else if (ground && kind > 0.5 && bi == floor(n * 0.5)) {
      // The entrance: a panelled door in a frame, with a step shadow.
      if (ax < 0.6 && fv < 2.25) {
        c = (ax > 0.52 || fv > 2.15) ? vec3(0.86, 0.85, 0.82) * light : mix(vec3(0.36, 0.22, 0.14), vec3(0.42, 0.28, 0.18), step(0.5, fract(fv * 1.4))) * light;
        if (ax < 0.03) c *= 0.7;
      } else if (ax < 0.85 && fv > 2.25 && fv < 2.4) {
        c = vec3(0.9, 0.89, 0.86) * light; // sunshade over the door
      }
    } else if (!(ground && r < 0.35)) {
      // Windows: a recess (shaded top and left, the sun being high), frame, mullion, glass, sill, sunshade.
      float ww = mix(0.9, 1.5, fract(seed * 7.31));
      float wh = min(1.35, storey - 1.4);
      float y0 = 0.9;
      if (ax < ww * 0.5 + 0.2 && fv > y0 + wh && fv < y0 + wh + 0.14) {
        c = vec3(0.9, 0.88, 0.84) * light;
      } else if (ax < ww * 0.5 && fv > y0 && fv < y0 + wh) {
        float fx = ww * 0.5 - ax;
        float top = y0 + wh - fv;
        float bottom = fv - y0;
        if (top < 0.09 || (bu < 0.0 && fx < 0.07)) {
          c *= 0.62; // the opening's reveal in shadow
        } else if (fx < 0.12 || top < 0.15 || bottom < 0.06 || ax < 0.03) {
          c = mix(vec3(0.93, 0.93, 0.9), vec3(0.28, 0.3, 0.31), step(0.6, seed)) * light;
        } else {
          float t = bottom / wh;
          vec3 g = mix(vec3(0.11, 0.14, 0.17), vec3(0.37, 0.45, 0.52), t * 0.8 + 0.08 * sin(u * 0.7 + fl));
          if (r > 0.72) g = mix(g, vec3(0.6, 0.49, 0.38), 0.55);
          if (uEvening > 0.5 && r > 0.45) g = vec3(1.0, 0.82, 0.55) * (0.75 + 0.25 * r);
          c = g * mix(1.0, 0.6, smoothstep(0.7, 1.0, t));
        }
      } else if (ax < ww * 0.5 + 0.1 && fv > y0 - 0.09 && fv <= y0) {
        c = vec3(0.84, 0.83, 0.79) * light;
      }
    }
  }
  // Openings smaller than a few pixels only shimmer: blend them into a slightly darker wall tone,
  // so detail sharpens in as the camera comes closer instead of flickering from a distance.
  float mpp = max(fwidth(v), fwidth(u)); // metres per pixel
  float detail = 1.0 - smoothstep(0.07, 0.2, mpp);
  c = mix(wall * 0.88, c, detail);
  gl_FragColor = vec4(c, uFade);
}`;

/** Businesses that make a street front commercial (OpenMapTiles poi classes). */
const COMMERCIAL = new Set(['shop', 'grocery', 'clothing_store', 'bakery', 'restaurant', 'fast_food', 'cafe', 'pharmacy', 'bank', 'alcohol_shop', 'hardware', 'jewelry', 'books', 'furniture', 'car', 'bicycle', 'beer', 'ice_cream', 'marketplace', 'laundry', 'hairdresser', 'florist', 'gift', 'music', 'optician', 'shoes', 'sports', 'stationery', 'toys', 'mobile_phone', 'electronics', 'computer', 'convenience', 'supermarket', 'butcher', 'bar', 'atm']);
const NOT_ROADS = new Set(['rail', 'transit', 'ferry', 'aerialway']);

/** Mapped roads and businesses around a point, from the basemap's loaded vector tiles (OpenMapTiles schema). */
function mappedStreets(map: MLMap, lng: number, lat: number, radius: number): { roads: Float32Array; shops: Float32Array } {
  const roads: number[] = [];
  const shops: number[] = [];
  const near = (p: number[]) => Math.hypot((p[0]! - lng) * metresPerDegree(lat).lon, (p[1]! - lat) * metresPerDegree(lat).lat) < radius + 80;
  const style = map.getStyle();
  for (const [id, src] of Object.entries(style?.sources ?? {})) {
    if (src.type !== 'vector') continue;
    let lines: ReturnType<MLMap['querySourceFeatures']> = [];
    let pois: ReturnType<MLMap['querySourceFeatures']> = [];
    try {
      lines = map.querySourceFeatures(id, { sourceLayer: 'transportation' });
      pois = map.querySourceFeatures(id, { sourceLayer: 'poi' });
    } catch {
      continue;
    }
    for (const f of lines) {
      if (NOT_ROADS.has(String(f.properties?.['class']))) continue;
      const g = f.geometry;
      const parts = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
      for (const line of parts) {
        if (!line.some(near)) continue;
        for (const p of line) roads.push(p[0]!, p[1]!);
        roads.push(NaN, NaN);
      }
    }
    for (const f of pois) {
      if (!COMMERCIAL.has(String(f.properties?.['class'])) || f.geometry.type !== 'Point') continue;
      const p = f.geometry.coordinates;
      if (near(p)) shops.push(p[0]!, p[1]!);
    }
  }
  return { roads: new Float32Array(roads), shops: new Float32Array(shops) };
}

const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

export type CityDetail = {
  /** Call every frame: keeps the area around the view built (in the worker) and visible when it should be. */
  update: (map: MLMap, opts: { url: string | null; hidden: boolean; exclude: string[] }) => void;
  render: (renderer: THREE.WebGLRenderer, mainMatrix: THREE.Matrix4) => void;
  /** Roof height (metres, parapet included) of the mapped building at a point, 0 if none or not loaded. */
  topAt: (lng: number, lat: number) => number;
  dispose: () => void;
};

export function createCityDetail(addLights: (scene: THREE.Scene) => void, evening: boolean): CityDetail {
  const scene = new THREE.Scene();
  addLights(scene);
  const group = new THREE.Group();
  group.visible = false;
  scene.add(group);
  const camera = new THREE.Camera();
  let world: THREE.Matrix4 | null = null;

  const wallMat = new THREE.ShaderMaterial({
    vertexShader: WALL_VERTEX,
    fragmentShader: WALL_FRAGMENT,
    uniforms: { uFade: { value: 1 }, uEvening: { value: evening ? 1 : 0 } },
    side: THREE.DoubleSide,
    transparent: true,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -4,
  });
  const solidMat = new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
  const tankGeo = mergeGeometries([
    new THREE.CylinderGeometry(0.55, 0.55, 1.05, 16).translate(0, 0.25 + 0.525, 0),
    new THREE.CylinderGeometry(0.22, 0.22, 0.1, 12).translate(0, 0.25 + 1.1, 0),
  ])!;
  const standGeo = new THREE.BoxGeometry(1.1, 0.25, 1.1).translate(0, 0.125, 0);
  const cabinGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const cabinTopGeo = new THREE.BoxGeometry(1, 0.12, 1).translate(0, 0.06, 0);
  const plainMat = new THREE.MeshLambertMaterial();
  const parts: Array<THREE.Mesh | THREE.InstancedMesh> = [];
  // Building outlines in the area's local metres, for camera collision.
  type Outline = { x0: number; x1: number; z0: number; z1: number; top: number; pts: Float32Array };
  let outlines: Outline[] = [];
  let area: { mx: number; my: number; k: number } | null = null;

  const worker = new Worker(new URL('./cityDetail.worker.ts', import.meta.url), { type: 'module' });
  let reqId = 0;
  let inflight = false;
  let lastCentre: maplibregl.LngLat | null = null;
  let lastAt = 0;
  let retryAt = 0;
  let lastExclude = '';
  let needsCompile = false;
  let ready = false;

  const clear = () => {
    for (const p of parts) {
      group.remove(p);
      if (p.geometry !== tankGeo && p.geometry !== standGeo && p.geometry !== cabinGeo && p.geometry !== cabinTopGeo) p.geometry.dispose();
      if (p instanceof THREE.InstancedMesh) p.dispose();
    }
    parts.length = 0;
  };

  const apply = (r: DetailResult) => {
    clear();
    const mc = maplibregl.MercatorCoordinate.fromLngLat([r.lng, r.lat], 0);
    const k = mc.meterInMercatorCoordinateUnits();
    area = { mx: mc.x, my: mc.y, k };
    outlines = [];
    for (let i = 0; i < r.footprints.length; ) {
      const n = r.footprints[i]!;
      const top = r.footprints[i + 1]!;
      const pts = r.footprints.slice(i + 2, i + 2 + n * 2);
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (let j = 0; j < pts.length; j += 2) {
        x0 = Math.min(x0, pts[j]!);
        x1 = Math.max(x1, pts[j]!);
        z0 = Math.min(z0, pts[j + 1]!);
        z1 = Math.max(z1, pts[j + 1]!);
      }
      outlines.push({ x0, x1, z0, z1, top, pts });
      i += 2 + n * 2;
    }
    world = new THREE.Matrix4().makeTranslation(mc.x, mc.y, mc.z).scale(new THREE.Vector3(k, -k, k)).multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2));

    if (r.walls.index.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(r.walls.position, 3));
      g.setAttribute('aA', new THREE.BufferAttribute(r.walls.a, 4));
      g.setAttribute('aB', new THREE.BufferAttribute(r.walls.b, 4));
      // Display (sRGB) colours, like the map's; the façade shader writes them as they are.
      g.setAttribute('aC', new THREE.BufferAttribute(r.walls.c, 4));
      g.setIndex(new THREE.BufferAttribute(r.walls.index, 1));
      parts.push(new THREE.Mesh(g, wallMat));
    }
    if (r.solid.index.length) {
      // Colours arrive as display (sRGB) values, like the map's; three lights in linear space.
      const c = r.solid.color;
      for (let i = 0; i < c.length; i++) c[i] = srgbToLinear(c[i]!);
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(r.solid.position, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(r.solid.normal, 3));
      g.setAttribute('color', new THREE.BufferAttribute(c, 3));
      g.setIndex(new THREE.BufferAttribute(r.solid.index, 1));
      parts.push(new THREE.Mesh(g, solidMat));
    }
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const col = new THREE.Color();
    const nTanks = r.tanks.length / 4;
    if (nTanks) {
      const tanks = new THREE.InstancedMesh(tankGeo, plainMat, nTanks);
      const stands = new THREE.InstancedMesh(standGeo, plainMat, nTanks);
      for (let i = 0; i < nTanks; i++) {
        m.makeTranslation(r.tanks[i * 4]!, r.tanks[i * 4 + 1]!, r.tanks[i * 4 + 2]!);
        tanks.setMatrixAt(i, m);
        stands.setMatrixAt(i, m);
        tanks.setColorAt(i, col.set(r.tanks[i * 4 + 3] ? 0x2d5f8c : 0x262626)); // black plastic tanks, a few blue
        stands.setColorAt(i, col.set(0x9a968e));
      }
      parts.push(tanks, stands);
    }
    const nCabins = r.cabins.length / 10;
    if (nCabins) {
      const cabins = new THREE.InstancedMesh(cabinGeo, plainMat, nCabins);
      const tops = new THREE.InstancedMesh(cabinTopGeo, plainMat, nCabins);
      for (let i = 0; i < nCabins; i++) {
        const [x, y, z, rot, w, d, h, cr, cg, cb] = r.cabins.subarray(i * 10, i * 10 + 10) as unknown as number[];
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rot!);
        cabins.setMatrixAt(i, m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(w, h, d)));
        cabins.setColorAt(i, col.setRGB(cr!, cg!, cb!, THREE.SRGBColorSpace));
        tops.setMatrixAt(i, m.compose(new THREE.Vector3(x, y! + h!, z), q, new THREE.Vector3(w! + 0.35, 1, d! + 0.35)));
        tops.setColorAt(i, col.set(0xb8b4ab));
      }
      parts.push(cabins, tops);
    }
    for (const p of parts) {
      p.frustumCulled = false; // positions are local to the area, the camera is MapLibre's
      group.add(p);
    }
    if (!ready) needsCompile = true;
  };

  worker.onmessage = (e: MessageEvent<DetailResult | { id: number; error: string }>) => {
    inflight = false;
    if ('error' in e.data) {
      retryAt = performance.now() + 5000;
      lastCentre = null;
      return;
    }
    try {
      apply(e.data);
    } catch (err) {
      console.warn('Building detail could not be built:', err);
      return;
    }
    // Tiles still on their way (or a gap in the data): look again shortly.
    if (e.data.buildings === 0) {
      retryAt = performance.now() + 4000;
      lastCentre = null;
    }
  };

  return {
    update(map, { url, hidden, exclude }) {
      const zoom = map.getZoom();
      group.visible = ready && !hidden && !!url && zoom >= MIN_ZOOM;
      wallMat.uniforms['uFade']!.value = THREE.MathUtils.smoothstep(zoom, MIN_ZOOM, MIN_ZOOM + 0.8);
      if (!url || zoom < MIN_ZOOM || inflight) return;
      const now = performance.now();
      const c = map.getCenter();
      const excludeKey = exclude.join(',');
      if (lastCentre && lastCentre.distanceTo(c) < REBUILD_AT && excludeKey === lastExclude) return;
      if (now - lastAt < 800 || now < retryAt) return;
      lastAt = now;
      lastCentre = c;
      lastExclude = excludeKey;
      inflight = true;
      const { roads, shops } = mappedStreets(map, c.lng, c.lat, RADIUS);
      const req: DetailRequest = { id: ++reqId, url, lng: c.lng, lat: c.lat, radius: RADIUS, evening, roads, shops, exclude };
      worker.postMessage(req, [roads.buffer, shops.buffer]);
    },
    render(renderer, mainMatrix) {
      if (needsCompile) {
        // Compile in the background first, so the first frame with detail doesn't wait on the driver.
        needsCompile = false;
        const was = group.visible;
        group.visible = true;
        renderer
          .compileAsync(scene, new THREE.PerspectiveCamera())
          .catch(() => {})
          .then(() => (ready = true));
        group.visible = was;
      }
      if (!group.visible || !world || !parts.length) return;
      camera.projectionMatrix = mainMatrix.clone().multiply(world);
      renderer.resetState();
      renderer.render(scene, camera);
    },
    topAt(lng, lat) {
      if (!area) return 0;
      const m = maplibregl.MercatorCoordinate.fromLngLat([lng, lat], 0);
      const x = (m.x - area.mx) / area.k;
      const z = (m.y - area.my) / area.k;
      let top = 0;
      for (const o of outlines) {
        if (x < o.x0 || x > o.x1 || z < o.z0 || z > o.z1 || o.top <= top) continue;
        let inside = false;
        const p = o.pts;
        for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
          if (p[i + 1]! > z !== p[j + 1]! > z && x < ((p[j]! - p[i]!) * (z - p[i + 1]!)) / (p[j + 1]! - p[i + 1]!) + p[i]!) inside = !inside;
        }
        if (inside) top = o.top;
      }
      return top;
    },
    dispose() {
      worker.terminate();
      clear();
      for (const g of [tankGeo, standGeo, cabinGeo, cabinTopGeo]) g.dispose();
      for (const mat of [wallMat, solidMat, plainMat]) mat.dispose();
    },
  };
}
