import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import maplibregl, { type CustomLayerInterface, type GeoJSONSource, type Map as MLMap, type Marker, type StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import * as THREE from 'three';
import { Box, Info, Layers, LocateFixed, Maximize2 } from 'lucide-react';
import type { Tracking } from '../lib/types';
import { along, cumulativeKm, distanceAtProgress, headingBetween, liveProgress, timeProfile, type LngLat } from '../lib/route';
import { useProfile } from '../lib/queries';
import { receiverFromPreference, type ReceiverKind } from '../lib/receiver';
import { HANDOVER_SECONDS, handoverClock } from '../lib/handover';
import { displayedRider } from '../lib/displayedRider';
import { prefetchStreet, prefetchStreetAssets } from '../street/streetData';
import { StreetBoundary, webglAvailable } from '../street/StreetBoundary';
import { RouteSketch } from './RouteSketch';
import { BUILDINGS_LAYER, addRealBuildings, buildingsOnPlot, buildingsUrl, excludeBuildings } from '../lib/buildings';
import { createCityDetail } from './cityDetail';
import { buildRider } from './riderModel';
import { buildHome } from './homeModel';
import { WALKER_IDS, customerHumanId, loadHuman, preloadHumans, warmUp, type Human } from './humans';

// The delivery partner is in every tracking view: start fetching as soon as the map code loads.
preloadHumans(['partner']);
import { buildStreet, streetFrame, type StreetDressing, type StreetLot } from './streetModel';
import { metresPerDegree } from '../street/geo';

/**
 * Satellite imagery (Esri World Imagery, attribution shown on the map). The OpenStreetMap roads and
 * labels stay on top, faded, so the real streets read on the photo. Override with VITE_SATELLITE_TILES.
 */
const SATELLITE_TILES = (import.meta.env.VITE_SATELLITE_TILES as string | undefined) || 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const SATELLITE_KEY = 'twiggy:map:satellite';
const OWN_LAYERS = new Set(['satellite', 'route-casing', 'route', 'route-centre', 'travelled', 'rider-3d', BUILDINGS_LAYER]);

function loadSatellitePref(): boolean {
  try {
    return localStorage.getItem(SATELLITE_KEY) !== 'off';
  } catch {
    return true;
  }
}

/** Switch between the photo basemap and the drawn map. The original style values are remembered for switching back. */
function applyBasemap(m: MLMap, satellite: boolean) {
  if (!m.getSource('satellite')) {
    m.addSource('satellite', { type: 'raster', tiles: [SATELLITE_TILES], tileSize: 256, maxzoom: 19, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics' });
  }
  const layers = m.getStyle().layers;
  if (!m.getLayer('satellite')) {
    const firstDrawn = layers.find((l) => l.type !== 'background')?.id;
    m.addLayer({ id: 'satellite', type: 'raster', source: 'satellite', paint: { 'raster-contrast': 0.06, 'raster-saturation': 0.05, 'raster-fade-duration': 100 } }, firstDrawn);
  }
  m.setLayoutProperty('satellite', 'visibility', satellite ? 'visible' : 'none');
  const memo = ((m as unknown as { __twiggyBase?: Record<string, unknown> }).__twiggyBase ??= {});
  for (const l of layers) {
    if (OWN_LAYERS.has(l.id)) continue;
    const sourceLayer = (l as { 'source-layer'?: string })['source-layer'];
    if (l.type === 'fill-extrusion') {
      // Real mapped buildings stay in 3D on the photo, painted like Indian plastered houses
      // (warm and low, greyer as they get taller).
      const key = `${l.id}|col`;
      if (!(key in memo)) memo[key] = m.getPaintProperty(l.id, 'fill-extrusion-color');
      m.setPaintProperty(l.id, 'fill-extrusion-color', satellite
        ? ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 0], 0, '#eadcc2', 10, '#e2d5bf', 25, '#cfcac1', 60, '#b9bec2']
        : memo[key]);
    } else if (l.type === 'background') {
      // Under the photo: an earthy tone instead of white while imagery tiles load.
      const key = `${l.id}|bg`;
      if (!(key in memo)) memo[key] = m.getPaintProperty(l.id, 'background-color');
      m.setPaintProperty(l.id, 'background-color', satellite ? '#5f6a52' : (memo[key] as string));
    } else if (l.type === 'fill') {
      const key = `${l.id}|vis`;
      if (!(key in memo)) memo[key] = m.getLayoutProperty(l.id, 'visibility') ?? 'visible';
      m.setLayoutProperty(l.id, 'visibility', satellite ? 'none' : (memo[key] as 'visible' | 'none'));
    } else if (l.type === 'line' && sourceLayer === 'transportation') {
      const key = `${l.id}|op`;
      if (!(key in memo)) memo[key] = m.getPaintProperty(l.id, 'line-opacity');
      m.setPaintProperty(l.id, 'line-opacity', satellite ? 0.32 : memo[key]);
    }
  }
}

/** A point `metres` away from `p` towards compass bearing `deg`. */
function offsetMetres(p: LngLat, deg: number, metres: number): LngLat {
  const b = (deg * Math.PI) / 180;
  return [p[0] + (metres * Math.sin(b)) / (metresPerDegree(p[1]).lon), p[1] + (metres * Math.cos(b)) / metresPerDegree(p[1]).lat];
}

/** Vector tiles from OpenFreeMap (OpenStreetMap data, no key), with 3D buildings. Override with VITE_MAP_STYLE_URL. */
const STYLE_URL = (import.meta.env.VITE_MAP_STYLE_URL as string | undefined) || 'https://tiles.openfreemap.org/styles/liberty';

/*
 * The public style compares feature properties such as rank, admin_level and ref_length as numbers,
 * but some OpenStreetMap features lack them, which logs "Expected value to be of type number, but
 * found null" from the map worker. We load the style once and wrap those reads in a default.
 */
const NUMERIC_OPS = new Set(['<', '<=', '>', '>=', '+', '-', '*', '/', '%', 'min', 'max']);
const isGet = (x: unknown) => Array.isArray(x) && x[0] === 'get' && x.length === 2 && typeof x[1] === 'string';
function nullSafe(v: unknown): unknown {
  if (!Array.isArray(v)) return v;
  const out = v.map(nullSafe);
  const op = out[0];
  const wrap = (i: number) => {
    if (isGet(out[i])) out[i] = ['coalesce', out[i], 0];
  };
  if (typeof op === 'string' && NUMERIC_OPS.has(op)) for (let i = 1; i < out.length; i++) wrap(i);
  if (op === 'interpolate' || op === 'interpolate-hcl' || op === 'interpolate-lab') wrap(2);
  if (op === 'step') wrap(1);
  return out;
}
function patchStyle(style: StyleSpecification): StyleSpecification {
  for (const layer of style.layers) {
    const l = layer as { filter?: unknown; layout?: Record<string, unknown>; paint?: Record<string, unknown> };
    if (l.filter) l.filter = nullSafe(l.filter);
    for (const group of [l.layout, l.paint]) if (group) for (const k of Object.keys(group)) group[k] = nullSafe(group[k]);
  }
  return style;
}
let stylePromise: Promise<StyleSpecification | string> | null = null;
export function loadStyle(): Promise<StyleSpecification | string> {
  stylePromise ??= fetch(STYLE_URL)
    .then((r) => (r.ok ? (r.json() as Promise<StyleSpecification>) : Promise.reject(new Error(String(r.status)))))
    .then(patchStyle)
    .catch(() => {
      stylePromise = null; // try again next time; meanwhile let MapLibre load the URL itself
      return STYLE_URL;
    });
  return stylePromise;
}

/**
 * The style names road shields "road_<ref length>"; roads with no ref ask for "road_", which has
 * no sprite and logs a warning on every tile. Supply a blank 1×1 image for any missing icon.
 */
export function quietMissingImages(m: MLMap) {
  m.on('styleimagemissing', (e: { id: string }) => {
    if (!m.hasImage(e.id)) m.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) });
  });
}

/** Remove the Three.js layer before the map goes, so its renderer releases the shared WebGL context cleanly. */
function teardown(m: MLMap) {
  try {
    if (m.getLayer('rider-3d')) m.removeLayer('rider-3d');
  } catch {
    /* style already gone */
  }
  m.remove();
}

const FOREST = '#3D4B41';
const SAGE = '#A8B9A3';
const ASPHALT = '#4b4f52';
const ROAD_M = 7; // carriageway width drawn once zoomed in
/** Line width for the road at `scale` × its real width, never thinner than a readable band (+`extraPx`). */
function roadWidth(scale: number, extraPx: number) {
  const px = (zoom: number) => (ROAD_M * scale * 512 * 2 ** zoom) / (40_075_016.686 * 0.9); // ~cos(25°) for India
  return ['interpolate', ['exponential', 2], ['zoom'], 12, 5 * scale + extraPx, 16, Math.max(7 * scale + extraPx, px(16)), 22, px(22) + extraPx] as unknown as number;
}
const EMPTY_LINE = { type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates: [] as LngLat[] } };
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const svg = (path: string, size = 18) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
// Lucide icon paths (ISC licence): utensils, house.
const ICON = {
  restaurant: svg('<path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/><path d="M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/>'),
  home: svg('<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
};

function pin(kind: 'restaurant' | 'home', label: string): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', label);
  el.title = label;
  el.className = 'grid size-10 place-items-center rounded-full border-2 shadow-lg';
  el.style.cssText = kind === 'restaurant'
    ? `background:#fff;border-color:${FOREST};color:${FOREST}`
    : `background:${FOREST};border-color:#fff;color:#fff`;
  el.innerHTML = ICON[kind];
  return el;
}

/* ------------------------------------------------------------------------------------------ */
/* Three.js rider, drawn into MapLibre's own WebGL context (see riderModel.ts for the model).   */
/* ------------------------------------------------------------------------------------------ */

interface RiderState {
  visible: boolean;
  moving: boolean;
  lng: number;
  lat: number;
  heading: number; // degrees clockwise from north
  progress: number;
  wheel: number;
  time: number;
  roll: number; // lean into turns, radians
  speed: number; // 0..~1.3, share of cruising speed
  braking: boolean;
}

const LENGTH_M = 1.9;
const SCREEN_PX = 44; // the scooter stays about this long on screen at any zoom (small enough to sit among the buildings)
/**
 * Exaggeration of model size over real size at this zoom (1 = true scale), shared by rider, house and
 * people. Zoomed out it keeps the scooter readable; from zoom 19 to 21 it settles to true scale, so
 * the close-up at the door matches the real street, the satellite image and the houses along it.
 */
const exaggeration = (lat: number, zoom: number) => {
  const metresPerPixel = (40_075_016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);
  const e = Math.min(700, Math.max(1, (metresPerPixel * SCREEN_PX) / LENGTH_M));
  const s = Math.min(1, Math.max(0, (zoom - 19) / 2));
  return Math.max(1, e ** (1 - s * s * (3 - 2 * s)));
};
/** The 3D house is drawn only when zoomed in close (about zoom 18.5+); further out the home pin shows. */
/** Below this zoom the house is only a few pixels: the home pin marks the destination instead. */
const PIN_UNTIL_ZOOM = 16.5;
/** The house's plot (compound wall to back wall, in the house frame, metres) with a small margin. */
const PLOT = { x0: -15.3, x1: -1.6, z0: -5.8, z1: 5.8 };

/** The plot's corners as longitude/latitude, using the same frame the house is drawn in (drawHome). */
function housePlot(h: { lng: number; lat: number; heading: number; flip: boolean }): Array<[number, number]> {
  const mc = maplibregl.MercatorCoordinate.fromLngLat([h.lng, h.lat], 0);
  const k = mc.meterInMercatorCoordinateUnits();
  const t = (-(h.heading + (h.flip ? 180 : 0)) * Math.PI) / 180;
  return ([[PLOT.x0, PLOT.z0], [PLOT.x1, PLOT.z0], [PLOT.x1, PLOT.z1], [PLOT.x0, PLOT.z1]] as const).map(([x, z]) => {
    const ll = new maplibregl.MercatorCoordinate(mc.x + k * (x * Math.cos(t) + z * Math.sin(t)), mc.y + k * (-x * Math.sin(t) + z * Math.cos(t)), 0).toLngLat();
    return [ll.lng, ll.lat] as [number, number];
  });
}
/** Zoom of the close-up at the door: true scale, the house filling much of the view. */
const DOOR_VIEW_ZOOM = 22;
/** Camera flight down to the door when the rider arrives (during the parking phase). */
const ARRIVAL_CAMERA_MS = 2600;

interface HomeState {
  visible: boolean;
  lng: number;
  lat: number;
  heading: number; // degrees; the house faces the road from the rider's left
  flip: boolean; // true when the customer's pin is on the rider's right
  clock: number | null; // seconds into the server's hand-over schedule (lib/handover.ts); null = not at the door
  kind: ReceiverKind;
  /** The profile (and so the avatar preference) has loaded. */
  kindKnown: boolean;
  seed: string;
  name: string;
}

interface StreetState {
  version: number; // bumps when the lots change
  lots: StreetLot[];
  dressing: StreetDressing;
  route: Array<[number, number]>; // the road route in the street frame (local metres)
  lng0: number;
  lat0: number;
  ghost: boolean; // faded during the close-up at the customer's door
}

/** Real-building footprints (local-metre boxes) from the loaded map tiles, so street houses never cover one. */
function mappedBuildings(m: MLMap, toLocal: (lng: number, lat: number) => [number, number]): Array<[number, number, number, number]> {
  // The buildings on show: Overture's when loaded (the style's own are hidden then), else OpenStreetMap's.
  const layer = m.getStyle().layers.find((l) => l.type === 'fill-extrusion' && m.getLayoutProperty(l.id, 'visibility') !== 'none') as { source?: string; 'source-layer'?: string } | undefined;
  if (!layer?.source || !layer['source-layer']) return [];
  const out: Array<[number, number, number, number]> = [];
  for (const f of m.querySourceFeatures(layer.source, { sourceLayer: layer['source-layer'] })) {
    const g = f.geometry;
    const rings = g.type === 'Polygon' ? [g.coordinates[0]] : g.type === 'MultiPolygon' ? g.coordinates.map((p: number[][][]) => p[0]) : [];
    for (const ring of rings) {
      if (!ring?.length) continue;
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (const c of ring) {
        const [x, z] = toLocal(c[0]!, c[1]!);
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
      }
      out.push([x0, z0, x1, z1]);
    }
  }
  return out;
}

/** Evening light from 6 pm to 6 am on this device's clock: lower, warmer sun; streetlights on. */
const isEvening = () => {
  const h = new Date().getHours();
  return h >= 18 || h < 6;
};
const NO_DRESSING: StreetDressing = { dashes: [], lights: [], trees: [], cars: [], walkers: [] };
/** Fewer people and trees on phones and low-core devices. */
const liteDevice = () => window.matchMedia('(max-width: 640px)').matches || (navigator.hardwareConcurrency ?? 8) <= 4;

function addLights(scene: THREE.Scene, evening = isEvening()) {
  scene.add(new THREE.HemisphereLight(evening ? 0xcfd6ff : 0xffffff, 0x5a6355, evening ? 1.3 : 2.0));
  scene.add(new THREE.AmbientLight(0xffffff, evening ? 0.3 : 0.35));
  const sun = new THREE.DirectionalLight(evening ? 0xffb27a : 0xfff6e5, evening ? 1.5 : 2.4);
  sun.position.set(-4, evening ? 3 : 9, -3);
  scene.add(sun);
  const rim = new THREE.DirectionalLight(0xcfe3ff, evening ? 0.5 : 0.8);
  rim.position.set(4, 3, 6);
  scene.add(rim);
}

/** Real-building detail: the Overture archive once its layer is on, hidden during the door close-up. */
type CityState = { url: string | null; hidden: boolean; exclude: string[]; topAt?: (lng: number, lat: number) => number };

/**
 * Camera collision: if a mapped building stands where the camera is, or between it and the point it
 * looks at, the camera is lifted (less pitch, same distance) a little each frame until the view is
 * clear. Buildings are never faded or hidden to make room. Skipped during the map's own camera moves.
 */
function keepCameraClear(m: MLMap, topAt: ((lng: number, lat: number) => number) | undefined) {
  if (!topAt || m.isEasing()) return;
  // MapLibre has no getFreeCameraOptions: derive the camera from its own model. The camera sits
  // `d` metres from the centre (d = 0.5 / tan(fov/2) × canvas height × metres per pixel), tilted
  // back by the pitch, on the side opposite the bearing.
  const to = m.getCenter();
  const fov = (m.getVerticalFieldOfView() * Math.PI) / 180;
  const metresPerPx = (40_075_016.686 * Math.cos((to.lat * Math.PI) / 180)) / (512 * 2 ** m.getZoom());
  const d = (0.5 / Math.tan(fov / 2)) * m.getCanvas().clientHeight * metresPerPx;
  const pitchRad = (m.getPitch() * Math.PI) / 180;
  const bearingRad = (m.getBearing() * Math.PI) / 180;
  const back = d * Math.sin(pitchRad);
  const alt = d * Math.cos(pitchRad);
  const from = {
    lng: to.lng - (back * Math.sin(bearingRad)) / (metresPerDegree(to.lat).lon),
    lat: to.lat - (back * Math.cos(bearingRad)) / metresPerDegree(to.lat).lat,
  };
  const across = Math.hypot((to.lng - from.lng) * metresPerDegree(to.lat).lon, (to.lat - from.lat) * metresPerDegree(to.lat).lat);
  let blocked = false;
  for (let i = 0; i <= 12 && !blocked; i++) {
    const t = i / 14;
    if (across * (1 - t) < 18) break; // the last stretch is the target itself (the house plot, the rider's road)
    const top = topAt(from.lng + (to.lng - from.lng) * t, from.lat + (to.lat - from.lat) * t);
    blocked = top > 0 && top + 1.5 > alt * (1 - t);
  }
  const pitch = m.getPitch();
  if (blocked && pitch > 4) m.setPitch(Math.max(0, pitch - 1.5));
}

function riderLayer(state: { current: RiderState }, home: { current: HomeState }, street: { current: StreetState }, city: { current: CityState }): CustomLayerInterface {
  let renderer: THREE.WebGLRenderer | null = null;
  // False until the scenes' shaders have compiled in the background (see onAdd); drawing before that
  // would make the driver finish every compile inside one frame.
  let compiled = false;
  let map: MLMap | null = null;
  const streetScene = new THREE.Scene();
  const streetModel = buildStreet({ evening: isEvening() });
  streetScene.add(streetModel.root);
  addLights(streetScene);
  let streetVersion = -1;
  const cityDetail = createCityDetail(addLights, isEvening());
  city.current.topAt = (lng, lat) => cityDetail.topAt(lng, lat);
  let cityFailed = false;
  let walkersRequested = false;
  /** Houses along the route, true scale, drawn once the city is close enough to make them out. */
  const drawStreet = (mainMatrix: THREE.Matrix4) => {
    const st = street.current;
    const zoom = map?.getZoom() ?? 0;
    if (!renderer || !map || (!st.lots.length && !st.route.length) || zoom < 14.5) return;
    if (st.version !== streetVersion) {
      streetVersion = st.version;
      streetModel.setLots(st.lots);
      streetModel.setDressing(st.dressing, st.route);
    }
    // People on foot: rigged figures, fetched the first time the view is close enough to see them.
    if (zoom >= 17.5 && !walkersRequested && st.dressing.walkers.length) {
      walkersRequested = true;
      const n = liteDevice() ? 4 : 8;
      Promise.all(Array.from({ length: n }, (_, i) => loadHuman(WALKER_IDS[i % WALKER_IDS.length]!)))
        .then(async (list) => {
          await warmUp(renderer, streetScene, list);
          if (removed) return list.forEach((h) => h.dispose());
          loaded.push(...list);
          streetModel.setPeople(list);
          map?.triggerRepaint();
        })
        .catch(() => {
          /* keep the simple figures */
        });
    }
    const c = map.getCenter();
    const focus: [number, number] = [(c.lng - st.lng0) * metresPerDegree(st.lat0).lon, -(c.lat - st.lat0) * metresPerDegree(st.lat0).lat];
    streetModel.tick(performance.now() / 1000, zoom, focus);
    streetModel.setGhost(st.ghost);
    const mc = maplibregl.MercatorCoordinate.fromLngLat([st.lng0, st.lat0], 0);
    const k = mc.meterInMercatorCoordinateUnits();
    const world = new THREE.Matrix4().makeTranslation(mc.x, mc.y, mc.z).scale(new THREE.Vector3(k, -k, k)).multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2));
    camera.projectionMatrix = mainMatrix.clone().multiply(world);
    renderer.resetState();
    if (compiled) renderer.render(streetScene, camera);
  };
  const scene = new THREE.Scene();
  const camera = new THREE.Camera();
  const model = buildRider();
  scene.add(model.root);
  addLights(scene);
  const homeScene = new THREE.Scene();
  const house = buildHome();
  homeScene.add(house.root);
  addLights(homeScene);
  // Rigged, motion-captured people (lazy-loaded once; the simple figures stand in until they arrive).
  let removed = false;
  let walkingPartner: Human | null = null;
  let realCustomer: Human | null = null;
  const loaded: Human[] = [];
  const keep = (h: Human) => (removed ? (h.dispose(), null) : (loaded.push(h), h));
  // Each person is compiled first and only then put in the scene (see warmUp).
  const ready = async (h: Human, into: THREE.Scene) => (await warmUp(renderer, into, [h]), keep(h));
  loadHuman('partner')
    .then((h) => ready(h, scene))
    .then((h) => {
      if (h) {
        model.seat(h);
        map?.triggerRepaint();
      }
    })
    .catch(() => {
      /* keep the built-in rider */
    });
  loadHuman('partner')
    .then((h) => ready(h, homeScene))
    .then((h) => {
      walkingPartner = h;
      house.setActors(walkingPartner, realCustomer);
    })
    .catch(() => {
      /* keep the built-in figure */
    });
  // The customer's figure follows their saved preference; fetched as soon as the map opens (and
  // again if the preference changes), so it is ready before the rider reaches the door.
  let customerKind = '';
  const loadCustomer = () => {
    const want = home.current.kind;
    if (!home.current.kindKnown || want === customerKind) return;
    customerKind = want;
    loadHuman(customerHumanId(want))
      .then((c) => ready(c, homeScene))
      .then((c) => {
        if (!c || home.current.kind !== want) return;
        realCustomer = c;
        house.setActors(walkingPartner, realCustomer);
        map?.triggerRepaint();
      })
      .catch(() => {
        customerKind = ''; // try again on a later frame
      });
  };
  let builtKind = '';
  let builtName = '';
  // The house is drawn at its real size at every zoom: zooming moves the camera, it never resizes
  // or removes the building (zoomed out it is simply small, and the home pin marks it).
  const rotX = new THREE.Matrix4().makeRotationX(Math.PI / 2);
  const drawHome = (mainMatrix: THREE.Matrix4) => {
    const h = home.current;
    if (!renderer || !map || !h.visible) return;
    if (builtKind !== `${h.kind}|${h.seed}`) {
      builtKind = `${h.kind}|${h.seed}`;
      house.setReceiver(h.kind, h.seed);
    }
    if (builtName !== h.name) {
      builtName = h.name;
      house.setName(h.name);
    }
    const mc = maplibregl.MercatorCoordinate.fromLngLat([h.lng, h.lat], 0);
    const k = mc.meterInMercatorCoordinateUnits();
    const world = new THREE.Matrix4()
      .makeTranslation(mc.x, mc.y, mc.z)
      .scale(new THREE.Vector3(k, -k, k))
      .multiply(rotX)
      .multiply(new THREE.Matrix4().makeRotationY((-(h.heading + (h.flip ? 180 : 0)) * Math.PI) / 180));
    camera.projectionMatrix = mainMatrix.clone().multiply(world);
    renderer.resetState();
    if (compiled) renderer.render(homeScene, camera);
  };

  return {
    id: 'rider-3d',
    type: 'custom',
    renderingMode: '3d',
    onAdd(m, gl) {
      map = m;
      renderer = new THREE.WebGLRenderer({ canvas: m.getCanvas(), context: gl, antialias: true });
      // MapLibre owns this WebGL context: no extra render passes (no PMREM/env maps), plain lighting only.
      renderer.autoClear = false;
      // Reading each shader's info log blocks until it has compiled, which defeats parallel compiling and
      // froze the first frames for ~2 s. The shaders are three's own, so the check is only kept in dev.
      renderer.debug.checkShaderErrors = import.meta.env.DEV;
      const r = renderer;
      const probe = new THREE.PerspectiveCamera();
      Promise.all([scene, homeScene, streetScene].map((sc) => r.compileAsync(sc, probe).catch(() => {}))).then(() => {
        compiled = true;
        map?.triggerRepaint();
      });
    },
    render(_gl, args) {
      const s = state.current;
      if (!renderer || !map) return;
      const mainMatrix = new THREE.Matrix4().fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]);
      loadCustomer();
      drawStreet(mainMatrix);
      // Building detail is optional: a failure there must never stop the map from drawing.
      if (!cityFailed) {
        try {
          cityDetail.update(map, city.current);
          if (compiled) cityDetail.render(renderer, mainMatrix);
        } catch (err) {
          cityFailed = true;
          console.warn('Building detail turned off:', err);
        }
      }
      // The hand-over is posed every frame, even zoomed out, because it also decides the rider's state.
      const h = home.current;
      const pose = house.update(h.visible ? h.clock : null, h.flip);
      drawHome(mainMatrix);
      if (!s.visible || pose.departed === Infinity) return;
      model.body.visible = pose.riderSeated;
      model.poseSeated(performance.now() / 1000, map.getZoom() >= 17);
      const mc = maplibregl.MercatorCoordinate.fromLngLat([s.lng, s.lat], 0);
      // On the road the scooter is enlarged when zoomed out so it stays findable; at the door it is
      // drawn at its real size, beside the real-size house and people.
      const ex = h.clock !== null ? 1 : exaggeration(s.lat, map.getZoom());
      const k = mc.meterInMercatorCoordinateUnits() * ex;

      for (const w of model.wheels) w.rotation.x = s.wheel;
      model.lean.rotation.z = s.roll;
      // Road texture: a faint suspension bob and the rider's body moving with it.
      const bob = s.moving ? Math.sin(s.time / 90) * 0.006 * Math.min(1, s.speed) : 0;
      model.lean.position.y = bob;
      model.torso.rotation.x = s.moving ? -0.06 * Math.min(1.2, s.speed) + Math.sin(s.time / 420) * 0.015 : 0;
      model.torso.rotation.z = -s.roll * 0.35;
      model.brakeLight.emissiveIntensity = s.braking ? 3.2 : 0.6;
      const pulse = s.moving ? (s.time / 1500) % 1 : 0.3;
      model.ring.scale.setScalar(0.75 + pulse * 0.8);
      (model.ring.material as THREE.MeshBasicMaterial).opacity = 0.5 * (1 - pulse);

      const world = new THREE.Matrix4()
        .makeTranslation(mc.x, mc.y, mc.z)
        .scale(new THREE.Vector3(k, -k, k))
        .multiply(rotX)
        .multiply(new THREE.Matrix4().makeRotationY((-s.heading * Math.PI) / 180))
        // Riding away from the door: forward (−Z) along the road, at true distance.
        .multiply(new THREE.Matrix4().makeTranslation(0, 0, -pose.departed / Math.max(1, ex)));
      if (pose.departed > 0 && !reducedMotion()) {
        for (const w of model.wheels) w.rotation.x = s.wheel - pose.departed / 0.3;
      }
      camera.projectionMatrix = mainMatrix.multiply(world);
      renderer.resetState();
      if (compiled) renderer.render(scene, camera);
    },
    onRemove() {
      removed = true;
      loaded.forEach((h) => h.dispose());
      model.dispose();
      house.dispose();
      streetModel.dispose();
      cityDetail.dispose();
      city.current.topAt = undefined;
      // dispose() also detaches three's webglcontextlost listener from MapLibre's canvas.
      renderer?.dispose();
      renderer = null;
      map = null;
    },
  };
}

/* ------------------------------------------------------------------------------------------ */
/* Delivery map                                                                                 */
/* ------------------------------------------------------------------------------------------ */

const angleLerp = (a: number, b: number, t: number) => a + ((((b - a) % 360) + 540) % 360 - 180) * t;

/**
 * Restaurant, destination, road route and the simulated rider in a tilted 3D city. The rider's
 * position comes from the server's formula (dispatch time + ride length along the server's road
 * route), evaluated every frame, so it moves continuously and matches what the server reports.
 */
/** Street-level view on Google's real 3D city: its own chunk, loaded only when opened. */
// Street-level follow view: its own three.js scene, loaded only when opened.
const loadStreetScene = () => import('../street/StreetScene');
/** A fresh lazy component per attempt, so Retry re-requests a scene chunk that failed to download. */
const lazyStreetScene = () => lazy(() => loadStreetScene().then((m) => ({ default: m.StreetScene })));
/** The map has this long to load its style before the plain 2D route overview takes its place. */
const MAP_LOAD_TIMEOUT_MS = 20_000;

/**
 * Which view the tracking area shows. 'auto' follows the delivery: the route map until the rider sets
 * off, the 3D street view while riding and at the door, the route map again once the hand-over is
 * over. Picking a view by hand ('overview' / 'street') is respected until the user picks again.
 */
type ViewChoice = 'auto' | 'overview' | 'street';

/**
 * `admin`: the full-control view (Street view switch, Overview, Satellite, "What's real?", notes).
 * Customers (the default) get only Follow rider, Free camera and Recenter.
 */
export function DeliveryMap({ tracking, admin = false }: { tracking: Tracking; admin?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<MLMap | null>(null);
  const ready = useRef(false);
  const live = useRef(tracking);
  const offset = useRef(0);
  const rider = useRef<RiderState>({ visible: false, moving: false, lng: 0, lat: 0, heading: 0, progress: 0, wheel: 0, time: 0, roll: 0, speed: 0, braking: false });
  const followRef = useRef(true);
  /** The 3D street view fully covers the map: skip the map's per-frame work (QA: ~250 draws/frame hidden). */
  const covered = useRef(false);
  const [follow, setFollow] = useState(true);
  const [webglError, setWebglError] = useState(false);
  // The map style/tiles did not load in time (map service down or blocked): show the 2D sketch.
  const [mapFailed, setMapFailed] = useState(false);
  // The 3D street cannot run here (no WebGL2, repeated GPU loss): the route map is the only view.
  const [streetUnavailable, setStreetUnavailable] = useState(false);
  const [sceneKey, setSceneKey] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const StreetScene = useMemo(lazyStreetScene, [sceneKey]);
  const [viewChoice, setViewChoice] = useState<ViewChoice>('auto');
  const [handoverOver, setHandoverOver] = useState(() => {
    // From the server's schedule on first render (a page opened after the delivery never flashes 3D).
    const c = handoverClock(tracking, 0);
    const done = tracking.state === 'delivered' || tracking.state === 'cancelled';
    return c !== null ? c >= HANDOVER_SECONDS || (done && c < 0) : done;
  });
  const [mapGen, setMapGen] = useState(0); // bumps when a map instance is created, so data effects re-run
  const [satellite, setSatellite] = useState(loadSatellitePref);
  const satelliteRef = useRef(satellite);
  const profileQuery = useProfile();
  const profile = profileQuery.data;
  const profileName = profile?.name ?? null;
  const firstName = (profileName ?? '').trim().split(/\s+/)[0] ?? '';
  const home = useRef<HomeState>({ visible: false, lng: 0, lat: 0, heading: 0, flip: false, clock: null, kind: 'neutral', kindKnown: false, seed: '', name: '' });
  home.current.kind = receiverFromPreference(profile?.avatar_preference);
  home.current.kindKnown = admin || !!profile || profileQuery.isError; // no profile (or the admin view): the neutral figure
  const customerKind = home.current.kindKnown ? home.current.kind : null;
  useEffect(() => {
    if (customerKind) preloadHumans([customerHumanId(customerKind)]);
  }, [customerKind]);
  home.current.seed = profileName ?? '';
  home.current.name = firstName ? firstName[0]!.toUpperCase() + firstName.slice(1) : 'Home';
  const street = useRef<StreetState>({ version: 0, lots: [], dressing: NO_DRESSING, route: [], lng0: 0, lat0: 0, ghost: false });
  const homePin = useRef<HTMLElement | null>(null);
  const realBuildings = useRef<'pending' | 'on' | 'off'>('pending'); // Overture 3D buildings
  const city = useRef<CityState>({ url: null, hidden: false, exclude: [] });
  const arrivedRef = useRef(false); // the rider has reached the door (hand-over under way or done)
  const [arrived, setArrived] = useState(false);

  const route = tracking.route?.coordinates as LngLat[] | undefined;
  const routeKey = route ? `${route.length}:${route[0]?.join()}:${route.at(-1)?.join()}` : 'none';

  useEffect(() => {
    live.current = tracking;
  }, [tracking]);

  // Warm up the 3D street view in the background as soon as the route is known, so it is ready by the
  // time the rider sets off: the scene's code and the street data along the route.
  const finished = tracking.state === 'delivered' || tracking.state === 'cancelled';
  // Tiles around the rider's current position (and ahead) download first, so opening mid-ride is quick.
  // Leaving the page or switching route releases the download (cancelled if nothing else needs it).
  useEffect(() => {
    if (!route || finished || !webglAvailable()) return;
    void loadStreetScene().catch(() => {});
    const release = prefetchStreet(route, liveProgress(live.current, offset.current) ?? 0);
    prefetchStreetAssets();
    return release;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey, finished]);

  // Is the doorstep hand-over over? Checked now and again when the server's schedule says it ends.
  useEffect(() => {
    const check = () => {
      const t = live.current;
      const c = handoverClock(t, offset.current);
      const done = t.state === 'delivered' || t.state === 'cancelled';
      // Delivered is final, even if the schedule says the hand-over has not started.
      const serverOver = c !== null ? c >= HANDOVER_SECONDS || (done && c < 0) : done;
      // ...but while the street view shows a rider still riding to the door (or in its door scene),
      // the delivery is not over on screen yet: keep the street view until that scene has played out.
      const shown = displayedRider(t.order_id);
      const over = serverOver && t.state !== 'cancelled' && shown ? shown.done : serverOver; // (a && b && c) ? …
      setHandoverOver(over);
      return { c, waiting: serverOver && !over };
    };
    let id: ReturnType<typeof setTimeout> | undefined;
    const again = () => {
      const r = check();
      if (r.waiting) id = setTimeout(again, 500);
      else if (r.c !== null && r.c < HANDOVER_SECONDS) id = setTimeout(again, (HANDOVER_SECONDS - r.c) * 1000 + 400);
    };
    again();
    return () => clearTimeout(id);
  }, [tracking.state, tracking.handover?.arrived_at, tracking.handover?.ends_at, tracking.computed_at]);
  // The server stamps every view; the gap to this device's clock keeps the per-frame formula in step.
  useEffect(() => {
    const server = Date.parse(tracking.computed_at);
    if (Number.isFinite(server)) offset.current = server - Date.now();
  }, [tracking.computed_at]);

  // Create the map (again only if the browser drops the WebGL context).
  useEffect(() => {
    if (!box.current) return;
    let cancelled = false;
    let created: MLMap | null = null;
    void loadStyle().then((style) => {
    if (cancelled || !box.current) return;
    const centre = tracking.restaurant ?? tracking.destination;
    let m: MLMap;
    try {
      m = new maplibregl.Map({
        container: box.current,
        style,
        center: centre ? [centre.lng, centre.lat] : [77.5946, 12.9716],
        zoom: 13.5,
        pitch: 50,
        maxPitch: 65,
        // Sharp enough on high-density screens without drawing 4–9× the pixels (the main cost of a
        // tilted satellite map with 3D buildings).
        pixelRatio: Math.min(window.devicePixelRatio || 1, liteDevice() ? 1.25 : 1.5),
        fadeDuration: 120,
        attributionControl: { compact: true },
        cooperativeGestures: window.matchMedia('(pointer: coarse)').matches,
      });
      quietMissingImages(m);
      // [city] dev-only alignment probe (?streetdebug): the overview map and its rider marker state.
      if (new URLSearchParams(location.search).has('streetdebug')) Object.assign(window, { __overviewMap: m, __overviewRider: rider });
    } catch {
      setWebglError(true);
      return;
    }
    // Bottom-right: the top-right corner holds the "Street view (3D)" button, which covered these.
    m.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
    // A style that never loads (map service down, blocked or offline) must not leave a blank box:
    // after a while the 2D route sketch is shown on top; it goes away if the map loads later.
    const loadTimer = setTimeout(() => !cancelled && !m.loaded() && setMapFailed(true), MAP_LOAD_TIMEOUT_MS);
    m.once('load', () => {
      clearTimeout(loadTimer);
      if (!cancelled) setMapFailed(false);
    });
    m.on('remove', () => clearTimeout(loadTimer));
    const stopFollow = (e: { originalEvent?: unknown }) => {
      if (!e.originalEvent) return; // ignore our own camera moves
      followRef.current = false;
      setFollow(false);
    };
    m.on('dragstart', stopFollow);
    m.on('rotatestart', stopFollow);
    m.on('load', () => {
      try {
        applyBasemap(m, satelliteRef.current);
      } catch {
        /* imagery is optional: the drawn map still works */
      }
      // On a narrow map the full credits would cover the controls: keep them behind the (i) button.
      if (m.getContainer().clientWidth < 640) m.getContainer().querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');
      try {
        // A sky at the horizon when tilted: daylight, or dusk in the evening (device clock).
        m.setSky(isEvening()
          ? { 'sky-color': '#2c3e64', 'horizon-color': '#f2a36b', 'fog-color': '#c9a58f', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.85 }
          : { 'sky-color': '#8fbbe3', 'horizon-color': '#e6eef4', 'fog-color': '#eef2f4', 'sky-horizon-blend': 0.5, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.9 });
      } catch {
        /* older renderer: no sky */
      }
      m.addSource('route', { type: 'geojson', data: EMPTY_LINE });
      m.addSource('travelled', { type: 'geojson', data: EMPTY_LINE });
      // The route drawn as a road: asphalt about 7 m wide once zoomed in (a readable band further
      // out), a highlight edge so it stands out on the photo, a centre line, and the part already
      // ridden tinted. From zoom 16.5 the 3D street adds its own centre markings, so the 2D one stops.
      const round = { 'line-cap': 'round', 'line-join': 'round' } as const;
      m.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: round, paint: { 'line-color': ['interpolate', ['linear'], ['zoom'], 17, SAGE, 19, '#cfcabe'], 'line-width': roadWidth(1.3, 6), 'line-opacity': 0.95 } });
      m.addLayer({ id: 'route', type: 'line', source: 'route', layout: round, paint: { 'line-color': ASPHALT, 'line-width': roadWidth(1, 0) } });
      m.addLayer({ id: 'travelled', type: 'line', source: 'travelled', layout: round, paint: { 'line-color': FOREST, 'line-opacity': 0.55, 'line-width': roadWidth(1, 0) } });
      m.addLayer({ id: 'route-centre', type: 'line', source: 'route', maxzoom: 16.5, layout: round, paint: { 'line-color': '#f4f1e6', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.8, 16, 1.4], 'line-dasharray': [3, 3] } });
      try {
        m.addLayer(riderLayer(rider, home, street, city));
      } catch (err) {
        console.error('3D layer could not start:', err);
        setWebglError(true);
      }
      ready.current = true;
      m.fire('twiggy:ready');
      // Real building footprints everywhere (Overture Maps), in 3D under the route and the rider.
      addRealBuildings(m, 'route-casing')
        .then((ok) => {
          realBuildings.current = ok ? 'on' : 'off';
          if (ok) void buildingsUrl().then((u) => (city.current.url = u));
        })
        .catch(() => {
          realBuildings.current = 'off'; // keep the style's own buildings
        })
        .finally(() => !cancelled && m.triggerRepaint());
    });
    // Too many maps or a GPU reset can drop the context: rebuild instead of showing a blank box.
    m.on('webglcontextlost', () => {
      if (cancelled) return;
      console.warn('WebGL context lost: rebuilding the map');
      teardown(m);
      if (map.current === m) map.current = null;
      ready.current = false;
      rider.current.visible = false;
      setTimeout(() => !cancelled && setMapGen((g) => g + 1000), 400);
    });
    created = m;
    map.current = m;
    setMapGen((g) => g + 1);
    });
    return () => {
      cancelled = true;
      if (created) teardown(created);
      map.current = null;
      ready.current = false;
    };
    // Data updates are handled by the effects below; a lost context bumps mapGen by 1000 to rebuild.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Math.floor(mapGen / 1000)]);

  // Route line, restaurant and destination pins, opening camera.
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const markers: Marker[] = [];
    const draw = () => {
      (m.getSource('route') as GeoJSONSource | undefined)?.setData({ ...EMPTY_LINE, geometry: { type: 'LineString', coordinates: route ?? [] } });
      if (tracking.restaurant) markers.push(new maplibregl.Marker({ element: pin('restaurant', `Restaurant: ${tracking.restaurant.name}`) }).setLngLat([tracking.restaurant.lng, tracking.restaurant.lat]).addTo(m));
      if (tracking.destination) {
        const el = pin('home', 'Your delivery location');
        homePin.current = el;
        markers.push(new maplibregl.Marker({ element: el }).setLngLat([tracking.destination.lng, tracking.destination.lat]).addTo(m));
      }
      const pts: LngLat[] = route?.length ? route : [tracking.restaurant, tracking.destination].filter(Boolean).map((p) => [p!.lng, p!.lat] as LngLat);
      const moving = live.current.state === 'in_transit' || live.current.state === 'arriving';
      if (pts.length >= 2 && !(moving && followRef.current)) {
        const b = pts.reduce((acc, p) => acc.extend(p), new maplibregl.LngLatBounds(pts[0], pts[0]));
        m.fitBounds(b, { padding: { top: 70, bottom: 70, left: 60, right: 60 }, pitch: 45, bearing: -12, maxZoom: 15.5, duration: reducedMotion() ? 0 : 1400 });
      }
    };
    if (ready.current) draw();
    else m.once('twiggy:ready', draw);
    return () => {
      markers.forEach((mk) => mk.remove());
      homePin.current = null;
    };
    // routeKey stands for the route geometry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey, tracking.restaurant?.lat, tracking.destination?.lat, mapGen]);

  // Along the whole route: street details everywhere, plus generated houses in the gaps when real
  // building data could not load. Re-planned as more of the map loads, so a house never sits on a real building.
  useEffect(() => {
    const m = map.current;
    if (!m || !route || route.length < 2) {
      street.current = { ...street.current, version: street.current.version + 1, lots: [], dressing: NO_DRESSING, route: [] };
      return;
    }
    const frame = streetFrame(route[0]![0], route[0]![1]);
    const local = route.map(([lng, lat]) => frame.toLocal(lng, lat));
    let known = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastPlan = 0;
    const plan = () => {
      if (!ready.current) return;
      // Reading building outlines decodes every loaded tile on the main thread (Overture's are
      // dense): only when the street can be seen, and at most every 4 s, so panning stays smooth.
      const now = performance.now();
      if (known && (m.getZoom() < 15 || now - lastPlan < 4000)) {
        clearTimeout(timer);
        if (m.getZoom() >= 15) timer = setTimeout(plan, 4000 - (now - lastPlan));
        return;
      }
      lastPlan = now;
      let occupied: Array<[number, number, number, number]> = [];
      try {
        occupied = mappedBuildings(m, frame.toLocal);
      } catch {
        /* style without building data: plan without it */
      }
      // No generated houses and no generated street props (trees, lamps, parked cars, people): only
      // mapped footprints are drawn. Where data is missing the photo stays as it is. Real street-level
      // detail comes from Google's 3D capture in the street view, when a key is configured.
      const key = `${occupied.length}|${realBuildings.current}`;
      if (key === known) return;
      known = key;
      street.current = {
        ...street.current,
        version: street.current.version + 1,
        lots: [],
        dressing: NO_DRESSING,
        route: local,
        lng0: frame.lng0,
        lat0: frame.lat0,
      };
      m.triggerRepaint();
    };
    const onIdle = () => {
      clearTimeout(timer);
      timer = setTimeout(plan, 300);
    };
    if (ready.current) plan();
    else m.once('twiggy:ready', plan);
    m.on('idle', onIdle);
    return () => {
      clearTimeout(timer);
      m.off('idle', onIdle);
      m.off('twiggy:ready', plan);
    };
    // routeKey stands for the route geometry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey, mapGen]);

  // One animation loop: rider position, heading, wheels, travelled line and follow camera.
  useEffect(() => {
    let raf = 0;
    let cum: number[] = [];
    let profile: number[] = [];
    let cumFor: LngLat[] | undefined;
    let lastLine = 0;
    let wasMoving = false;
    let lastNow = 0;
    let lastKm = 0;
    let homeFor: LngLat[] | undefined;
    let plotDone = '';
    let plotTried = 0;
    let approached = false;
    let lastClock: number | null = null;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const m = map.current;
      if (!m || !ready.current || covered.current) return;
      const t = live.current;
      const r = t.route?.coordinates as LngLat[] | undefined;
      const s = rider.current;
      const target = r && r.length > 1 ? liveProgress(t, offset.current) : null;
      if (target === null || !r) {
        home.current.visible = false;
        if (s.visible) {
          s.visible = false;
          (m.getSource('travelled') as GeoJSONSource | undefined)?.setData(EMPTY_LINE);
          m.triggerRepaint();
        }
        return;
      }
      if (cumFor !== r) {
        cum = cumulativeKm(r);
        profile = timeProfile(r, cum);
        cumFor = r;
      }
      const totalKm = cum.at(-1) ?? 0;
      // The house stands where the road route ends, facing the road, on the side of the customer's pin.
      if (homeFor !== r) {
        homeFor = r;
        const end = r.at(-1)!;
        const hd = headingBetween(along(r, cum, totalKm > 0 ? Math.max(0, (totalKm - 0.025) / totalKm) : 0).point, end);
        let flip = false;
        const d = t.destination;
        if (d) {
          const dx = (d.lng - end[0]) * metresPerDegree(end[1]).lon;
          const dy = (d.lat - end[1]) * metresPerDegree(end[1]).lat;
          // Cross product of the road direction with the pin offset: negative means the pin is on the right.
          if (Math.hypot(dx, dy) > 2) flip = Math.sin((hd * Math.PI) / 180) * dy - Math.cos((hd * Math.PI) / 180) * dx < 0;
        }
        Object.assign(home.current, { lng: end[0], lat: end[1], heading: hd, flip });
      }
      home.current.visible = true;
      // Close in, the 3D house replaces the flat home pin and the rest of the street fades back.
      // The 3D house takes the place of the flat home pin once it is drawn.
      if (homePin.current) {
        const v = m.getZoom() >= PIN_UNTIL_ZOOM ? 'hidden' : 'visible';
        if (homePin.current.style.visibility !== v) homePin.current.style.visibility = v;
      }
      // Real buildings standing on the house's plot are left out (the map's layer and the street
      // detail), so the house never shares space with one. Every other building stays as mapped.
      const hm = home.current;
      const plotKey = `${hm.lng.toFixed(7)},${hm.lat.toFixed(7)},${hm.heading.toFixed(1)},${hm.flip}`;
      if (realBuildings.current === 'on' && plotKey !== plotDone && now - plotTried > 1000 && m.getZoom() >= 14) {
        plotTried = now;
        const ids = buildingsOnPlot(m, housePlot(hm));
        if (ids) {
          plotDone = plotKey;
          excludeBuildings(m, ids);
          city.current.exclude = ids;
        }
      }
      const moving = t.state === 'in_transit' || (t.state === 'arriving' && target < 1);
      // Ease toward the target so reconnects and catch-ups glide instead of jumping.
      s.progress = s.visible && !reducedMotion() ? s.progress + (target - s.progress) * 0.12 : target;
      // Time share → kilometres along the road (slower in bends, smooth pull-away and stop).
      const km = distanceAtProgress(cum, profile, s.progress);
      const frac = (x: number) => (totalKm > 0 ? Math.min(1, Math.max(0, x / totalKm)) : 0);
      const here = along(r, cum, frac(km));
      const look = 0.025; // km either side for a stable heading
      const dir = headingBetween(along(r, cum, frac(km - look)).point, along(r, cum, frac(km + look)).point);
      const dt = lastNow ? Math.min(100, now - lastNow) : 16;
      const prevHeading = s.heading;
      s.heading = s.visible ? angleLerp(s.heading, dir, 0.1) : dir;
      // Speed as a share of the ride's average, from how far the rider moved this frame.
      const avgKmPerMs = t.leg_seconds ? totalKm / (t.leg_seconds * 1000) : 0;
      const inst = avgKmPerMs > 0 && s.visible ? (km - lastKm) / dt / avgKmPerMs : 0;
      const prevSpeed = s.speed;
      s.speed = s.speed + (Math.max(0, inst) - s.speed) * 0.08;
      s.braking = moving && s.speed < prevSpeed - 0.002;
      // Lean into the turn: proportional to turn rate, capped like a real scooter (~18°).
      const turnRate = s.visible ? ((((s.heading - prevHeading) % 360) + 540) % 360 - 180) / dt : 0; // deg per ms
      const targetRoll = moving ? Math.max(-0.32, Math.min(0.32, -turnRate * 9 * Math.min(1.2, s.speed))) : 0;
      s.roll = s.roll + (targetRoll - s.roll) * 0.08;
      s.lng = here.point[0];
      s.lat = here.point[1];
      s.moving = moving;
      s.time = now;
      if (moving && !reducedMotion()) s.wheel -= 0.5 * Math.min(1.4, s.speed);
      s.visible = true;
      lastNow = now;
      lastKm = km;

      if (now - lastLine > 120) {
        lastLine = now;
        (m.getSource('travelled') as GeoJSONSource | undefined)?.setData({ ...EMPTY_LINE, geometry: { type: 'LineString', coordinates: here.travelled } });
      }
      // Chase camera: behind the rider, slowly turning with the road like a navigation app.
      if (moving && !wasMoving && followRef.current) {
        m.flyTo({ center: here.point, zoom: 17, pitch: 55, bearing: s.heading, duration: reducedMotion() ? 0 : 2400, essential: true });
      } else if (moving && followRef.current && !m.isMoving()) {
        m.jumpTo({ center: here.point, bearing: angleLerp(m.getBearing(), s.heading, 0.025) });
      }
      wasMoving = moving;
      // Approach: in the last stretch the camera comes down so the house rises into view.
      if (t.state === 'arriving' && followRef.current && !approached && !reducedMotion()) {
        approached = true;
        m.flyTo({ center: here.point, zoom: 18.7, pitch: 55, bearing: s.heading, duration: 2200, essential: true });
      }

      // At the door: the hand-over runs on the server's clock (tracking.handover), so a refresh or a
      // second device shows the same moment. A delivered order shows the settled scene.
      const there = (t.state === 'at_door' || t.state === 'delivered') && s.progress > 0.995;
      const clock = there ? (handoverClock(t, offset.current) ?? (t.state === 'delivered' ? Infinity : 0)) : null;
      home.current.clock = clock;
      // After the scooter has gone, pull back a little to show the house and the street.
      if (clock !== null && lastClock !== null && lastClock < HANDOVER_SECONDS && clock >= HANDOVER_SECONDS && followRef.current) {
        const h = home.current;
        m.flyTo({ center: [h.lng, h.lat], zoom: 19.4, pitch: 50, bearing: h.heading + (h.flip ? 90 : -90), duration: reducedMotion() ? 0 : 2500, essential: true });
      }
      lastClock = clock;
      if (clock !== null && !arrivedRef.current) {
        arrivedRef.current = true;
        setArrived(true);
        // Arriving now (or mid hand-over): swoop down to the door. An old delivery stays put unless following.
        const live = clock < HANDOVER_SECONDS && !reducedMotion();
        if (live || followRef.current) {
          followRef.current = true;
          setFollow(true);
          doorView(m, live && clock < 3 ? ARRIVAL_CAMERA_MS : 1200);
        }
      }
      keepCameraClear(m, city.current.topAt);
      m.triggerRepaint();
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  /** Close-up looking from the road at the house, the rider at the gate in the foreground. */
  function doorView(m: MLMap, duration: number) {
    const h = home.current;
    const towardHouse = h.heading + (h.flip ? 90 : -90);
    // Centred near the front steps (about 7 m in from the scooter), seen from 30° to the side the
    // door does not swing to, so the rider and the customer stand side by side, not one behind the other.
    const centre = offsetMetres([h.lng, h.lat], towardHouse, 5.5);
    m.flyTo({ center: centre, zoom: DOOR_VIEW_ZOOM, pitch: 58, bearing: towardHouse + 30, duration: reducedMotion() ? 0 : duration, essential: true });
  }

  useEffect(() => {
    satelliteRef.current = satellite;
    try {
      localStorage.setItem(SATELLITE_KEY, satellite ? 'on' : 'off');
    } catch {
      /* storage blocked */
    }
    const m = map.current;
    if (m && ready.current) {
      try {
        applyBasemap(m, satellite);
      } catch {
        /* style not ready */
      }
    }
  }, [satellite, mapGen]);

  const recentre = () => {
    followRef.current = true;
    setFollow(true);
    const m = map.current;
    const s = rider.current;
    if (m && arrivedRef.current) doorView(m, 1200);
    else if (m && s.visible) m.flyTo({ center: [s.lng, s.lat], zoom: 17, pitch: 55, bearing: s.heading, duration: reducedMotion() ? 0 : 1200, essential: true });
  };
  /** Reset: the whole route from above. Following stops until "Follow rider" / "View the door". */
  const overview = () => {
    const m = map.current;
    const pts: LngLat[] = route?.length ? route : [tracking.restaurant, tracking.destination].filter(Boolean).map((p) => [p!.lng, p!.lat] as LngLat);
    if (!m || pts.length < 2) return;
    followRef.current = false;
    setFollow(false);
    const b = pts.reduce((acc, p) => acc.extend(p), new maplibregl.LngLatBounds(pts[0], pts[0]));
    m.fitBounds(b, { padding: { top: 70, bottom: 70, left: 60, right: 60 }, pitch: 45, bearing: -12, maxZoom: 16, duration: reducedMotion() ? 0 : 1200 });
  };
  const moving = tracking.state === 'in_transit' || tracking.state === 'arriving';
  // The rider is on the road or at the door: the street view's moment.
  const streetMoment = !!tracking.route && !handoverOver && (moving || arrived || tracking.state === 'at_door' || tracking.state === 'at_restaurant' || tracking.state === 'delivered');
  // Customers: the 3D simulation plays by itself from the moment the delivery starts (pickup, ride,
  // door), with no way to leave it by mistake. The admin can switch views.
  const streetView = !streetUnavailable && !webglError && (admin ? viewChoice === 'street' || (viewChoice === 'auto' && streetMoment) : streetMoment);
  // Delivery confirmed and the hand-over over: back to the automatic choice, i.e. the completed overview.
  useEffect(() => {
    if (handoverOver) setViewChoice('auto');
  }, [handoverOver]);
  /** 'Route overview' from the street view: the map's whole-route view, kept until the user picks 3D again. */
  const closeStreet = () => {
    setViewChoice('overview');
    overview();
  };

  // Transitions. Into the street view: the map swoops down behind the rider while the 3D scene gets
  // ready (it fades in over the map), so the view never jumps. Back out once the hand-over is over:
  // the whole route, with the delivery confirmed.
  const wasStreet = useRef(false);
  useEffect(() => {
    const m = map.current;
    const was = wasStreet.current;
    wasStreet.current = streetView;
    if (!m || !ready.current || was === streetView) return;
    if (streetView) {
      const r = rider.current;
      if (!r.visible) return;
      m.flyTo({ center: [r.lng, r.lat], zoom: 18, pitch: 72, bearing: r.heading, duration: reducedMotion() ? 0 : 2600, essential: true });
    } else if (handoverOver) overview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streetView, handoverOver]);

  // Screen-reader summary of the delivery (the map itself is a picture).
  const srSummary = `${tracking.restaurant ? `From ${tracking.restaurant.name}` : 'From the restaurant'} to your address${tracking.route ? `, ${tracking.route.distance_km.toFixed(1)} km by road` : ''}.${moving && tracking.remaining_distance_km != null ? ` Rider ${tracking.remaining_distance_km.toFixed(1)} km away` : ''}${moving && tracking.eta_minutes != null ? `, about ${tracking.eta_minutes} min.` : ''}`;
  if (webglError) {
    return <RouteSketch tracking={tracking} note="This device cannot draw the interactive map (WebGL unavailable): simplified route overview." />;
  }
  return (
    <div className="relative size-full">
      <div ref={box} className="size-full" aria-label="Delivery map" role="region" aria-describedby="delivery-map-summary" />
      <p id="delivery-map-summary" className="sr-only">{srSummary}</p>
      {mapFailed && (
        <div className="absolute inset-0 z-10">
          <RouteSketch tracking={tracking} note="The map could not load (map service unavailable): simplified route overview. It switches back when the map loads." />
        </div>
      )}
      {streetView && (
        <StreetBoundary onClose={closeStreet} onRetry={() => setSceneKey((k) => k + 1)}>
        <Suspense fallback={<div className="pointer-events-none absolute inset-x-0 top-14 z-20 flex justify-center" role="status"><span className="rounded-full bg-surface/95 px-3 py-1.5 text-xs text-ink-soft shadow ring-1 ring-line">Preparing the 3D street view…</span></div>}>
          <StreetScene tracking={tracking} customerKind={customerKind ?? 'neutral'} admin={admin} onClose={closeStreet} onUnavailable={() => setStreetUnavailable(true)} onCoverChange={(c) => {
            covered.current = c;
            if (!c) map.current?.triggerRepaint();
          }} />
        </Suspense>
        </StreetBoundary>
      )}
      {admin && tracking.route && !streetView && !streetUnavailable && !mapFailed && (
        <button
          type="button"
          onClick={() => setViewChoice(streetMoment ? 'auto' : 'street')}
          className="absolute right-3 top-3 z-10 inline-flex min-h-9 items-center gap-1.5 rounded-full bg-surface px-3 py-1.5 text-xs font-medium text-ink shadow-lg ring-1 ring-line hover:bg-subtle pointer-coarse:min-h-11"
        >
          <Box className="size-3.5" aria-hidden="true" />{streetMoment ? 'Follow rider in 3D' : 'Street view (3D)'}
        </button>
      )}
      {streetUnavailable && streetMoment && (
        <p className="pointer-events-none absolute right-3 top-3 z-10 max-w-[55%] rounded-md bg-surface/95 px-2.5 py-1.5 text-[11px] text-ink-soft shadow" role="note">
          3D street view isn't available on this device; following the rider on the map.
        </p>
      )}
      {(moving || arrived) && !follow && (
        <button
          type="button"
          onClick={recentre}
          className="absolute right-3 bottom-10 inline-flex min-h-9 sm:bottom-16 items-center gap-1.5 rounded-full bg-surface px-3 py-1.5 text-xs font-medium text-ink shadow-lg ring-1 ring-line hover:bg-subtle pointer-coarse:min-h-11"
        >
          <LocateFixed className="size-3.5" />{arrived ? 'View the door' : 'Follow rider'}
        </button>
      )}
      {admin && <div className="absolute right-36 bottom-10 left-3 flex flex-wrap items-center gap-1.5 sm:bottom-16">
        <details className="relative">
          <summary className="inline-flex min-h-9 cursor-pointer list-none items-center gap-1.5 rounded-full bg-surface/95 px-3 py-1.5 text-xs font-medium text-ink shadow ring-1 ring-line hover:bg-subtle pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
            <Info className="size-3.5" aria-hidden="true" />What's real?
          </summary>
          <div className="absolute bottom-full left-0 mb-2 w-72 space-y-1.5 rounded-xl bg-surface/95 p-3 text-xs text-ink-soft shadow-lg ring-1 ring-line">
            <p><span className="font-medium text-ink">Real:</span> {satellite ? 'satellite imagery (Esri World Imagery), ' : ''}streets (OpenStreetMap), building outlines (Overture Maps), the road route and your delivery pin.</p>
            <p><span className="font-medium text-ink">Simulated:</span> the rider's position and timing, building heights and façade details where none are mapped, the delivery partner and customer, and your house model at the door.</p>
            <p><span className="font-medium text-ink">Street view:</span> real street layout and building outlines; traffic, people, façades and trees are simulated.</p>
          </div>
        </details>
        <button
          type="button"
          onClick={() => {
            if (streetView) setViewChoice('overview');
            overview();
          }}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-surface/95 px-3 py-1.5 text-xs font-medium text-ink shadow ring-1 ring-line hover:bg-subtle pointer-coarse:min-h-11"
        >
          <Maximize2 className="size-3.5" aria-hidden="true" />Overview
        </button>
        <button
          type="button"
          onClick={() => setSatellite((v) => !v)}
          aria-pressed={satellite}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-surface/95 px-3 py-1.5 text-xs font-medium text-ink shadow ring-1 ring-line hover:bg-subtle pointer-coarse:min-h-11"
        >
          <Layers className="size-3.5" />{satellite ? 'Map view' : 'Satellite'}
        </button>
      </div>}
    </div>
  );
}

/** Map before any order exists: the saved delivery pin, or just the city when no pin is saved. */
export function LocationMap({ lat, lng, pinned }: { lat: number; lng: number; pinned: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!box.current) return;
    let cancelled = false;
    let created: MLMap | null = null;
    void loadStyle().then((style) => {
    if (cancelled || !box.current) return;
    let m: MLMap;
    try {
      m = new maplibregl.Map({
        container: box.current,
        style,
        center: [lng, lat],
        zoom: pinned ? 15 : 11.5,
        pitch: pinned ? 50 : 30,
        attributionControl: { compact: true },
        cooperativeGestures: window.matchMedia('(pointer: coarse)').matches,
      });
      quietMissingImages(m);
    } catch {
      return;
    }
    m.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
    if (pinned) new maplibregl.Marker({ element: pin('home', 'Your delivery location') }).setLngLat([lng, lat]).addTo(m);
    created = m;
    });
    return () => {
      cancelled = true;
      if (created) teardown(created);
    };
  }, [lat, lng, pinned]);
  return <div ref={box} className="size-full" aria-label="Delivery location map" role="region" />;
}
