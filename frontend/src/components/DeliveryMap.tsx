import { useEffect, useRef, useState } from 'react';
import maplibregl, { type CustomLayerInterface, type GeoJSONSource, type Map as MLMap, type Marker } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import * as THREE from 'three';
import { LocateFixed } from 'lucide-react';
import type { Tracking } from '../lib/types';
import { along, cumulativeKm, headingBetween, liveProgress, type LngLat } from '../lib/route';

/** Vector tiles from OpenFreeMap (OpenStreetMap data, no key), with 3D buildings. Override with VITE_MAP_STYLE_URL. */
const STYLE_URL = (import.meta.env.VITE_MAP_STYLE_URL as string | undefined) || 'https://tiles.openfreemap.org/styles/liberty';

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
/* Three.js rider: a low-poly delivery scooter drawn into MapLibre's own WebGL context.         */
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
}

/** Built facing −Z (north after the map transform), Y up, in metres. */
function buildScooter() {
  const g = new THREE.Group();
  const mat = (color: string, roughness = 0.55, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) =>
    new THREE.MeshStandardMaterial({ color, roughness, metalness: 0.15, side: THREE.DoubleSide, ...extra });
  const forest = mat(FOREST);
  const cream = mat('#F6F7F1', 0.4);
  const amber = mat('#F2A93B', 0.45);
  const dark = mat('#1E2420', 0.85);
  const add = (geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, parent: THREE.Object3D = g) => {
    const mesh = new THREE.Mesh(geo, m);
    mesh.position.set(x, y, z);
    mesh.rotation.set(rx, ry, rz);
    parent.add(mesh);
    return mesh;
  };

  // Soft contact shadow and a pulsing ring so the rider reads at any zoom.
  add(new THREE.CircleGeometry(0.75, 32), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false }), 0, 0.02, 0, -Math.PI / 2);
  const ring = add(new THREE.RingGeometry(0.95, 1.12, 48), new THREE.MeshBasicMaterial({ color: FOREST, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false }), 0, 0.03, 0, -Math.PI / 2);

  // Frame and body.
  add(new THREE.BoxGeometry(0.42, 0.16, 1.15), forest, 0, 0.42, 0.05);
  add(new THREE.BoxGeometry(0.48, 0.4, 0.6), forest, 0, 0.64, 0.36);
  add(new THREE.BoxGeometry(0.4, 0.08, 0.55), dark, 0, 0.88, 0.3);
  add(new THREE.BoxGeometry(0.38, 0.72, 0.14), forest, 0, 0.76, -0.5, -0.28);
  add(new THREE.CylinderGeometry(0.03, 0.03, 0.72, 8), dark, 0, 1.14, -0.62, 0, 0, Math.PI / 2);
  add(new THREE.SphereGeometry(0.085, 14, 10), mat('#FFF4C2', 0.2, { emissive: new THREE.Color('#FFE58A'), emissiveIntensity: 0.9 }), 0, 0.96, -0.64);
  // Delivery box.
  add(new THREE.BoxGeometry(0.64, 0.56, 0.56), amber, 0, 1.22, 0.58);
  add(new THREE.BoxGeometry(0.66, 0.09, 0.58), cream, 0, 1.24, 0.58);
  // Rider.
  add(new THREE.CapsuleGeometry(0.2, 0.42, 4, 12), forest, 0, 1.3, 0.06, -0.28);
  add(new THREE.CapsuleGeometry(0.055, 0.42, 4, 8), forest, 0.2, 1.3, -0.33, -1.05);
  add(new THREE.CapsuleGeometry(0.055, 0.42, 4, 8), forest, -0.2, 1.3, -0.33, -1.05);
  add(new THREE.SphereGeometry(0.2, 20, 14), cream, 0, 1.8, -0.1);
  add(new THREE.BoxGeometry(0.3, 0.09, 0.08), dark, 0, 1.78, -0.29);
  // Wheels with a light spoke so spinning is visible.
  const wheels = [-0.62, 0.56].map((z) => {
    const w = add(new THREE.CylinderGeometry(0.27, 0.27, 0.14, 24), dark, 0, 0.27, z, 0, 0, Math.PI / 2);
    add(new THREE.BoxGeometry(0.4, 0.06, 0.16), cream, 0, 0, 0, 0, 0, 0, w);
    return w;
  });
  return { group: g, wheels, ring };
}

const LENGTH_M = 1.8;
const SCREEN_PX = 56; // the scooter stays about this long on screen at any zoom

function riderLayer(state: { current: RiderState }): CustomLayerInterface {
  let renderer: THREE.WebGLRenderer | null = null;
  let map: MLMap | null = null;
  const scene = new THREE.Scene();
  const camera = new THREE.Camera();
  const { group, wheels, ring } = buildScooter();
  scene.add(group);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x55604f, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(3, 8, -4);
  scene.add(sun);
  const rotX = new THREE.Matrix4().makeRotationX(Math.PI / 2);

  return {
    id: 'rider-3d',
    type: 'custom',
    renderingMode: '3d',
    onAdd(m, gl) {
      map = m;
      renderer = new THREE.WebGLRenderer({ canvas: m.getCanvas(), context: gl, antialias: true });
      renderer.autoClear = false;
    },
    render(_gl, args) {
      const s = state.current;
      if (!renderer || !map || !s.visible) return;
      const mc = maplibregl.MercatorCoordinate.fromLngLat([s.lng, s.lat], 0);
      const metresPerPixel = (40_075_016.686 * Math.cos((s.lat * Math.PI) / 180)) / (512 * 2 ** map.getZoom());
      const k = mc.meterInMercatorCoordinateUnits() * Math.min(600, Math.max(1, (metresPerPixel * SCREEN_PX) / LENGTH_M));
      for (const w of wheels) w.rotation.x = s.wheel;
      const pulse = s.moving ? (s.time / 1400) % 1 : 0.35;
      ring.scale.setScalar(0.7 + pulse * 0.9);
      (ring.material as THREE.MeshBasicMaterial).opacity = 0.55 * (1 - pulse);
      const model = new THREE.Matrix4()
        .makeTranslation(mc.x, mc.y, mc.z)
        .scale(new THREE.Vector3(k, -k, k))
        .multiply(rotX)
        .multiply(new THREE.Matrix4().makeRotationY((-s.heading * Math.PI) / 180));
      camera.projectionMatrix = new THREE.Matrix4().fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]).multiply(model);
      renderer.resetState();
      renderer.render(scene, camera);
    },
    onRemove() {
      renderer?.dispose();
      renderer = null;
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
  const rider = useRef<RiderState>({ visible: false, moving: false, lng: 0, lat: 0, heading: 0, progress: 0, wheel: 0, time: 0 });
  const followRef = useRef(true);
  const [follow, setFollow] = useState(true);
  const [webglError, setWebglError] = useState(false);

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

  // Create the map once.
  useEffect(() => {
    if (!box.current || map.current) return;
    const centre = tracking.restaurant ?? tracking.destination;
    let m: MLMap;
    try {
      m = new maplibregl.Map({
        container: box.current,
        style: STYLE_URL,
        center: centre ? [centre.lng, centre.lat] : [77.5946, 12.9716],
        zoom: 13.5,
        pitch: 50,
        maxPitch: 70,
        attributionControl: { compact: true },
        cooperativeGestures: window.matchMedia('(pointer: coarse)').matches,
      });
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
      m.addSource('route', { type: 'geojson', data: EMPTY_LINE });
      m.addSource('travelled', { type: 'geojson', data: EMPTY_LINE });
      m.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 11, 'line-opacity': 0.95 } });
      m.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': SAGE, 'line-width': 6, 'line-dasharray': [1.2, 1.2] } });
      m.addLayer({ id: 'travelled', type: 'line', source: 'travelled', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': FOREST, 'line-width': 7 } });
      try {
        m.addLayer(riderLayer(rider));
      } catch {
        setWebglError(true);
      }
      ready.current = true;
      m.fire('twiggy:ready');
    });
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
      ready.current = false;
    };
    // The map is created once per mount; data updates are handled by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Route line, restaurant and destination pins, opening camera.
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const markers: Marker[] = [];
    const draw = () => {
      (m.getSource('route') as GeoJSONSource | undefined)?.setData({ ...EMPTY_LINE, geometry: { type: 'LineString', coordinates: route ?? [] } });
      if (tracking.restaurant) markers.push(new maplibregl.Marker({ element: pin('restaurant', `Restaurant: ${tracking.restaurant.name}`) }).setLngLat([tracking.restaurant.lng, tracking.restaurant.lat]).addTo(m));
      if (tracking.destination) markers.push(new maplibregl.Marker({ element: pin('home', 'Your delivery location') }).setLngLat([tracking.destination.lng, tracking.destination.lat]).addTo(m));
      const pts: LngLat[] = route?.length ? route : [tracking.restaurant, tracking.destination].filter(Boolean).map((p) => [p!.lng, p!.lat] as LngLat);
      const moving = live.current.state === 'in_transit' || live.current.state === 'arriving';
      if (pts.length >= 2 && !(moving && followRef.current)) {
        const b = pts.reduce((acc, p) => acc.extend(p), new maplibregl.LngLatBounds(pts[0], pts[0]));
        m.fitBounds(b, { padding: { top: 70, bottom: 70, left: 60, right: 60 }, pitch: 45, bearing: -12, maxZoom: 15.5, duration: reducedMotion() ? 0 : 1400 });
      }
    };
    if (ready.current) draw();
    else m.once('twiggy:ready', draw);
    return () => markers.forEach((mk) => mk.remove());
    // routeKey stands for the route geometry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey, tracking.restaurant?.lat, tracking.destination?.lat]);

  // One animation loop: rider position, heading, wheels, travelled line and follow camera.
  useEffect(() => {
    let raf = 0;
    let cum: number[] | null = null;
    let cumFor: LngLat[] | undefined;
    let lastLine = 0;
    let wasMoving = false;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const m = map.current;
      if (!m || !ready.current) return;
      const t = live.current;
      const r = t.route?.coordinates as LngLat[] | undefined;
      const s = rider.current;
      const target = r && r.length > 1 ? liveProgress(t, offset.current) : null;
      if (target === null || !r) {
        if (s.visible) {
          s.visible = false;
          (m.getSource('travelled') as GeoJSONSource | undefined)?.setData(EMPTY_LINE);
          m.triggerRepaint();
        }
        return;
      }
      if (cumFor !== r) {
        cum = cumulativeKm(r);
        cumFor = r;
      }
      const moving = t.state === 'in_transit' || (t.state === 'arriving' && target < 1);
      // Ease toward the target so reconnects and catch-ups glide instead of jumping.
      s.progress = s.visible && !reducedMotion() ? s.progress + (target - s.progress) * 0.12 : target;
      const here = along(r, cum!, s.progress);
      const ahead = along(r, cum!, Math.min(1, s.progress + 0.006));
      const behind = along(r, cum!, Math.max(0, s.progress - 0.006));
      const dir = headingBetween(behind.point, ahead.point);
      s.heading = s.visible ? angleLerp(s.heading, dir, 0.12) : dir;
      s.lng = here.point[0];
      s.lat = here.point[1];
      s.moving = moving;
      s.time = now;
      if (moving && !reducedMotion()) s.wheel -= 0.35;
      s.visible = true;

      if (now - lastLine > 120) {
        lastLine = now;
        (m.getSource('travelled') as GeoJSONSource | undefined)?.setData({ ...EMPTY_LINE, geometry: { type: 'LineString', coordinates: here.travelled } });
      }
      if (moving && !wasMoving && followRef.current) {
        m.flyTo({ center: here.point, zoom: 16, pitch: 60, bearing: m.getBearing(), duration: reducedMotion() ? 0 : 2200, essential: true });
      } else if (moving && followRef.current && !m.isMoving()) {
        m.jumpTo({ center: here.point });
      }
      wasMoving = moving;
      m.triggerRepaint();
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  const recentre = () => {
    followRef.current = true;
    setFollow(true);
    const m = map.current;
    const s = rider.current;
    if (m && s.visible) m.flyTo({ center: [s.lng, s.lat], zoom: 16, pitch: 60, duration: reducedMotion() ? 0 : 1200, essential: true });
  };
  const moving = tracking.state === 'in_transit' || tracking.state === 'arriving';

  if (webglError) {
    return <div className="grid size-full place-items-center p-6 text-center text-sm text-muted">This device cannot draw the map (WebGL is unavailable). Order status and arrival time are still live.</div>;
  }
  return (
    <div className="relative size-full">
      <div ref={box} className="size-full" aria-label="Delivery map" role="region" />
      {moving && !follow && (
        <button
          type="button"
          onClick={recentre}
          className="absolute right-3 bottom-10 inline-flex items-center gap-1.5 rounded-full bg-surface px-3 py-1.5 text-xs font-medium text-ink shadow-lg ring-1 ring-line hover:bg-subtle"
        >
          <LocateFixed className="size-3.5" />Follow rider
        </button>
      )}
    </div>
  );
}

/** Map before any order exists: the saved delivery pin, or just the city when no pin is saved. */
export function LocationMap({ lat, lng, pinned }: { lat: number; lng: number; pinned: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!box.current) return;
    let m: MLMap;
    try {
      m = new maplibregl.Map({
        container: box.current,
        style: STYLE_URL,
        center: [lng, lat],
        zoom: pinned ? 15 : 11.5,
        pitch: pinned ? 50 : 30,
        attributionControl: { compact: true },
        cooperativeGestures: window.matchMedia('(pointer: coarse)').matches,
      });
    } catch {
      return;
    }
    m.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
    if (pinned) new maplibregl.Marker({ element: pin('home', 'Your delivery location') }).setLngLat([lng, lat]).addTo(m);
    return () => m.remove();
  }, [lat, lng, pinned]);
  return <div ref={box} className="size-full" aria-label="Delivery location map" role="region" />;
}
