import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, streamSse } from './api';
import { qk } from './queries';
import type { Order, OrderEvent } from './types';

/**
 * An order kept live: an initial fetch, then real order_events pushed over SSE into the shared
 * query cache. Used by the order page and by the tracking card inside the Genie chat.
 */
export function useLiveOrder(id: string) {
  const qc = useQueryClient();
  const order = useQuery({ queryKey: qk.order(id), queryFn: () => api<Order>(`/api/orders/${id}`), enabled: Boolean(id) });
  const [live, setLive] = useState(false);

  useEffect(() => {
    if (!id) return;
    const ctrl = new AbortController();
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    const run = async () => {
      try {
        setLive(true);
        await streamSse(`/api/orders/${id}/stream`, {
          signal: ctrl.signal,
          onEvent: (event, data) => {
            if (event === 'snapshot') qc.setQueryData(qk.order(id), data as Order);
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
  }, [id, qc]);

  return { order, live };
}
