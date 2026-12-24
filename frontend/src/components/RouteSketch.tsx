import { useEffect, useMemo, useRef, useState } from 'react';
import type { Tracking } from '../lib/types';
import { along, cumulativeKm, distanceAtProgress, liveProgress, timeProfile, type LngLat } from '../lib/route';

/**
 * A plain 2D route overview drawn as SVG: no WebGL, no map tiles. Shown when the device cannot draw
 * the map (WebGL unavailable) or the map style/tiles fail to load, so restaurant, destination, the
 * road route and the rider's simulated position stay visible. Also readable by screen readers.
 */
export function RouteSketch({ tracking, note }: { tracking: Tracking; note: string }) {
  const offset = useRef(0);
  const [, setTick] = useState(0);
  useEffect(() => {
    const server = Date.parse(tracking.computed_at);
    if (Number.isFinite(server)) offset.current = server - Date.now();
  }, [tracking.computed_at]);
  const moving = tracking.state === 'in_transit' || tracking.state === 'arriving';
  useEffect(() => {
    if (!moving) return;
    const t = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [moving]);

  const route = useMemo<LngLat[]>(() => {
    const r = tracking.route?.coordinates as LngLat[] | undefined;
    if (r && r.length >= 2) return r;
    return [tracking.restaurant, tracking.destination].filter(Boolean).map((p) => [p!.lng, p!.lat] as LngLat);
  }, [tracking.route, tracking.restaurant, tracking.destination]);
  const geo = useMemo(() => {
    if (route.length < 2) return null;
    const lat0 = route[0]![1];
    const kx = Math.cos((lat0 * Math.PI) / 180);
    const xs = route.map((p) => p[0] * kx);
    const ys = route.map((p) => -p[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const span = Math.max(maxX - minX, maxY - minY) || 1e-6;
    const W = 1000, H = 700, PAD = 70;
    const s = Math.min((W - 2 * PAD) / (maxX - minX || span), (H - 2 * PAD) / (maxY - minY || span));
    const ox = (W - (maxX - minX) * s) / 2, oy = (H - (maxY - minY) * s) / 2;
    const proj = (p: LngLat): [number, number] => [ox + (p[0] * kx - minX) * s, oy + (-p[1] - minY) * s];
    const cum = cumulativeKm(route);
    return { proj, cum, profile: timeProfile(route, cum), W, H };
  }, [route]);
  if (!geo) return null;

  const p = liveProgress(tracking, offset.current);
  const total = geo.cum.at(-1) ?? 0;
  const km = p !== null ? distanceAtProgress(geo.cum, geo.profile, p) : 0;
  const here = p !== null && total > 0 ? along(route, geo.cum, Math.min(1, km / total)) : null;
  const pts = route.map(geo.proj).map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const done = here ? here.travelled.map(geo.proj).map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ') : '';
  const [sx, sy] = geo.proj(route[0]!);
  const [ex, ey] = geo.proj(route.at(-1)!);
  const rider = here ? geo.proj(here.point) : null;
  const left = tracking.route ? Math.max(0, tracking.route.distance_km - km) : tracking.remaining_distance_km;
  const summary = [
    `Route from ${tracking.restaurant?.name ?? 'the restaurant'} to your address`,
    tracking.route ? `${tracking.route.distance_km.toFixed(1)} km by road` : null,
    moving && left != null ? `rider about ${left.toFixed(1)} km away` : null,
    moving && tracking.eta_minutes != null ? `arriving in about ${tracking.eta_minutes} min` : null,
  ].filter(Boolean).join(', ');

  return (
    <figure className="relative flex size-full flex-col bg-[#eef1ec]">
      <svg viewBox={`0 0 ${geo.W} ${geo.H}`} className="min-h-0 w-full flex-1" role="img" aria-label={summary} preserveAspectRatio="xMidYMid meet">
        <polyline points={pts} fill="none" stroke="#a8b9a3" strokeWidth={22} strokeLinecap="round" strokeLinejoin="round" />
        <polyline points={pts} fill="none" stroke="#4b4f52" strokeWidth={12} strokeLinecap="round" strokeLinejoin="round" />
        {done && <polyline points={done} fill="none" stroke="#3d4b41" strokeWidth={12} strokeLinecap="round" strokeLinejoin="round" />}
        <g aria-hidden="true">
          <circle cx={sx} cy={sy} r={22} fill="#fff" stroke="#3d4b41" strokeWidth={5} />
          <text x={sx} y={sy - 34} textAnchor="middle" fontSize={26} fill="#3d4b41" fontWeight={600}>{tracking.restaurant?.name ?? 'Restaurant'}</text>
          <circle cx={ex} cy={ey} r={22} fill="#3d4b41" stroke="#fff" strokeWidth={5} />
          <text x={ex} y={ey - 34} textAnchor="middle" fontSize={26} fill="#3d4b41" fontWeight={600}>You</text>
          {rider && (
            <>
              <circle cx={rider[0]} cy={rider[1]} r={18} fill="#e8590c" stroke="#fff" strokeWidth={5} />
              <text x={rider[0]} y={rider[1] + 46} textAnchor="middle" fontSize={22} fill="#7a2e06" fontWeight={600}>Rider (simulated)</text>
            </>
          )}
        </g>
      </svg>
      <figcaption className="border-t border-line bg-surface/95 px-3 py-2 text-xs text-ink-soft">
        <span className="font-medium text-ink">{note}</span> {summary}.
      </figcaption>
    </figure>
  );
}
