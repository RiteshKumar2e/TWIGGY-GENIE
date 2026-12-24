import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, streamSse } from './api';
import { qk } from './queries';
import type { HandoverPhase, Order, OrderEvent, Tracking } from './types';

export const trackingKey = (id: string) => ['tracking', id] as const;

/** No bytes for this long (the server sends a keep-alive every ~2 s): the stream is dead, reconnect. */
const STALL_MS = 20_000;
/** While the stream is down or silent, the REST snapshot is polled this often (fallback). */
const POLL_MS = 10_000;
/** Reconnect backoff: 1 s, 2 s, 4 s … capped at 30 s, each jittered to 50–100 %. */
const backoffMs = (attempt: number) => Math.min(30_000, 1_000 * 2 ** Math.max(0, attempt - 1)) * (0.5 + Math.random() * 0.5);

/** The optional per-order sequence number (backend contract: may be absent). */
const seqOf = (x: unknown): number | null => {
  const v = (x as { seq?: unknown } | null | undefined)?.seq;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
};
const timeOf = (t: Tracking | undefined) => (t ? Date.parse(t.computed_at) || 0 : 0);
/**
 * Is `next` at least as new as `cur`? By `seq` when both carry one, else by the server's
 * `computed_at` stamp. Keeps a slow REST answer or a replayed event from moving the view backwards.
 */
export function isNewerTracking(cur: Tracking | undefined, next: Tracking): boolean {
  if (!cur) return true;
  const a = seqOf(cur);
  const b = seqOf(next);
  if (a !== null && b !== null) return b >= a;
  return timeOf(next) >= timeOf(cur);
}

/**
 * An order kept live: an initial fetch, then real order_events pushed over SSE into the shared
 * query cache. Used by the order page and by the tracking card inside the Genie chat.
 *
 * Resilience: a stream that drops or stalls reconnects with exponential backoff + jitter; going back
 * online or returning to the tab reconnects at once and refetches the REST snapshot (so missed
 * events are filled in from the server's own view, never replayed). When events carry `seq`, stale,
 * duplicate and out-of-order ones are ignored; without `seq` the existing progress / time checks apply.
 */
export function useLiveOrder(id: string, opts: { tracking?: boolean } = {}) {
  const qc = useQueryClient();
  const withTracking = Boolean(opts.tracking);
  const healthyRef = useRef(false);
  const order = useQuery({
    queryKey: qk.order(id),
    queryFn: () => api<Order>(`/api/orders/${id}`),
    enabled: Boolean(id),
    refetchInterval: (q) => (healthyRef.current || q.state.data?.status === 'DELIVERED' || q.state.data?.status === 'CANCELLED' ? false : POLL_MS),
  });
  // Tracking is computed by the server; the stream only patches this cache entry. A REST answer
  // older than what the stream already delivered is not allowed to overwrite it.
  const [live, setLive] = useState(false);
  const [lastEventAt, setLastEventAt] = useState<number | null>(null);
  /** Last bytes from the stream (events or keep-alives): the connection's liveness. */
  const [lastActivityAt, setLastActivityAt] = useState<number | null>(null);
  const lastSeq = useRef<number | null>(null);
  // Fallback while the stream is down: the server's REST view every POLL_MS, so status, ETA and the
  // rider (computed from ride_starts_at) keep moving even if SSE is blocked by a proxy or failing.
  const healthy = live && lastActivityAt !== null && Date.now() - lastActivityAt < POLL_MS;
  const tracking = useQuery({
    queryKey: trackingKey(id),
    refetchInterval: (q) => {
      const st = q.state.data?.state;
      return healthy || st === 'delivered' || st === 'cancelled' ? false : POLL_MS;
    },
    queryFn: async () => {
      const next = await api<Tracking>(`/api/orders/${id}/tracking`);
      const cur = qc.getQueryData<Tracking>(trackingKey(id));
      return isNewerTracking(cur, next) || !cur ? next : cur;
    },
    enabled: Boolean(id) && withTracking,
  });
  healthyRef.current = healthy;
  // Re-evaluate health when the stream goes quiet (no render would happen otherwise).
  const [, setPulse] = useState(0);
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setPulse((n) => n + 1), POLL_MS / 2);
    return () => clearInterval(t);
  }, [live]);

  useEffect(() => {
    if (!id) return;
    let stopped = false;
    let ctrl: AbortController | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let stall: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let connected = false;
    lastSeq.current = null;
    const terminal = () => {
      const status = qc.getQueryData<Order>(qk.order(id))?.status;
      return status === 'DELIVERED' || status === 'CANCELLED';
    };
    /** Fill in anything missed while disconnected from the server's REST view. */
    const refetch = () => {
      void qc.invalidateQueries({ queryKey: qk.order(id) });
      if (withTracking) void qc.invalidateQueries({ queryKey: trackingKey(id) });
    };
    const armStall = () => {
      clearTimeout(stall);
      stall = setTimeout(() => ctrl?.abort(new DOMException('stalled', 'TimeoutError')), STALL_MS);
    };
    let lastMark = 0;
    /** Bytes arrived (event or keep-alive): note it (at most once a second) and re-arm the watchdog. */
    const activity = () => {
      const now = Date.now();
      if (now - lastMark > 1000) {
        lastMark = now;
        setLastActivityAt(now);
      }
      armStall();
    };
    /** Accept an event carrying `seq` only if it is newer than the last one applied. */
    const fresh = (x: unknown): boolean => {
      const s = seqOf(x) ?? seqOf((x as { tracking?: unknown } | null)?.tracking);
      if (s === null) return true;
      if (lastSeq.current !== null && s <= lastSeq.current) return false;
      lastSeq.current = s;
      return true;
    };
    const run = async () => {
      if (stopped) return;
      clearTimeout(retry);
      ctrl?.abort();
      const mine = new AbortController();
      ctrl = mine;
      let firstSnapshot = true;
      try {
        armStall();
        await streamSse(`/api/orders/${id}/stream${withTracking ? '?tracking=1' : ''}`, {
          signal: mine.signal,
          onActivity: activity,
          onEvent: (event, data) => {
            if (!connected) {
              connected = true;
              setLive(true);
            }
            attempt = 0;
            setLastEventAt(Date.now());
            if (event === 'snapshot') qc.setQueryData(qk.order(id), data as Order);
            if (event === 'tracking') {
              const t = data as { type: string; seq?: number; tracking?: Tracking; latitude?: number; longitude?: number; bearing?: number; progress?: number; remaining_distance_km?: number | null; eta_minutes?: number | null; timestamp?: string; phase?: HandoverPhase };
              if (t.type === 'SNAPSHOT' && t.tracking) {
                // Each connection opens with the server's full view: authoritative (it also resets
                // the sequence, e.g. after a server restart) unless it is older than what we show.
                const snap = t.tracking;
                if (firstSnapshot) {
                  firstSnapshot = false;
                  const s = seqOf(snap) ?? seqOf(t);
                  if (s !== null) lastSeq.current = s;
                  qc.setQueryData<Tracking>(trackingKey(id), (cur) => (!cur || timeOf(snap) >= timeOf(cur) || seqOf(snap) !== null ? snap : cur));
                } else if (fresh(t)) qc.setQueryData<Tracking>(trackingKey(id), (cur) => (isNewerTracking(cur, snap) ? snap : cur));
                return;
              }
              if (!fresh(t)) return; // stale, duplicate or out of order (only when the server sends seq)
              if (t.type === 'RIDER_LOCATION_UPDATED') {
                qc.setQueryData<Tracking>(trackingKey(id), (cur) => {
                  // Ignore out-of-order or duplicate updates: positions only move forward.
                  if (!cur || (cur.rider && (t.progress ?? 0) < cur.rider.progress)) return cur;
                  if (t.timestamp && Date.parse(t.timestamp) < timeOf(cur)) return cur;
                  return {
                    ...cur,
                    // The server announces the door itself (RIDER_AT_DOOR); here only the last 150 m.
                    state: t.remaining_distance_km != null && t.remaining_distance_km <= 0.15 ? 'arriving' : 'in_transit',
                    rider: { lat: t.latitude!, lng: t.longitude!, bearing: t.bearing ?? 0, progress: t.progress ?? 0 },
                    remaining_distance_km: t.remaining_distance_km ?? null,
                    eta_minutes: t.eta_minutes ?? null,
                    computed_at: t.timestamp ?? cur.computed_at,
                    ...(typeof t.seq === 'number' ? { seq: t.seq } : {}),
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
              // A status change changes the delivery state too: take the server's REST view as well,
              // so a stream whose tracking part is held up (slow database) cannot keep an old state.
              if (withTracking) void qc.invalidateQueries({ queryKey: trackingKey(id) });
            }
          },
        });
      } catch {
        /* stream closed, stalled or aborted */
      } finally {
        clearTimeout(stall);
        if (ctrl === mine && !stopped) {
          ctrl = null;
          connected = false;
          setLive(false);
          // Reconnect after a dropped stream (network change, serverless timeout) until the order
          // reaches a final state. Offline: wait for the `online` event instead of spinning.
          if (!terminal() && navigator.onLine !== false) {
            attempt++;
            retry = setTimeout(() => {
              refetch();
              void run();
            }, backoffMs(attempt));
          }
        }
      }
    };
    /** Network back, or the tab visible again: refresh the snapshot now and reconnect if needed. */
    const resume = () => {
      if (stopped || terminal()) return;
      refetch();
      if (!ctrl) {
        attempt = 0;
        void run();
      }
    };
    const onOffline = () => {
      ctrl?.abort(new DOMException('offline', 'AbortError'));
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') resume();
    };
    window.addEventListener('online', resume);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisible);
    void run();
    return () => {
      stopped = true;
      clearTimeout(retry);
      clearTimeout(stall);
      ctrl?.abort();
      window.removeEventListener('online', resume);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [id, qc, withTracking]);

  return { order, live, tracking, lastEventAt, lastActivityAt };
}
