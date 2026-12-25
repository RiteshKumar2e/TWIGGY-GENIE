import { HANDOVER_LABEL } from '../lib/handover';
import { PICKUP_LABEL } from '../lib/pickup';
import { displayedRider, fmtRemaining } from '../lib/displayedRider';
import type { Tracking } from '../lib/types';

/**
 * The delivery status chip, top left of the admin's delivery map: what the rider is doing, whether it
 * is simulated, and the ETA. Customers' maps show only the camera controls.
 */
export function TrackingStatusChip({ t }: { t: Tracking }) {
  return (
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
                ? 'Delivered · this is the route the order took (simulated)'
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
  );
}
