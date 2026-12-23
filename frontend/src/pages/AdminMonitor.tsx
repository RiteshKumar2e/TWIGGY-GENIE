/**
 * Admin monitoring pages: live deliveries on one map, the guardrail (refusal) monitor and the
 * review queue for restaurant descriptions that contain instruction-like text.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import maplibregl, { type GeoJSONSource, type Map as MLMap, type Marker } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Bike, CheckCircle2, ShieldAlert, ShieldCheck, Store } from 'lucide-react';
import { adminApi, errorMessage } from '../lib/api';
import { PageHeader } from '../components/DashboardShell';
import { Badge, Button, EmptyState, ErrorNote, Spinner } from '../components/ui';
import { loadStyle, quietMissingImages } from '../components/DeliveryMap';
import { along, cumulativeKm, distanceAtProgress, liveProgress, timeProfile, type LngLat } from '../lib/route';
import { dateTime, inr, STATUS_LABEL } from '../lib/format';
import type { OrderStatus, Payment, PaymentMethod, PaymentStatus, TrackingState } from '../lib/types';
import { METHOD_LABEL, PAYMENT_STATUS_LABEL, PAYMENT_STATUS_TONE } from '../lib/payments';
import { BarSeriesCard, Pager, StatCard } from './Admin';

/* ------------------------------------------------------------------------------------------ */
/* Live deliveries                                                                              */
/* ------------------------------------------------------------------------------------------ */

type LiveDelivery = {
  order_id: string;
  status: OrderStatus;
  state: TrackingState;
  total: number;
  placed_at: string;
  city: string;
  customer: { name: string | null; email: string | null };
  restaurant: { name: string; lat: number; lng: number } | null;
  destination: { lat: number; lng: number } | null;
  approximate_destination: boolean;
  route: { distance_km: number; coordinates: Array<[number, number]> } | null;
  rider: { lat: number; lng: number; bearing: number; progress: number } | null;
  remaining_distance_km: number | null;
  eta_minutes: number | null;
  dispatched_at: string | null;
  leg_seconds: number;
  notice: string | null;
  computed_at: string;
};
type LiveData = { generated_at: string; counts: { on_the_road: number; preparing: number; placed: number }; deliveries: LiveDelivery[] };

const STATE_TONE: Record<string, 'brand' | 'warning' | 'success' | 'neutral'> = { in_transit: 'brand', arriving: 'success', awaiting_dispatch: 'warning' };

/** Prepared per route once: cumulative km and the time profile, the same maths as the customer map. */
type Prepared = { d: LiveDelivery; route: LngLat[]; cum: number[]; profile: number[] };

function riderEl(): HTMLDivElement {
  const el = document.createElement('div');
  el.className = 'grid size-8 place-items-center rounded-full border-2 border-white bg-brand text-white shadow-lg';
  el.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l6 16-6-4-6 4z"/></svg>';
  el.style.cursor = 'pointer';
  return el;
}
function dotEl(color: string, size = 12): HTMLDivElement {
  const el = document.createElement('div');
  el.style.cssText = `width:${size}px;height:${size}px;border-radius:9999px;background:${color};border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.35)`;
  return el;
}

function LiveMap({ deliveries, focus, onSelect }: { deliveries: LiveDelivery[]; focus: string | null; onSelect: (id: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<MLMap | null>(null);
  const [ready, setReady] = useState(false);
  const markers = useRef(new Map<string, { rider?: Marker; pins: Marker[] }>());
  const prepared = useRef<Prepared[]>([]);
  const offset = useRef(0);
  const fitted = useRef(false);

  useEffect(() => {
    let cancelled = false;
    let m: MLMap | null = null;
    void loadStyle().then((style) => {
      if (cancelled || !box.current) return;
      m = new maplibregl.Map({ container: box.current, style, center: [78.9, 21.5], zoom: 4, attributionControl: { compact: true } });
      quietMissingImages(m);
      m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
      m.on('load', () => {
        m!.addSource('routes', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        m!.addLayer({ id: 'routes-casing', type: 'line', source: 'routes', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 7, 'line-opacity': 0.9 } });
        m!.addLayer({ id: 'routes-line', type: 'line', source: 'routes', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['case', ['get', 'focus'], '#e2552b', '#f0a080'], 'line-width': ['case', ['get', 'focus'], 5, 3.5] } });
        map.current = m;
        setReady(true);
      });
    });
    return () => {
      cancelled = true;
      map.current = null;
      m?.remove();
    };
  }, []);

  // Sync routes and pins whenever the data or focus changes.
  useEffect(() => {
    const m = map.current;
    if (!ready || !m) return;
    const latest = deliveries[0]?.computed_at;
    if (latest) offset.current = Date.parse(latest) - Date.now();
    prepared.current = deliveries.filter((d) => d.route && d.route.coordinates.length > 1).map((d) => {
      const route = d.route!.coordinates as LngLat[];
      const cum = cumulativeKm(route);
      return { d, route, cum, profile: timeProfile(route, cum) };
    });
    (m.getSource('routes') as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: prepared.current.map((p) => ({ type: 'Feature', properties: { id: p.d.order_id, focus: p.d.order_id === focus }, geometry: { type: 'LineString', coordinates: p.route } })),
    });

    const seen = new Set<string>();
    for (const d of deliveries) {
      seen.add(d.order_id);
      let entry = markers.current.get(d.order_id);
      if (!entry) {
        const pins: Marker[] = [];
        if (d.restaurant) pins.push(new maplibregl.Marker({ element: dotEl('#1f2937') }).setLngLat([d.restaurant.lng, d.restaurant.lat]).setPopup(new maplibregl.Popup({ offset: 10 }).setText(d.restaurant.name)).addTo(m));
        if (d.destination) pins.push(new maplibregl.Marker({ element: dotEl('#16a34a') }).setLngLat([d.destination.lng, d.destination.lat]).addTo(m));
        entry = { pins };
        markers.current.set(d.order_id, entry);
      }
      const onRoad = d.state === 'in_transit' || d.state === 'arriving' || d.state === 'at_door';
      if (onRoad && !entry.rider && d.rider) {
        const el = riderEl();
        el.addEventListener('click', () => onSelect(d.order_id));
        entry.rider = new maplibregl.Marker({ element: el, rotationAlignment: 'map' }).setLngLat([d.rider.lng, d.rider.lat]).addTo(m);
      }
      if (!onRoad && entry.rider) {
        entry.rider.remove();
        entry.rider = undefined;
      }
    }
    for (const [id, entry] of markers.current) {
      if (seen.has(id)) continue;
      entry.rider?.remove();
      entry.pins.forEach((p) => p.remove());
      markers.current.delete(id);
    }

    if (!fitted.current && deliveries.length) {
      const b = new maplibregl.LngLatBounds();
      for (const d of deliveries) {
        if (d.restaurant) b.extend([d.restaurant.lng, d.restaurant.lat]);
        if (d.destination) b.extend([d.destination.lng, d.destination.lat]);
      }
      if (!b.isEmpty()) m.fitBounds(b, { padding: 60, maxZoom: 14, duration: 0 });
      fitted.current = true;
    }
  }, [deliveries, focus, ready, onSelect]);

  // Fly to the selected delivery.
  useEffect(() => {
    const m = map.current;
    const d = deliveries.find((x) => x.order_id === focus);
    if (!ready || !m || !d) return;
    const b = new maplibregl.LngLatBounds();
    for (const c of d.route?.coordinates ?? []) b.extend(c);
    if (d.restaurant) b.extend([d.restaurant.lng, d.restaurant.lat]);
    if (d.destination) b.extend([d.destination.lng, d.destination.lat]);
    if (!b.isEmpty()) m.fitBounds(b, { padding: 70, maxZoom: 15, duration: 900 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, ready]);

  // Move every rider smoothly between server updates, using the customer map's timing.
  useEffect(() => {
    if (!ready) return;
    let raf = 0;
    const tick = () => {
      for (const p of prepared.current) {
        const rider = markers.current.get(p.d.order_id)?.rider;
        if (!rider) continue;
        const progress = liveProgress(p.d, offset.current);
        if (progress === null) continue;
        const km = distanceAtProgress(p.cum, p.profile, progress);
        const total = p.cum[p.cum.length - 1] || 1;
        const at = along(p.route, p.cum, km / total);
        rider.setLngLat(at.point).setRotation(at.bearing);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [ready]);

  return <div ref={box} className="h-[460px] w-full overflow-hidden rounded-xl border border-line bg-subtle lg:h-[560px]" aria-label="Map of live deliveries" />;
}

export function AdminLiveDeliveries() {
  const [focus, setFocus] = useState<string | null>(null);
  const data = useQuery({
    queryKey: ['admin-live-deliveries'],
    queryFn: () => adminApi<LiveData>('/api/admin/deliveries/live'),
    refetchInterval: 10_000,
  });
  const deliveries = useMemo(() => data.data?.deliveries ?? [], [data.data]);

  if (data.isLoading) return <Spinner />;
  if (data.error) return <ErrorNote>{errorMessage(data.error)}</ErrorNote>;
  const counts = data.data!.counts;

  return (
    <div>
      <PageHeader
        eyebrow="Operations"
        title="Live deliveries"
        description="Every open order on one map. Rider positions are simulated from the route and dispatch time, the same as the customer's tracking page; this is not rider GPS."
        actions={<span className="inline-flex items-center gap-2 text-xs text-muted"><span className="size-2 animate-pulse rounded-full bg-success" />Refreshes every 10 s</span>}
      />
      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatCard label="On the road" value={String(counts.on_the_road)} />
        <StatCard label="Being prepared" value={String(counts.preparing)} />
        <StatCard label="Waiting for the restaurant" value={String(counts.placed)} />
        <StatCard label="Open orders" value={String(deliveries.length)} />
      </div>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <LiveMap deliveries={deliveries} focus={focus} onSelect={setFocus} />
        <div className="card max-h-[560px] divide-y divide-line overflow-y-auto">
          {deliveries.length === 0 ? (
            <EmptyState icon={<Bike className="size-8" />} title="No open orders right now">New orders appear here as soon as they are placed.</EmptyState>
          ) : deliveries.map((d) => (
            <button
              key={d.order_id}
              type="button"
              onClick={() => setFocus(d.order_id)}
              className={`block w-full px-4 py-3 text-left transition-colors hover:bg-subtle/70 ${focus === d.order_id ? 'bg-brand/5' : ''}`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-sm font-medium text-ink">{d.restaurant?.name ?? 'Restaurant'}</span>
                <Badge tone={STATE_TONE[d.state] ?? 'neutral'}>{STATUS_LABEL[d.status] ?? d.status}</Badge>
              </div>
              <div className="mt-1 truncate text-xs text-muted">
                {d.customer.name ?? d.customer.email ?? 'Customer'} · {d.city} · {inr(d.total)}
              </div>
              <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-ink-soft">
                {d.eta_minutes !== null && <span>ETA {d.eta_minutes} min</span>}
                {d.remaining_distance_km !== null && <span>{d.remaining_distance_km.toFixed(1)} km left</span>}
                {d.approximate_destination && <span className="text-warning">City-centre drop point</span>}
                {!d.route && d.notice && <span className="text-warning">{d.notice}</span>}
              </div>
            </button>
          ))}
        </div>
      </div>
      <p className="mt-3 text-xs text-muted">Dark dot: restaurant · green dot: drop point · orange arrow: rider. Select an order to zoom to it.</p>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------ */
/* Guardrail monitor                                                                            */
/* ------------------------------------------------------------------------------------------ */

type Confirmations = { previews_issued: number; orders_placed: number; expired_unused: number; high_value_previews: number; high_value_refused_by_customer: number };
type GuardrailData =
  | {
      available: true;
      days: number;
      total: number;
      by_code: Array<{ code: string; count: number }>;
      by_channel: Array<{ channel: string; count: number }>;
      by_day: Array<{ day: string; count: number }>;
      recent: Array<{ id: string; code: string; channel: string; tool: string | null; message: string; at: string; customer_email: string | null; details: unknown }>;
      confirmations: Confirmations;
    }
  | { available: false; days: number; reason: string; confirmations: Confirmations };

const CODE_LABEL: Record<string, string> = {
  ALLERGEN_VIOLATION: 'Allergen blocked',
  ALLERGEN_INFO_MISSING: 'Allergen info missing',
  DIET_VIOLATION: 'Diet blocked',
  DIET_RELAXATION_REJECTED: 'Diet relaxation refused',
  BUDGET_EXCEEDED: 'Over budget',
  HIGH_VALUE_CONFIRMATION_REQUIRED: 'High-value check needed',
  CONFIRMATION_REQUIRED: 'No confirmation',
  CONFIRMATION_INVALID: 'Bad confirmation',
  CONFIRMATION_EXPIRED: 'Confirmation expired',
  CONFIRMATION_USED: 'Confirmation reused',
  CART_CHANGED: 'Cart changed after preview',
  RESTAURANT_CLOSED: 'Restaurant closed',
  NOT_CANCELLABLE: 'Not cancellable',
};
const CHANNEL_LABEL: Record<string, string> = { genie: 'Genie chat', mcp: 'MCP clients', web: 'Web app' };
const SAFETY = new Set(['ALLERGEN_VIOLATION', 'ALLERGEN_INFO_MISSING', 'DIET_VIOLATION', 'DIET_RELAXATION_REJECTED']);

export function AdminGuardrails() {
  const [days, setDays] = useState(14);
  const [code, setCode] = useState('');
  const [channel, setChannel] = useState('');
  const data = useQuery({
    queryKey: ['admin-guardrails', days, code, channel],
    queryFn: () => adminApi<GuardrailData>(`/api/admin/guardrails?days=${days}${code ? `&code=${code}` : ''}${channel ? `&channel=${channel}` : ''}`),
    refetchInterval: 30_000,
  });

  const header = (
    <PageHeader
      eyebrow="Safety"
      title="Guardrail monitor"
      description="Every time the server refused an action: allergen and diet blocks, budget limits and order confirmations, from Genie, MCP clients and the web app."
      actions={
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} className="h-9 rounded-lg border border-line bg-surface px-3 text-sm" aria-label="Time range">
          {[1, 7, 14, 30, 90].map((d) => <option key={d} value={d}>Last {d === 1 ? '24 hours' : `${d} days`}</option>)}
        </select>
      }
    />
  );
  if (data.isLoading) return <div>{header}<Spinner /></div>;
  if (data.error) return <div>{header}<ErrorNote>{errorMessage(data.error)}</ErrorNote></div>;
  const g = data.data!;
  const c = g.confirmations;

  return (
    <div>
      {header}
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <StatCard label="Order previews" value={String(c.previews_issued)} hint="Confirmation tokens issued" />
        <StatCard label="Orders placed" value={String(c.orders_placed)} hint={c.previews_issued ? `${Math.round((c.orders_placed / c.previews_issued) * 100)}% of previews` : undefined} />
        <StatCard label="Expired unused" value={String(c.expired_unused)} hint="Customer never confirmed" />
        <StatCard label="High-value previews" value={String(c.high_value_previews)} hint="Needed an extra check-in" />
        <StatCard label="High-value refused" value={String(c.high_value_refused_by_customer)} hint="Customer said no" />
      </div>

      {!g.available ? (
        <div className="card p-5">
          <div className="flex items-start gap-3">
            <ShieldAlert className="mt-0.5 size-5 text-warning" />
            <div>
              <h2 className="text-sm font-semibold text-ink">Refusal log not available</h2>
              <p className="mt-1 text-sm text-muted">{g.reason}</p>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="mb-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
            <BarSeriesCard
              title="Refusals per day"
              subtitle={`${g.total} in the last ${g.days} days${code || channel ? ' (filtered)' : ''}`}
              items={g.by_day.map((d) => ({ label: d.day, value: d.count, title: `${d.day}: ${d.count}` }))}
              formatValue={(v) => String(v)}
              emptyText="No refusals in this period."
            />
            <div className="card p-5">
              <h2 className="text-base font-semibold text-ink">By channel</h2>
              <div className="mt-3 space-y-2">
                {['genie', 'mcp', 'web'].map((ch) => {
                  const n = g.by_channel.find((x) => x.channel === ch)?.count ?? 0;
                  return (
                    <button key={ch} type="button" onClick={() => setChannel(channel === ch ? '' : ch)} className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-sm ${channel === ch ? 'border-brand bg-brand/5' : 'border-line hover:bg-subtle/60'}`}>
                      <span>{CHANNEL_LABEL[ch]}</span>
                      <span className="tabular-nums font-medium">{n}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="card mb-5 p-5">
            <h2 className="text-base font-semibold text-ink">By reason</h2>
            {g.by_code.length === 0 ? <p className="mt-2 text-sm text-muted">Nothing refused in this period.</p> : (
              <div className="mt-3 flex flex-wrap gap-2">
                {g.by_code.map((x) => (
                  <button key={x.code} type="button" onClick={() => setCode(code === x.code ? '' : x.code)} className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm ${code === x.code ? 'border-brand bg-brand/5' : 'border-line hover:bg-subtle/60'}`}>
                    {SAFETY.has(x.code) && <ShieldCheck className="size-3.5 text-success" />}
                    {CODE_LABEL[x.code] ?? x.code}
                    <span className="tabular-nums font-semibold">{x.count}</span>
                  </button>
                ))}
              </div>
            )}
            {(code || channel) && <button type="button" onClick={() => { setCode(''); setChannel(''); }} className="mt-3 text-xs font-medium text-brand">Clear filters</button>}
          </div>

          <div className="card divide-y divide-line">
            <div className="px-5 py-3 text-sm font-semibold text-ink">Latest refusals</div>
            {g.recent.length === 0 ? <EmptyState title="No refusals match" /> : g.recent.map((e) => (
              <div key={e.id} className="px-5 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Badge tone={SAFETY.has(e.code) ? 'success' : 'warning'}>{CODE_LABEL[e.code] ?? e.code}</Badge>
                    <span className="text-xs text-muted">{CHANNEL_LABEL[e.channel] ?? e.channel}{e.tool ? ` · ${e.tool}` : ''}</span>
                  </div>
                  <time className="text-xs text-muted">{dateTime(e.at)}</time>
                </div>
                <p className="mt-1 text-sm text-ink-soft">{e.message}</p>
                {e.customer_email && <p className="mt-0.5 text-xs text-muted">{e.customer_email}</p>}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------------------------ */
/* Flagged restaurant descriptions                                                              */
/* ------------------------------------------------------------------------------------------ */

type FlaggedData = {
  scanned: number;
  flagged: number;
  reviewed: number;
  items: Array<{
    restaurant_id: string;
    name: string;
    city: string;
    cuisine: string;
    active: boolean;
    original: string;
    removed: Array<{ sentence: string; patterns: string[] }>;
    shown_to_model: string;
    review: { by: string | null; at: string; note: string | null; changed_since: boolean } | null;
  }>;
};

/** The original text with the removed sentences highlighted. */
function Highlighted({ text, removed }: { text: string; removed: string[] }) {
  const parts: Array<{ t: string; hit: boolean }> = [];
  let rest = text;
  while (rest) {
    let best: { i: number; s: string } | null = null;
    for (const s of removed) {
      const i = rest.indexOf(s);
      if (i >= 0 && s && (!best || i < best.i)) best = { i, s };
    }
    if (!best) {
      parts.push({ t: rest, hit: false });
      break;
    }
    if (best.i) parts.push({ t: rest.slice(0, best.i), hit: false });
    parts.push({ t: best.s, hit: true });
    rest = rest.slice(best.i + best.s.length);
  }
  return <>{parts.map((p, i) => (p.hit ? <mark key={i} className="rounded bg-danger-soft px-0.5 text-danger line-through decoration-danger/50">{p.t}</mark> : <span key={i}>{p.t}</span>))}</>;
}

export function AdminFlaggedDescriptions() {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<'open' | 'all'>('open');
  const data = useQuery({ queryKey: ['admin-flagged'], queryFn: () => adminApi<FlaggedData>('/api/admin/restaurants/flagged') });
  const review = useMutation({
    mutationFn: (id: string) => adminApi(`/api/admin/restaurants/${id}/description-review`, { method: 'POST', json: {} }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-flagged'] }),
  });

  if (data.isLoading) return <Spinner />;
  if (data.error) return <ErrorNote>{errorMessage(data.error)}</ErrorNote>;
  const d = data.data!;
  const isDone = (i: FlaggedData['items'][number]) => Boolean(i.review && !i.review.changed_since);
  const items = filter === 'open' ? d.items.filter((i) => !isDone(i)) : d.items;

  return (
    <div>
      <PageHeader
        eyebrow="Safety"
        title="Flagged descriptions"
        description="Restaurant descriptions are untrusted text. Sentences that read like instructions to the AI are removed before Genie sees them. Review what was removed here; the stored description is left unchanged."
      />
      <div className="mb-5 grid grid-cols-3 gap-3">
        <StatCard label="Restaurants scanned" value={String(d.scanned)} />
        <StatCard label="Flagged" value={String(d.flagged)} />
        <StatCard label="Reviewed" value={`${d.reviewed} / ${d.flagged}`} />
      </div>
      <div className="mb-4 inline-flex rounded-lg border border-line p-0.5 text-sm">
        {(['open', 'all'] as const).map((f) => (
          <button key={f} type="button" onClick={() => setFilter(f)} className={`rounded-md px-3 py-1.5 ${filter === f ? 'bg-brand text-surface' : 'text-ink-soft hover:bg-subtle'}`}>
            {f === 'open' ? `Needs review (${d.flagged - d.reviewed})` : `All flagged (${d.flagged})`}
          </button>
        ))}
      </div>
      {review.error && <div className="mb-3"><ErrorNote>{errorMessage(review.error)}</ErrorNote></div>}
      {items.length === 0 ? (
        <div className="card"><EmptyState icon={<CheckCircle2 className="size-8" />} title={filter === 'open' ? 'All flagged descriptions are reviewed' : 'No descriptions are flagged'} /></div>
      ) : (
        <div className="space-y-4">
          {items.map((i) => (
            <div key={i.restaurant_id} className="card p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <Store className="size-4 text-muted" />
                    <h2 className="text-base font-semibold text-ink">{i.name}</h2>
                    {!i.active && <Badge>Inactive</Badge>}
                  </div>
                  <p className="mt-0.5 text-xs text-muted">{i.city} · {i.cuisine} · {i.removed.length} sentence{i.removed.length === 1 ? '' : 's'} removed</p>
                </div>
                {isDone(i) ? (
                  <Badge tone="success">Reviewed{i.review?.by ? ` by ${i.review.by}` : ''} · {dateTime(i.review!.at)}</Badge>
                ) : (
                  <div className="flex items-center gap-2">
                    {i.review?.changed_since && <Badge tone="warning">Changed since last review</Badge>}
                    <Button size="sm" loading={review.isPending && review.variables === i.restaurant_id} onClick={() => review.mutate(i.restaurant_id)}>Mark reviewed</Button>
                  </div>
                )}
              </div>
              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <div>
                  <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted">Stored description</div>
                  <p className="rounded-lg border border-line bg-subtle/50 p-3 text-sm leading-relaxed text-ink-soft"><Highlighted text={i.original} removed={i.removed.map((r) => r.sentence)} /></p>
                </div>
                <div>
                  <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted">What Genie sees</div>
                  <p className="rounded-lg border border-success/25 bg-success-soft/40 p-3 text-sm leading-relaxed text-ink-soft">{i.shown_to_model || <span className="italic text-muted">(nothing left)</span>}</p>
                </div>
              </div>
              <details className="mt-3 text-xs text-muted">
                <summary className="cursor-pointer select-none">Which rules matched</summary>
                <ul className="mt-2 space-y-1">
                  {i.removed.map((r, k) => (
                    <li key={k}><span className="text-ink-soft">“{r.sentence}”</span> · <code className="font-mono">{r.patterns.join(', ')}</code></li>
                  ))}
                </ul>
              </details>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------------------------ */
/* Payments (demo)                                                                              */
/* ------------------------------------------------------------------------------------------ */

type AdminPaymentRow = Payment & { order_id: string; order_status: OrderStatus; restaurant: string; customer_email: string | null; customer_name: string | null };
type AdminPaymentsData = {
  payments: AdminPaymentRow[];
  total: number;
  total_pages: number;
  summary: {
    collected_revenue_paise: number;
    simulated_success_paise: number;
    cod_due_paise: number;
    refunded_simulation_paise: number;
    by_method: Array<{ method: PaymentMethod; label: string; count: number; amount_paise: number }>;
    by_status: Array<{ status: PaymentStatus; count: number; amount_paise: number }>;
    note: string;
  };
};
const rupees = (paise: number) => inr(Math.round(paise / 100));

export function AdminPayments() {
  const [method, setMethod] = useState('');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const data = useQuery({
    queryKey: ['admin-payments', method, status, search, page],
    queryFn: () => adminApi<AdminPaymentsData>(`/api/admin/payments?page=${page}&page_size=25${method ? `&method=${method}` : ''}${status ? `&status=${status}` : ''}${search.trim() ? `&search=${encodeURIComponent(search.trim())}` : ''}`),
  });
  const s = data.data?.summary;

  return (
    <div>
      <PageHeader
        eyebrow="Operations"
        title="Payments (demo)"
        description="Every payment record in the database. All of them are simulations: no money was charged or collected, so amounts here are order values, not revenue."
      />
      {data.error && <ErrorNote>{errorMessage(data.error)}</ErrorNote>}
      {s && (
        <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard label="Collected revenue" value={rupees(s.collected_revenue_paise)} hint="Always ₹0: no real payments exist" />
          <StatCard label="Simulated UPI / card" value={rupees(s.simulated_success_paise)} hint="Marked paid in the demo only" />
          <StatCard label="Cash on Delivery due" value={rupees(s.cod_due_paise)} hint="Never collected by the app" />
          <StatCard label="Refunded (simulated)" value={rupees(s.refunded_simulation_paise)} hint="Cancelled demo payments" />
        </div>
      )}
      <div className="mb-4 flex flex-wrap gap-2">
        <input className="input h-9 max-w-xs text-sm" placeholder="Search order ID or email…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} aria-label="Search payments" />
        <select className="input h-9 w-auto text-sm" value={method} onChange={(e) => { setMethod(e.target.value); setPage(1); }} aria-label="Filter by payment method">
          <option value="">All methods</option>
          {(Object.keys(METHOD_LABEL) as PaymentMethod[]).map((m) => <option key={m} value={m}>{METHOD_LABEL[m]}{s ? ` (${s.by_method.find((x) => x.method === m)?.count ?? 0})` : ''}</option>)}
        </select>
        <select className="input h-9 w-auto text-sm" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="Filter by payment status">
          <option value="">All statuses</option>
          {(Object.keys(PAYMENT_STATUS_LABEL) as PaymentStatus[]).map((x) => <option key={x} value={x}>{PAYMENT_STATUS_LABEL[x]}{s ? ` (${s.by_status.find((y) => y.status === x)?.count ?? 0})` : ''}</option>)}
        </select>
      </div>
      {data.isLoading ? <Spinner /> : (data.data?.payments.length ?? 0) === 0 ? (
        <div className="card"><EmptyState title="No payments match" /></div>
      ) : (
        <div className="card overflow-x-auto">
          <table className="w-full min-w-[860px] text-left text-sm">
            <thead className="border-b border-line bg-bg text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">
              <tr>
                <th className="px-5 py-3">Order</th>
                <th className="px-4 py-3">Customer</th>
                <th className="px-4 py-3">Method</th>
                <th className="px-4 py-3 text-right">Amount</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Simulated</th>
                <th className="px-5 py-3">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {data.data!.payments.map((p) => (
                <tr key={p.payment_id}>
                  <td className="px-5 py-3"><div className="font-mono text-xs text-ink">{p.order_id}</div><div className="text-xs text-muted">{p.restaurant} · {STATUS_LABEL[p.order_status] ?? p.order_status}</div></td>
                  <td className="px-4 py-3 text-xs"><div className="text-ink">{p.customer_name ?? '—'}</div><div className="text-muted">{p.customer_email ?? '—'}</div></td>
                  <td className="px-4 py-3 text-xs text-ink-soft">{METHOD_LABEL[p.method]}<div className="text-muted">via {p.channel}</div></td>
                  <td className="px-4 py-3 text-right font-medium tabular-nums">{rupees(p.amount_paise)}</td>
                  <td className="px-4 py-3"><Badge tone={PAYMENT_STATUS_TONE[p.status]}>{PAYMENT_STATUS_LABEL[p.status]}</Badge></td>
                  <td className="px-4 py-3 text-xs">{p.simulated ? 'Yes · no money moved' : 'No'}</td>
                  <td className="px-5 py-3 text-xs text-muted">{dateTime(p.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager page={page} totalPages={data.data?.total_pages ?? 1} onPage={setPage} />
      {s && <p className="mt-3 text-xs text-muted">{s.note}</p>}
    </div>
  );
}
