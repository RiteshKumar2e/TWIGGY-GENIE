import { useEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';
import type { Tracking } from '../lib/types';
import { along, cumulativeKm, distanceAtProgress, liveProgress, timeProfile, type LngLat } from '../lib/route';
import type { RiderFix } from './engine';
import { fmtRemaining, publishDisplayedRider } from '../lib/displayedRider';
import { B_COMF } from './riderMotion';

/**
 * The route overview under the 3D street view: the whole road route, the restaurant, the door, the
 * part already ridden and the rider, with distance left, ETA and status. Drawn as SVG (no second map,
 * no extra requests). The rider marker is the 3D scene's own displayed rider (engine onRider), so both
 * views always show the same spot: when the scooter waits at a red light, so does the marker.
 * Updates write to the DOM directly (about 10 Hz); React only re-renders on expand / collapse.
 */
export function RouteOverview({ tracking, register, debug }: {
  tracking: Tracking;
  /** Hands this overview the function the engine calls with each rider fix. */
  register: (fn: ((r: RiderFix) => void) | null) => void;
  debug?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const live = useRef(tracking);
  live.current = tracking;
  const done = useRef<SVGPolylineElement>(null);
  const marker = useRef<SVGGElement>(null);
  const left = useRef<HTMLSpanElement>(null);
  const eta = useRef<HTMLSpanElement>(null);
  const status = useRef<HTMLSpanElement>(null);
  const dbg = useRef<HTMLSpanElement>(null);

  // Keyed on the route's content: every tracking update brings a new (equal) route object.
  const coords = (tracking.route?.coordinates as LngLat[] | undefined) ?? [];
  const routeKey = coords.length ? `${coords.length}:${coords[0]!.join(',')}:${coords.at(-1)!.join(',')}` : '';
  const coordsRef = useRef(coords);
  coordsRef.current = coords;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const route = useMemo<LngLat[]>(() => coordsRef.current, [routeKey]);
  const geo = useMemo(() => {
    if (route.length < 2) return null;
    const lat0 = route[0]![1];
    const kx = Math.cos((lat0 * Math.PI) / 180);
    const xs = route.map((p) => p[0] * kx);
    const ys = route.map((p) => -p[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const W = 1000, H = 560, PAD = 60;
    const s = Math.min((W - 2 * PAD) / (maxX - minX || 1e-6), (H - 2 * PAD) / (maxY - minY || 1e-6));
    const ox = (W - (maxX - minX) * s) / 2, oy = (H - (maxY - minY) * s) / 2;
    const proj = (p: LngLat): [number, number] => [ox + (p[0] * kx - minX) * s, oy + (-p[1] - minY) * s];
    const cum = cumulativeKm(route);
    return { proj, cum, W, H, pts: route.map(proj).map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ') };
  }, [route]);

  useEffect(() => {
    if (!geo) return;
    const put = (fix: Pick<RiderFix, 'lng' | 'lat' | 'frac' | 'remainingM' | 'speed' | 'state' | 'signal'> & Partial<Pick<RiderFix, 'paceMps' | 'stopReason' | 'targetMps' | 'sceneDone'>>) => {
      const t = live.current;
      const here = along(route, geo.cum, fix.frac);
      const trail = [...here.travelled.slice(0, -1), [fix.lng, fix.lat] as LngLat];
      done.current?.setAttribute('points', trail.map(geo.proj).map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' '));
      const [x, y] = geo.proj([fix.lng, fix.lat]);
      marker.current?.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
      // Everything below describes the DISPLAYED rider (the same one the 3D view draws), not the
      // server's own timing: the overview, the 3D scene and the numbers can never disagree.
      const parked = fix.state === 'parked';
      const before = t.state === 'at_restaurant' || t.state === 'awaiting_dispatch';
      const riding = !before && !parked && fix.state !== 'idle';
      if (left.current) left.current.textContent = parked ? (t.state === 'delivered' ? 'Delivered' : 'Arrived') : `${fmtRemaining(fix.remainingM)} left`;
      // ETA: remaining distance along the route at the rider's own planned pace (a red light makes it grow).
      const v = Math.min(11.1, Math.max(4, fix.paceMps ?? 6.7));
      const etaSec = fix.remainingM / v;
      const etaMin = Math.max(1, Math.ceil(etaSec / 60));
      if (eta.current) eta.current.textContent = riding ? (etaSec < 60 ? 'ETA < 1 min' : `ETA ~${etaMin} min`) : '';
      if (fix.state !== 'idle') publishDisplayedRider({ orderId: t.order_id, frac: fix.frac, remainingM: fix.remainingM, etaMin, done: fix.sceneDone ?? false, at: performance.now() });
      const stoppedRed = fix.state === 'signal' && fix.speed < 0.3 && fix.signal?.state !== 'green';
      const label = parked ? (t.state === 'delivered' ? 'Order delivered' : 'Rider at your door')
        : before ? 'At the restaurant'
        : stoppedRed ? 'Waiting at a red light'
        : fix.state === 'follow' && fix.speed < 0.5 ? 'Waiting in traffic'
        : fix.state === 'arrive' || fix.remainingM < 150 ? 'Arriving' : 'On the way';
      if (status.current) status.current.textContent = label;
      if (dbg.current) {
        const brake = (fix.speed * fix.speed) / (2 * B_COMF);
        const sg = fix.signal;
        const ok = !sg || sg.state === 'green' || sg.distM > brake + 1;
        dbg.current.textContent = `state ${fix.state} · stop ${fix.stopReason ?? 'none'} · v ${(fix.speed * 3.6).toFixed(0)}/${((fix.targetMps ?? 0) * 3.6).toFixed(0)} km/h · next signal ${sg ? `#${sg.id} ${sg.state} in ${sg.distM.toFixed(1)} m` : 'none'} · brake ${brake.toFixed(1)} m · ${ok ? 'may go' : 'must stop'}`;
      }
    };
    // Before the 3D scene reports (still loading): the server's position.
    const t = live.current;
    const p = liveProgress(t, Date.parse(t.computed_at) - Date.now()) ?? (t.state === 'delivered' ? 1 : 0);
    const total = geo.cum.at(-1) ?? 0;
    const km = total > 0 ? distanceAtProgress(geo.cum, timeProfile(route, geo.cum), p) : 0;
    const pt = along(route, geo.cum, total > 0 ? km / total : 0).point;
    put({ lng: pt[0], lat: pt[1], frac: total > 0 ? km / total : 0, remainingM: Math.max(0, (total - km) * 1000), speed: 0, state: 'idle', signal: null });
    register(put);
    return () => {
      register(null);
      publishDisplayedRider(null);
    };
  }, [geo, route, register]);

  if (!geo) return null;
  const [sx, sy] = geo.proj(route[0]!);
  const [ex, ey] = geo.proj(route.at(-1)!);
  return (
    <section
      className={`pointer-events-auto absolute z-10 flex flex-col overflow-hidden rounded-xl bg-surface/95 shadow-lg ring-1 ring-line ${
        expanded ? 'inset-x-2 top-14 bottom-7' : 'right-2 bottom-7 h-28 w-[max(9.5rem,min(20rem,38%))] sm:h-32'
      }`}
      aria-label="Route overview"
    >
      <svg viewBox={`0 0 ${geo.W} ${geo.H}`} className="min-h-0 w-full flex-1 bg-[#eef1ec]" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Whole delivery route with the rider's position">
        <polyline points={geo.pts} fill="none" stroke="#c9d3c5" strokeWidth={26} strokeLinecap="round" strokeLinejoin="round" />
        <polyline points={geo.pts} fill="none" stroke="#9aa39c" strokeWidth={12} strokeLinecap="round" strokeLinejoin="round" strokeDasharray="1 22" />
        <polyline ref={done} fill="none" stroke="#3d4b41" strokeWidth={14} strokeLinecap="round" strokeLinejoin="round" />
        <circle cx={sx} cy={sy} r={20} fill="#fff" stroke="#3d4b41" strokeWidth={6} />
        <circle cx={ex} cy={ey} r={20} fill="#3d4b41" stroke="#fff" strokeWidth={6} />
        {expanded && (
          <>
            <text x={sx} y={sy - 32} textAnchor="middle" fontSize={26} fill="#3d4b41" fontWeight={600}>{tracking.restaurant?.name ?? 'Restaurant'}</text>
            <text x={ex} y={ey - 32} textAnchor="middle" fontSize={26} fill="#3d4b41" fontWeight={600}>You</text>
          </>
        )}
        <g ref={marker}>
          <circle r={expanded ? 18 : 26} fill="#e8590c" stroke="#fff" strokeWidth={7} />
        </g>
      </svg>
      <div className="flex items-center gap-x-2 border-t border-line px-2.5 py-1 text-[11px] leading-tight text-ink-soft">
        <div className="min-w-0 flex-1">
          <span ref={status} className="block truncate font-medium text-ink" aria-live="polite" />
          <span className="flex gap-2 tabular-nums">
            <span ref={left} />
            <span ref={eta} />
          </span>
        </div>
        <button
          type="button"
          onClick={() => setExpanded((e) => !e)}
          className="ml-auto grid size-7 shrink-0 place-items-center rounded-md text-ink hover:bg-subtle pointer-coarse:size-10"
          aria-label={expanded ? 'Shrink the route overview' : 'Expand the route overview'}
          aria-expanded={expanded}
        >
          {expanded ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
        </button>
      </div>
      {debug && <span ref={dbg} className="block bg-black/70 px-2 py-0.5 font-mono text-[10px] text-white" />}
    </section>
  );
}
