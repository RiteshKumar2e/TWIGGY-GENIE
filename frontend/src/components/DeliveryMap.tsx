import { useEffect, useRef } from 'react';
import maplibregl, { type GeoJSONSource, type Map as MLMap, type Marker } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { Tracking } from '../lib/types';
import { along, cumulativeKm, type LngLat } from '../lib/route';

/** Vector tiles from OpenFreeMap (OpenStreetMap data, no key). Override with VITE_MAP_STYLE_URL. */
const STYLE_URL = (import.meta.env.VITE_MAP_STYLE_URL as string | undefined) || 'https://tiles.openfreemap.org/styles/liberty';

const FOREST = '#3D4B41';
const SAGE = '#A8B9A3';
// Slightly longer than the 2 s server update interval, so the rider moves continuously instead of stop-start.
const GLIDE_MS = 2200;

const svg = (path: string, size = 18) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
// Lucide icon paths (ISC licence): utensils, house, bike.
const ICON = {
  restaurant: svg('<path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/><path d="M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/>'),
  home: svg('<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  rider: svg('<circle cx="18.5" cy="17.5" r="3.5"/><circle cx="5.5" cy="17.5" r="3.5"/><circle cx="15" cy="5" r="1"/><path d="M12 17.5V14l-3-3 4-3 2 3h2"/>', 20),
};

function pin(kind: 'restaurant' | 'home', label: string): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', label);
  el.className = 'grid size-10 place-items-center rounded-full border-2 shadow-md';
  el.style.cssText = kind === 'restaurant'
    ? `background:#fff;border-color:${FOREST};color:${FOREST}`
    : `background:${FOREST};border-color:#fff;color:#fff`;
  el.innerHTML = ICON[kind];
  return el;
}

function riderEl(): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', 'Simulated delivery rider');
  el.className = 'rider-marker relative grid size-12 place-items-center rounded-full shadow-lg';
  el.style.cssText = `background:#fff;border:3px solid ${FOREST};color:${FOREST}`;
  el.innerHTML = `<span class="rider-pulse" aria-hidden="true"></span>${ICON.rider}`;
  return el;
}

/**
 * Restaurant, destination, road route and the simulated rider. The rider only ever sits on the
 * server's route at a progress the server reported; between reports it glides along the road.
 */
export function DeliveryMap({ tracking }: { tracking: Tracking }) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<MLMap | null>(null);
  const ready = useRef(false);
  const rider = useRef<Marker | null>(null);
  const shown = useRef<number | null>(null); // progress currently drawn
  const anim = useRef<number | null>(null);

  const route = tracking.route?.coordinates as LngLat[] | undefined;
  const routeKey = route ? `${route.length}:${route[0]?.join()}:${route.at(-1)?.join()}` : 'none';

  // Create the map once.
  useEffect(() => {
    if (!box.current || map.current) return;
    const centre = tracking.restaurant ?? tracking.destination;
    const m = new maplibregl.Map({
      container: box.current,
      style: STYLE_URL,
      center: centre ? [centre.lng, centre.lat] : [77.5946, 12.9716],
      zoom: 13,
      attributionControl: { compact: true },
      cooperativeGestures: window.matchMedia('(pointer: coarse)').matches,
    });
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    m.on('load', () => {
      m.addSource('route', { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [] } } });
      m.addSource('travelled', { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [] } } });
      m.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 10 } });
      m.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': SAGE, 'line-width': 6, 'line-dasharray': [1.2, 1.2] } });
      m.addLayer({ id: 'travelled', type: 'line', source: 'travelled', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': FOREST, 'line-width': 6 } });
      ready.current = true;
      m.fire('twiggy:ready');
    });
    map.current = m;
    return () => {
      if (anim.current) cancelAnimationFrame(anim.current);
      m.remove();
      map.current = null;
      ready.current = false;
      rider.current = null;
      shown.current = null;
    };
    // The map is created once per mount; data updates are handled by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Static layer: route line, restaurant and destination pins, camera fit.
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const markers: Marker[] = [];
    const draw = () => {
      (m.getSource('route') as GeoJSONSource | undefined)?.setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: route ?? [] } });
      if (tracking.restaurant) markers.push(new maplibregl.Marker({ element: pin('restaurant', `Restaurant: ${tracking.restaurant.name}`) }).setLngLat([tracking.restaurant.lng, tracking.restaurant.lat]).addTo(m));
      if (tracking.destination) markers.push(new maplibregl.Marker({ element: pin('home', 'Your delivery location') }).setLngLat([tracking.destination.lng, tracking.destination.lat]).addTo(m));
      const pts: LngLat[] = route?.length ? route : [tracking.restaurant, tracking.destination].filter(Boolean).map((p) => [p!.lng, p!.lat] as LngLat);
      if (pts.length >= 2) {
        const b = pts.reduce((acc, p) => acc.extend(p), new maplibregl.LngLatBounds(pts[0], pts[0]));
        m.fitBounds(b, { padding: { top: 60, bottom: 60, left: 50, right: 50 }, maxZoom: 15, duration: 0 });
      }
    };
    if (ready.current) draw();
    else m.once('twiggy:ready', draw);
    return () => markers.forEach((mk) => mk.remove());
    // routeKey stands for the route geometry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey, tracking.restaurant?.lat, tracking.destination?.lat]);

  // Rider: glide from the drawn progress to the latest server progress along the road.
  const target = tracking.rider?.progress ?? null;
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const apply = () => {
      if (target === null || !route || route.length < 2) {
        rider.current?.remove();
        rider.current = null;
        shown.current = null;
        (m.getSource('travelled') as GeoJSONSource | undefined)?.setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [] } });
        return;
      }
      const cum = cumulativeKm(route);
      const from = shown.current ?? target;
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const start = performance.now();
      const step = (t: number) => {
        const k = reduced ? 1 : Math.min(1, (t - start) / GLIDE_MS);
        const p = from + (target - from) * k;
        const { point, travelled } = along(route, cum, p);
        if (!rider.current) rider.current = new maplibregl.Marker({ element: riderEl() }).setLngLat(point).addTo(m);
        rider.current.setLngLat(point);
        (m.getSource('travelled') as GeoJSONSource | undefined)?.setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: travelled } });
        shown.current = p;
        if (k < 1) anim.current = requestAnimationFrame(step);
      };
      if (anim.current) cancelAnimationFrame(anim.current);
      anim.current = requestAnimationFrame(step);
    };
    if (ready.current) apply();
    else m.once('twiggy:ready', apply);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, routeKey]);

  return <div ref={box} className="size-full" aria-label="Delivery map" role="region" />;
}

/** Map before any order exists: the saved delivery pin, or just the city when no pin is saved. */
export function LocationMap({ lat, lng, pinned }: { lat: number; lng: number; pinned: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!box.current) return;
    const m = new maplibregl.Map({
      container: box.current,
      style: STYLE_URL,
      center: [lng, lat],
      zoom: pinned ? 14 : 11,
      attributionControl: { compact: true },
      cooperativeGestures: window.matchMedia('(pointer: coarse)').matches,
    });
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    if (pinned) new maplibregl.Marker({ element: pin('home', 'Your delivery location') }).setLngLat([lng, lat]).addTo(m);
    return () => m.remove();
  }, [lat, lng, pinned]);
  return <div ref={box} className="size-full" aria-label="Delivery location map" role="region" />;
}
