import { useEffect, useRef, useState } from 'react';
import maplibregl, { type CustomLayerInterface, type GeoJSONSource, type Map as MLMap, type Marker, type StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import * as THREE from 'three';
import { House, Layers, LocateFixed } from 'lucide-react';
import type { Tracking } from '../lib/types';
import { along, cumulativeKm, distanceAtProgress, headingBetween, liveProgress, timeProfile, type LngLat } from '../lib/route';
import { useProfile } from '../lib/queries';
import { loadReceiverChoice, resolveReceiver, saveReceiverChoice, type ReceiverChoice, type ReceiverKind } from '../lib/receiver';
import { buildRider } from './riderModel';
import { buildHome } from './homeModel';

/**
 * Satellite imagery (Esri World Imagery, attribution shown on the map). The OpenStreetMap roads and
 * labels stay on top, faded, so the real streets read on the photo. Override with VITE_SATELLITE_TILES.
 */
const SATELLITE_TILES = (import.meta.env.VITE_SATELLITE_TILES as string | undefined) || 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const SATELLITE_KEY = 'twiggy:map:satellite';
const OWN_LAYERS = new Set(['satellite', 'route-casing', 'route', 'travelled', 'rider-3d']);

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
    m.addLayer({ id: 'satellite', type: 'raster', source: 'satellite', paint: { 'raster-contrast': 0.06, 'raster-saturation': 0.05, 'raster-fade-duration': 200 } }, firstDrawn);
  }
  m.setLayoutProperty('satellite', 'visibility', satellite ? 'visible' : 'none');
  const memo = ((m as unknown as { __twiggyBase?: Record<string, unknown> }).__twiggyBase ??= {});
  for (const l of layers) {
    if (OWN_LAYERS.has(l.id)) continue;
    const sourceLayer = (l as { 'source-layer'?: string })['source-layer'];
    if (l.type === 'background' || l.type === 'fill' || l.type === 'fill-extrusion') {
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
  return [p[0] + (metres * Math.sin(b)) / (111_320 * Math.cos((p[1] * Math.PI) / 180)), p[1] + (metres * Math.cos(b)) / 110_540];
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
const SCREEN_PX = 64; // the scooter stays about this long on screen at any zoom
/** Exaggeration of model size over real size at this zoom (1 = true scale). Shared by rider and house. */
const exaggeration = (lat: number, zoom: number) => {
  const metresPerPixel = (40_075_016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);
  return Math.min(700, Math.max(1, (metresPerPixel * SCREEN_PX) / LENGTH_M));
};
/** The 3D house is drawn only when zoomed in close (about zoom 18.5+); further out the home pin shows. */
const HOUSE_MAX_EXAGGERATION = 7;
/** Exaggeration for the close-up at the door: rider and house both readable, the house about 20 m across. */
const DOOR_VIEW_EXAGGERATION = 2.6;
const zoomForExaggeration = (lat: number, e: number) => Math.log2((40_075_016.686 * Math.cos((lat * Math.PI) / 180) * SCREEN_PX) / (512 * LENGTH_M * e));

interface HomeState {
  visible: boolean;
  lng: number;
  lat: number;
  heading: number; // degrees; the house faces the road from the rider's left
  flip: boolean; // true when the customer's pin is on the rider's right
  elapsed: number | null; // seconds since the rider stopped at the gate
  kind: ReceiverKind;
  seed: string;
  name: string;
}

function addLights(scene: THREE.Scene) {
  scene.add(new THREE.HemisphereLight(0xffffff, 0x5a6355, 2.0));
  scene.add(new THREE.AmbientLight(0xffffff, 0.35));
  const sun = new THREE.DirectionalLight(0xfff6e5, 2.4);
  sun.position.set(-4, 9, -3);
  scene.add(sun);
  const rim = new THREE.DirectionalLight(0xcfe3ff, 0.8);
  rim.position.set(4, 3, 6);
  scene.add(rim);
}

function riderLayer(state: { current: RiderState }, home: { current: HomeState }): CustomLayerInterface {
  let renderer: THREE.WebGLRenderer | null = null;
  let map: MLMap | null = null;
  const scene = new THREE.Scene();
  const camera = new THREE.Camera();
  const model = buildRider();
  scene.add(model.root);
  addLights(scene);
  const homeScene = new THREE.Scene();
  const house = buildHome();
  homeScene.add(house.root);
  addLights(homeScene);
  let builtKind = '';
  let builtName = '';
  const rotX = new THREE.Matrix4().makeRotationX(Math.PI / 2);

  const drawHome = (mainMatrix: THREE.Matrix4) => {
    const h = home.current;
    if (!renderer || !map || !h.visible) return;
    const e = exaggeration(h.lat, map.getZoom());
    if (e > HOUSE_MAX_EXAGGERATION) return;
    if (builtKind !== `${h.kind}|${h.seed}`) {
      builtKind = `${h.kind}|${h.seed}`;
      house.setReceiver(h.kind, h.seed);
    }
    if (builtName !== h.name) {
      builtName = h.name;
      house.setName(h.name);
    }
    house.update(h.elapsed, h.flip);
    const mc = maplibregl.MercatorCoordinate.fromLngLat([h.lng, h.lat], 0);
    const k = mc.meterInMercatorCoordinateUnits() * e;
    const world = new THREE.Matrix4()
      .makeTranslation(mc.x, mc.y, mc.z)
      .scale(new THREE.Vector3(k, -k, k))
      .multiply(rotX)
      .multiply(new THREE.Matrix4().makeRotationY((-(h.heading + (h.flip ? 180 : 0)) * Math.PI) / 180));
    camera.projectionMatrix = mainMatrix.clone().multiply(world);
    renderer.resetState();
    renderer.render(homeScene, camera);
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
    },
    render(_gl, args) {
      const s = state.current;
      if (!renderer || !map) return;
      const mainMatrix = new THREE.Matrix4().fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]);
      drawHome(mainMatrix);
      if (!s.visible) return;
      const mc = maplibregl.MercatorCoordinate.fromLngLat([s.lng, s.lat], 0);
      const k = mc.meterInMercatorCoordinateUnits() * exaggeration(s.lat, map.getZoom());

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
        .multiply(new THREE.Matrix4().makeRotationY((-s.heading * Math.PI) / 180));
      camera.projectionMatrix = mainMatrix.multiply(world);
      renderer.resetState();
      renderer.render(scene, camera);
    },
    onRemove() {
      model.dispose();
      house.dispose();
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
export function DeliveryMap({ tracking }: { tracking: Tracking }) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<MLMap | null>(null);
  const ready = useRef(false);
  const live = useRef(tracking);
  const offset = useRef(0);
  const rider = useRef<RiderState>({ visible: false, moving: false, lng: 0, lat: 0, heading: 0, progress: 0, wheel: 0, time: 0, roll: 0, speed: 0, braking: false });
  const followRef = useRef(true);
  const [follow, setFollow] = useState(true);
  const [webglError, setWebglError] = useState(false);
  const [mapGen, setMapGen] = useState(0); // bumps when a map instance is created, so data effects re-run
  const [satellite, setSatellite] = useState(loadSatellitePref);
  const satelliteRef = useRef(satellite);
  const [receiverChoice, setReceiverChoice] = useState<ReceiverChoice>(loadReceiverChoice);
  const profileName = useProfile().data?.name ?? null;
  const firstName = (profileName ?? '').trim().split(/\s+/)[0] ?? '';
  const home = useRef<HomeState>({ visible: false, lng: 0, lat: 0, heading: 0, flip: false, elapsed: null, kind: 'neutral', seed: '', name: '' });
  home.current.kind = resolveReceiver(receiverChoice, profileName);
  home.current.seed = profileName ?? '';
  home.current.name = firstName ? firstName[0]!.toUpperCase() + firstName.slice(1) : 'Home';
  const homePin = useRef<HTMLElement | null>(null);
  const arrivedAt = useRef<number | null>(null); // performance.now() when the rider stopped at the gate
  const [arrived, setArrived] = useState(false);

  const route = tracking.route?.coordinates as LngLat[] | undefined;
  const routeKey = route ? `${route.length}:${route[0]?.join()}:${route.at(-1)?.join()}` : 'none';

  useEffect(() => {
    live.current = tracking;
  }, [tracking]);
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
        maxPitch: 70,
        attributionControl: { compact: true },
        cooperativeGestures: window.matchMedia('(pointer: coarse)').matches,
      });
      quietMissingImages(m);
    } catch {
      setWebglError(true);
      return;
    }
    m.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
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
      m.addSource('route', { type: 'geojson', data: EMPTY_LINE });
      m.addSource('travelled', { type: 'geojson', data: EMPTY_LINE });
      m.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 11, 'line-opacity': 0.95 } });
      m.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': SAGE, 'line-width': 6, 'line-dasharray': [1.2, 1.2] } });
      m.addLayer({ id: 'travelled', type: 'line', source: 'travelled', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': FOREST, 'line-width': 7 } });
      try {
        m.addLayer(riderLayer(rider, home));
      } catch {
        setWebglError(true);
      }
      ready.current = true;
      m.fire('twiggy:ready');
    });
    // Too many maps or a GPU reset can drop the context: rebuild instead of showing a blank box.
    m.on('webglcontextlost', () => {
      if (cancelled) return;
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
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const m = map.current;
      if (!m || !ready.current) return;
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
          const dx = (d.lng - end[0]) * 111_320 * Math.cos((end[1] * Math.PI) / 180);
          const dy = (d.lat - end[1]) * 110_540;
          // Cross product of the road direction with the pin offset: negative means the pin is on the right.
          if (Math.hypot(dx, dy) > 2) flip = Math.sin((hd * Math.PI) / 180) * dy - Math.cos((hd * Math.PI) / 180) * dx < 0;
        }
        Object.assign(home.current, { lng: end[0], lat: end[1], heading: hd, flip });
      }
      home.current.visible = true;
      // Close in, the 3D house replaces the flat home pin.
      if (homePin.current) {
        const v = exaggeration(home.current.lat, m.getZoom()) > HOUSE_MAX_EXAGGERATION ? 'visible' : 'hidden';
        if (homePin.current.style.visibility !== v) homePin.current.style.visibility = v;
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
        m.flyTo({ center: here.point, zoom: 17, pitch: 62, bearing: s.heading, duration: reducedMotion() ? 0 : 2400, essential: true });
      } else if (moving && followRef.current && !m.isMoving()) {
        m.jumpTo({ center: here.point, bearing: angleLerp(m.getBearing(), s.heading, 0.025) });
      }
      wasMoving = moving;

      // At the gate: the door opens and someone walks out for the order. A fresh arrival plays in
      // real time (joining part-way if the page opened late); an old delivery shows the settled scene.
      const atDoor = (t.state === 'delivered' || (t.state === 'arriving' && target >= 1)) && s.progress > 0.995;
      if (atDoor && arrivedAt.current === null) {
        const deliveredMs = t.delivered_at ? Date.parse(t.delivered_at) : NaN;
        const age = Number.isFinite(deliveredMs) ? Date.now() + offset.current - deliveredMs : 0;
        arrivedAt.current = age > 90_000 || reducedMotion() ? -Infinity : now - Math.max(0, age);
        setArrived(true);
        if (followRef.current) doorView(m, 2600);
      }
      home.current.elapsed = arrivedAt.current === null ? null : (now - arrivedAt.current) / 1000;
      m.triggerRepaint();
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  /** Close-up looking from the road at the house, the rider at the gate in the foreground. */
  function doorView(m: MLMap, duration: number) {
    const h = home.current;
    const towardHouse = h.heading + (h.flip ? 90 : -90);
    const centre = offsetMetres([h.lng, h.lat], towardHouse, 5.5 * DOOR_VIEW_EXAGGERATION);
    m.flyTo({ center: centre, zoom: zoomForExaggeration(h.lat, DOOR_VIEW_EXAGGERATION), pitch: 58, bearing: towardHouse, duration: reducedMotion() ? 0 : duration, essential: true });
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
    if (m && arrivedAt.current !== null) doorView(m, 1200);
    else if (m && s.visible) m.flyTo({ center: [s.lng, s.lat], zoom: 17, pitch: 62, bearing: s.heading, duration: reducedMotion() ? 0 : 1200, essential: true });
  };
  const moving = tracking.state === 'in_transit' || tracking.state === 'arriving';

  if (webglError) {
    return <div className="grid size-full place-items-center p-6 text-center text-sm text-muted">This device cannot draw the map (WebGL is unavailable). Order status and arrival time are still live.</div>;
  }
  return (
    <div className="relative size-full">
      <div ref={box} className="size-full" aria-label="Delivery map" role="region" />
      {(moving || arrived) && !follow && (
        <button
          type="button"
          onClick={recentre}
          className="absolute right-3 bottom-10 inline-flex items-center gap-1.5 rounded-full bg-surface px-3 py-1.5 text-xs font-medium text-ink shadow-lg ring-1 ring-line hover:bg-subtle"
        >
          <LocateFixed className="size-3.5" />{arrived ? 'View the door' : 'Follow rider'}
        </button>
      )}
      <div className="absolute bottom-3 left-3 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => setSatellite((v) => !v)}
          aria-pressed={satellite}
          className="inline-flex items-center gap-1.5 rounded-full bg-surface/95 px-3 py-1.5 text-xs font-medium text-ink shadow ring-1 ring-line hover:bg-subtle"
        >
          <Layers className="size-3.5" />{satellite ? 'Map view' : 'Satellite'}
        </button>
        <label className="inline-flex items-center gap-1.5 rounded-full bg-surface/95 py-1 pr-2 pl-3 text-xs text-ink shadow ring-1 ring-line" title="Who comes out to take the order. Auto goes by your first name, otherwise a neutral figure.">
          <House className="size-3.5" aria-hidden="true" />
          <span className="hidden sm:inline">At the door</span>
          <select
            value={receiverChoice}
            onChange={(e) => {
              const c = e.target.value as ReceiverChoice;
              setReceiverChoice(c);
              saveReceiverChoice(c);
            }}
            aria-label="Who comes out to take the order"
            className="cursor-pointer rounded bg-transparent py-0.5 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            <option value="auto">Auto</option>
            <option value="man">Man</option>
            <option value="woman">Woman</option>
          </select>
        </label>
      </div>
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
