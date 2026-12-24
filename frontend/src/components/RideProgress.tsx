import { HANDOVER_LABEL } from '../lib/handover';
import { PICKUP_LABEL } from '../lib/pickup';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Bike, ChefHat, Home } from 'lucide-react';
import type { Tracking } from '../lib/types';
import { cumulativeKm, distanceAtProgress, liveProgress, timeProfile, type LngLat } from '../lib/route';
import { gsap, prefersReducedMotion } from '../animations/gsap/presets';
import { displayedRider, fmtRemaining } from '../lib/displayedRider';

/** Number that tweens to each new value with GSAP instead of jumping. */
function Tween({ value, format }: { value: number; format: (n: number) => string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useRef(value);
  useEffect(() => {
    const o = { v: shown.current };
    const tw = gsap.to(o, {
      v: value,
      duration: prefersReducedMotion() ? 0 : 0.8,
      ease: 'power2.out',
      onUpdate: () => {
        shown.current = o.v;
        if (ref.current) ref.current.textContent = format(o.v);
      },
    });
    return () => {
      tw.kill();
    };
  }, [value, format]);
  return <span ref={ref}>{format(shown.current)}</span>;
}

const km = (n: number) => (n * 1000 < 0.5 ? 'Arrived' : fmtRemaining(n * 1000));
const mins = (n: number) => `${Math.max(0, Math.round(n))} min`;

/**
 * Live ride panel: progress bar with the scooter riding along it, remaining distance and minutes.
 * Uses the same per-frame formula as the map (server dispatch time + ride length), refreshed 4×/s.
 */
export function RideProgress({ tracking }: { tracking: Tracking }) {
  const [, setTick] = useState(0);
  const offset = useRef(0);
  const bar = useRef<HTMLDivElement>(null);
  const bike = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const server = Date.parse(tracking.computed_at);
    if (Number.isFinite(server)) offset.current = server - Date.now();
  }, [tracking.computed_at]);
  const moving = tracking.state === 'in_transit' || tracking.state === 'arriving';
  // Re-read the displayed rider while it may still be riding (also at the door: it may be a few metres behind).
  const ticking = moving || tracking.state === 'at_door';
  useEffect(() => {
    if (!ticking) return;
    const t = setInterval(() => setTick((n) => n + 1), 250);
    return () => clearInterval(t);
  }, [ticking]);

  // The street view's displayed rider when it is open (same spot as both views), else the server.
  // (Also after the server's own rider has arrived, until the street view's rider has finished its door scene.)
  const live = displayedRider(tracking.order_id);
  const shown = live && (moving || !live.done) ? live : null;
  // The route as the server and the map measure it: its geometry, with the ride's time profile (a
  // gentle start, slower bends). The server's progress is a fraction of the ride's TIME, so it must go
  // through the profile to become a distance, as the map does; using it as a distance fraction made
  // this card disagree with the map by hundreds of metres mid-ride.
  const coords = tracking.route?.coordinates;
  const geo = useMemo(() => {
    if (!coords || coords.length < 2) return null;
    const pts = coords as LngLat[];
    const cum = cumulativeKm(pts);
    return { cum, profile: timeProfile(pts, cum), total: cum.at(-1) ?? 0 };
  }, [coords]);
  const pTime = liveProgress(tracking, offset.current) ?? 0;
  const p = shown ? shown.frac : geo && geo.total > 0 ? distanceAtProgress(geo.cum, geo.profile, pTime) / geo.total : pTime;
  const totalKm = geo ? geo.total : tracking.route?.distance_km ?? null;
  const leftKm = shown ? shown.remainingM / 1000 : totalKm !== null ? totalKm * (1 - p) : tracking.remaining_distance_km;
  const leftMin = shown ? shown.etaMin : tracking.leg_seconds ? ((1 - pTime) * tracking.leg_seconds) / 60 : tracking.eta_minutes;

  // Rounded so the bar is re-tweened only when it visibly moves, not on every 250 ms tick.
  const pShown = Math.round(p * 1000) / 1000;
  useEffect(() => {
    const p = pShown;
    const d = prefersReducedMotion() ? 0 : 0.3;
    if (bar.current) gsap.to(bar.current, { width: `${p * 100}%`, duration: d, ease: 'none', overwrite: true });
    if (bike.current) gsap.to(bike.current, { left: `${p * 100}%`, duration: d, ease: 'none', overwrite: true });
  }, [pShown]);

  // A small bounce when the order is picked up or arrives.
  const stateRef = useRef(tracking.state);
  useEffect(() => {
    if (stateRef.current !== tracking.state && bike.current && !prefersReducedMotion()) {
      gsap.fromTo(bike.current, { scale: 1.35 }, { scale: 1, duration: 0.6, ease: 'back.out(3)' });
    }
    stateRef.current = tracking.state;
  }, [tracking.state]);

  const label =
    tracking.state === 'awaiting_dispatch' ? 'Waiting for pickup at the restaurant'
      : tracking.state === 'at_restaurant' ? PICKUP_LABEL[tracking.pickup?.phase ?? 'parking']
      : tracking.state === 'arriving' ? 'Arriving now'
        : tracking.state === 'at_door' ? HANDOVER_LABEL[tracking.handover?.phase ?? 'parking']
        : tracking.state === 'delivered' ? 'Delivered'
          : 'On the way to you';

  return (
    <div className="space-y-3" aria-live="polite">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-medium text-ink">{label}</span>
        {moving && leftMin != null && <span className="text-xs text-muted">about <Tween value={Math.round(leftMin)} format={mins} /> left</span>}
      </div>
      <div className="relative px-3 pt-4 pb-1">
        <div className="relative h-2 rounded-full bg-subtle">
          <div ref={bar} className="absolute inset-y-0 left-0 rounded-full bg-brand" style={{ width: `${p * 100}%` }} />
          <div
            ref={bike}
            className="absolute top-1/2 grid size-8 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border-2 border-white bg-brand text-white shadow-md"
            style={{ left: `${p * 100}%` }}
            aria-hidden="true"
          >
            <Bike className="size-4" />
          </div>
        </div>
        <div className="mt-3 flex justify-between text-[11px] text-muted">
          <span className="inline-flex items-center gap-1"><ChefHat className="size-3.5" />Restaurant</span>
          <span className="inline-flex items-center gap-1">You<Home className="size-3.5" /></span>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-lg bg-subtle/70 p-3">
          <div className="text-xs text-muted">Arriving in</div>
          <div className="text-lg font-semibold tabular-nums text-ink">
            {tracking.state === 'delivered' ? 'Delivered' : moving && leftMin != null ? <Tween value={Math.round(leftMin)} format={mins} /> : tracking.eta_minutes != null ? mins(tracking.eta_minutes) : 'Soon'}
          </div>
        </div>
        <div className="rounded-lg bg-subtle/70 p-3">
          <div className="text-xs text-muted">Distance left</div>
          <div className="text-lg font-semibold tabular-nums text-ink">
            {leftKm != null ? <Tween value={leftKm >= 1 ? Math.round(leftKm * 10) / 10 : Math.round(leftKm * 1000) / 1000} format={km} /> : '—'}
          </div>
          {totalKm !== null && <div className="text-xs text-muted">{km(totalKm)} by road</div>}
        </div>
      </div>
    </div>
  );
}
