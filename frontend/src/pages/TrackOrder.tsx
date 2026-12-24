import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Bike, ChefHat, CircleCheck, CircleX, Clock, DoorOpen, MapPinOff, Navigation, Radio, Route as RouteIcon, WifiOff } from 'lucide-react';
import { HANDOVER_LABEL } from '../lib/handover';
import { PICKUP_LABEL } from '../lib/pickup';
import { errorMessage } from '../lib/api';
import { useLiveOrder } from '../lib/useLiveOrder';
import type { Tracking } from '../lib/types';
import { STATUS_LABEL, time } from '../lib/format';
import { OrderTimeline } from '../components/OrderTimeline';
import { PayAtDoor } from '../components/PayAtDoor';
import { RideProgress } from '../components/RideProgress';
import { ErrorNote, Spinner } from '../components/ui';
import { displayedRider, fmtRemaining } from '../lib/displayedRider';

// MapLibre is large; load it only on this page.
const DeliveryMap = lazy(() => import('../components/DeliveryMap').then((m) => ({ default: m.DeliveryMap })));

const STALE_MS = 20_000;

const STAGE: Record<Tracking['state'], { label: string; icon: typeof Bike }> = {
  awaiting_dispatch: { label: 'Being prepared', icon: ChefHat },
  at_restaurant: { label: 'Rider collecting your order', icon: ChefHat },
  in_transit: { label: 'On the way', icon: Bike },
  arriving: { label: 'Arriving now', icon: Navigation },
  at_door: { label: 'At your door', icon: DoorOpen },
  delivered: { label: 'Delivered', icon: CircleCheck },
  cancelled: { label: 'Cancelled', icon: CircleX },
  unavailable: { label: 'Map unavailable', icon: MapPinOff },
};

function useNow(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg bg-subtle/70 p-3">
      <div className="text-xs text-muted">{label}</div>
      <div className="text-lg font-semibold tabular-nums text-ink">{value}</div>
      {hint && <div className="text-xs text-muted">{hint}</div>}
    </div>
  );
}

/** Map-first delivery tracking. Every position shown comes from the server's simulation. */
export function TrackOrderPage() {
  const { id = '' } = useParams();
  const { order, live, tracking, lastEventAt, lastActivityAt } = useLiveOrder(id, { tracking: true });
  const now = useNow(5_000);

  if (order.isLoading) return <Spinner label="Loading tracking…" />;
  if (order.error || !order.data) return <div className="mx-auto max-w-3xl p-6"><ErrorNote>{errorMessage(order.error)}</ErrorNote></div>;
  const o = order.data;
  const t = tracking.data;
  const terminal = o.status === 'DELIVERED' || o.status === 'CANCELLED';
  // Keep-alives count: a quiet stream (nothing changed, e.g. while the food is prepared) is still live.
  const stale = !terminal && (lastActivityAt ?? lastEventAt) !== null && now - (lastActivityAt ?? lastEventAt)! > STALE_MS;
  const stage = t ? (t.state === 'at_door' && t.handover ? { ...STAGE.at_door, label: HANDOVER_LABEL[t.handover.phase] } : STAGE[t.state]) : null;
  const showMap = Boolean(t && (t.route || (t.restaurant && t.destination)));

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 md:px-6">
      <Link to={`/orders/${o.order_id}`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-ink"><ArrowLeft className="size-4" />Order details</Link>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">Order {o.order_id.slice(-8)} · {o.restaurant?.name}</p>
          <h1 className="text-2xl text-ink">{stage?.label ?? STATUS_LABEL[o.status]}</h1>
        </div>
        <div className="flex items-center gap-3 text-xs" aria-live="polite">
          {terminal ? null : live && !stale
            ? <span className="inline-flex items-center gap-1.5 text-success"><Radio className="size-3.5" />Live</span>
            : <span className="inline-flex items-center gap-1.5 text-warning"><WifiOff className="size-3.5" />{stale ? 'Updates delayed, reconnecting…' : 'Connecting…'}</span>}
        </div>
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-[1.6fr_1fr]">
        {/* Short landscape phones: the map takes the whole viewport height once scrolled to. */}
        <div className="card relative h-[55vh] min-h-[320px] overflow-hidden p-0 lg:h-[70vh] [@media(orientation:landscape)_and_(max-height:520px)]:h-[calc(100svh-16px)] [@media(orientation:landscape)_and_(max-height:520px)]:min-h-0">
          {tracking.isLoading ? (
            <Spinner label="Loading map…" />
          ) : showMap && t ? (
            <>
              <Suspense fallback={<Spinner label="Loading map…" />}><DeliveryMap tracking={t} /></Suspense>
              {/* Status chip, top left: compact, never over the rider (lower middle) or the camera controls (top right). */}
              <div className="pointer-events-none absolute top-3 left-3 z-30 max-w-[calc(100%-11rem)] rounded-md bg-surface/95 px-3 py-1.5 text-xs text-ink shadow sm:max-w-[min(60%,26rem)]" aria-live="polite">
                {t.state === 'awaiting_dispatch'
                  ? 'Waiting for pickup · the rider appears here when the order is out for delivery'
                  : t.state === 'at_restaurant'
                    ? `${PICKUP_LABEL[t.pickup?.phase ?? 'parking']} · simulated, not GPS`
                  : t.state === 'in_transit' || t.state === 'arriving'
                    ? 'Rider on the way · simulated, not GPS'
                    : t.state === 'at_door'
                      ? `${HANDOVER_LABEL[t.handover?.phase ?? 'parking']} · simulated, not GPS`
                    : t.state === 'delivered'
                      ? 'Delivered · this is the route your order took (simulated)'
                      : 'Simulated rider · not live GPS'}
                {(t.state === 'in_transit' || t.state === 'arriving') && (t.eta_minutes != null || t.remaining_distance_km != null) && (
                  <div className="mt-0.5 font-semibold tabular-nums">
                    {(() => {
                      // What the street view shows (same spot as the scooter), else the server's figures.
                      const shown = displayedRider(t.order_id);
                      const min = shown ? shown.etaMin : t.eta_minutes;
                      const km = shown ? shown.remainingM / 1000 : t.remaining_distance_km;
                      return [min != null ? `${min} min` : null, km != null ? `${fmtRemaining(km * 1000)} left` : null].filter(Boolean).join(' · ');
                    })()}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="grid h-full place-items-center p-6 text-center">
              <div className="max-w-sm space-y-3">
                <MapPinOff className="mx-auto size-8 text-muted" />
                <p className="text-ink">{t?.notice ?? (tracking.error ? errorMessage(tracking.error) : 'The map is not available for this order.')}</p>
                {t?.needs_location && !terminal && (
                  <Link to="/profile" className="inline-block rounded-md bg-brand px-3 py-2 text-sm text-white hover:bg-brand-deep">Save your delivery location</Link>
                )}
                <p className="text-xs text-muted">Order status still updates below.</p>
              </div>
            </div>
          )}
        </div>

        <aside className="space-y-4">
          <div className="card space-y-3 p-4">
            {t && t.state !== 'cancelled' && t.state !== 'unavailable' ? (
              <RideProgress tracking={t} />
            ) : (
            <div className="grid grid-cols-2 gap-3">
              <Stat
                label="Arriving in"
                value={terminal ? '—' : t?.eta_minutes != null ? `${t.eta_minutes} min` : o.eta_minutes ? `~${o.eta_minutes} min` : '—'}
                hint={t?.estimated_arrival_at && !terminal ? `around ${time(t.estimated_arrival_at)}` : undefined}
              />
              <Stat
                label="Distance left"
                value={t?.remaining_distance_km != null && !terminal ? `${t.remaining_distance_km.toFixed(1)} km` : '—'}
                hint={t?.route ? `route ${t.route.distance_km.toFixed(1)} km by road` : undefined}
              />
            </div>
            )}
            {t?.notice && showMap && (
              <p className="flex items-start gap-1.5 rounded-md bg-warning-soft px-2.5 py-2 text-xs text-ink-soft">
                <RouteIcon className="mt-0.5 size-3.5 shrink-0" />
                <span>{t.notice}{t.needs_location && !terminal && <> <Link to="/profile" className="font-medium text-brand hover:underline">Save location</Link></>}</span>
              </p>
            )}
            <dl className="space-y-1 border-t border-line pt-3 text-xs text-muted">
              <div className="flex justify-between"><dt>Tracking mode</dt><dd className="text-ink-soft">Simulated (not GPS)</dd></div>
              {t?.dispatched_at && <div className="flex justify-between"><dt>Picked up</dt><dd className="text-ink-soft">{time(t.dispatched_at)}</dd></div>}
              {t?.delivered_at && <div className="flex justify-between"><dt>Delivered</dt><dd className="text-ink-soft">{time(t.delivered_at)}</dd></div>}
              {lastEventAt && <div className="flex justify-between"><dt className="inline-flex items-center gap-1"><Clock className="size-3" />Last update</dt><dd className="text-ink-soft">{Math.max(0, Math.round((now - lastEventAt) / 1000))} s ago</dd></div>}
            </dl>
          </div>
          <div className="card p-4">
            <OrderTimeline status={o.status} events={o.events} payment={o.payment} />
            <PayAtDoor order={o} tracking={t} />
          </div>
        </aside>
      </div>
    </div>
  );
}
