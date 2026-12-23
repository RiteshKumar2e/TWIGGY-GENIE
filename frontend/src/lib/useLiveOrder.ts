import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, streamSse } from './api';
import { qk } from './queries';
import type { HandoverPhase, Order, OrderEvent, Tracking } from './types';

export const trackingKey = (id: string) => ['tracking', id] as const;

/**
 * An order kept live: an initial fetch, then real order_events pushed over SSE into the shared
 * query cache. Used by the order page and by the tracking card inside the Genie chat.
 */
export function useLiveOrder(id: string, opts: { tracking?: boolean } = {}) {
  const qc = useQueryClient();
  const withTracking = Boolean(opts.tracking);
  const order = useQuery({ queryKey: qk.order(id), queryFn: () => api<Order>(`/api/orders/${id}`), enabled: Boolean(id) });
  // Tracking is computed by the server; the stream only patches this cache entry.
  const tracking = useQuery({ queryKey: trackingKey(id), queryFn: () => api<Tracking>(`/api/orders/${id}/tracking`), enabled: Boolean(id) && withTracking });
  const [live, setLive] = useState(false);
  const [lastEventAt, setLastEventAt] = useState<number | null>(null);

  useEffect(() => {
    if (!id) return;
    const ctrl = new AbortController();
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    const run = async () => {
      try {
        setLive(true);
        await streamSse(`/api/orders/${id}/stream${withTracking ? '?tracking=1' : ''}`, {
          signal: ctrl.signal,
          onEvent: (event, data) => {
            attempt = 0;
            setLastEventAt(Date.now());
            if (event === 'snapshot') qc.setQueryData(qk.order(id), data as Order);
            if (event === 'tracking') {
              const t = data as { type: string; tracking?: Tracking; latitude?: number; longitude?: number; bearing?: number; progress?: number; remaining_distance_km?: number | null; eta_minutes?: number | null; timestamp?: string; phase?: HandoverPhase };
              if (t.type === 'SNAPSHOT' && t.tracking) qc.setQueryData(trackingKey(id), t.tracking);
              else if (t.type === 'RIDER_LOCATION_UPDATED') {
                qc.setQueryData<Tracking>(trackingKey(id), (cur) => {
                  // Ignore out-of-order or duplicate updates: positions only move forward.
                  if (!cur || (cur.rider && (t.progress ?? 0) < cur.rider.progress)) return cur;
                  return {
                    ...cur,
                    // The server announces the door itself (RIDER_AT_DOOR); here only the last 150 m.
                    state: t.remaining_distance_km != null && t.remaining_distance_km <= 0.15 ? 'arriving' : 'in_transit',
                    rider: { lat: t.latitude!, lng: t.longitude!, bearing: t.bearing ?? 0, progress: t.progress ?? 0 },
                    remaining_distance_km: t.remaining_distance_km ?? null,
                    eta_minutes: t.eta_minutes ?? null,
                    computed_at: t.timestamp ?? cur.computed_at,
                  };
                });
              } else if (t.type === 'HANDOVER_UPDATED') {
                qc.setQueryData<Tracking>(trackingKey(id), (cur) => (cur?.handover ? { ...cur, handover: { ...cur.handover, phase: t.phase ?? cur.handover.phase }, computed_at: t.timestamp ?? cur.computed_at } : cur));
                if (!qc.getQueryData<Tracking>(trackingKey(id))?.handover) void qc.invalidateQueries({ queryKey: trackingKey(id) });
              } else if (t.type === 'ETA_UPDATED') {
                qc.setQueryData<Tracking>(trackingKey(id), (cur) => (cur ? { ...cur, eta_minutes: t.eta_minutes ?? null } : cur));
              } else {
                // DELIVERY_STARTED / RIDER_AT_DOOR / COMPLETED / CANCELLED change the state: take the server's full view.
                void qc.invalidateQueries({ queryKey: trackingKey(id) });
              }
            }
            if (event === 'status') {
              const e = data as OrderEvent & { order_id: string };
              qc.setQueryData<Order>(qk.order(id), (o) => (o && !o.events.some((x) => x.status === e.status) ? { ...o, status: e.status, cancellable: ['PLACED', 'ACCEPTED'].includes(e.status), events: [...o.events, { status: e.status, at: e.at, actor: 'simulator', note: e.note }] } : o));
              void qc.invalidateQueries({ queryKey: qk.orders });
            }
          },
        });
      } catch {
        /* stream closed or aborted */
      } finally {
        if (!stopped) {
          setLive(false);
          // Reconnect after a dropped stream (network change, serverless timeout) until the order
          // reaches a final state. The refetch first fills in any status missed while offline.
          const status = qc.getQueryData<Order>(qk.order(id))?.status;
          if (status !== 'DELIVERED' && status !== 'CANCELLED') {
            attempt++;
            retry = setTimeout(() => {
              void qc.invalidateQueries({ queryKey: qk.order(id) });
              if (withTracking) void qc.invalidateQueries({ queryKey: trackingKey(id) });
              void run();
            }, Math.min(30_000, 2_000 * attempt));
          }
        }
      }
    };
    void run();
    return () => {
      stopped = true;
      if (retry) clearTimeout(retry);
      ctrl.abort();
    };
  }, [id, qc, withTracking]);

  return { order, live, tracking, lastEventAt };
}
