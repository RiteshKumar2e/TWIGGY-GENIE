import { Link, useParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Clock, Map as MapIcon, MapPin, Radio } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { useLiveOrder } from '../lib/useLiveOrder';
import { qk } from '../lib/queries';
import type { Order } from '../lib/types';
import { allergenLabel, dateTime, DIET_LABEL, inr, STATUS_LABEL, time } from '../lib/format';
import { OrderTimeline } from '../components/OrderTimeline';
import { Badge, Button, ErrorNote, Spinner, VegMark } from '../components/ui';
import { useRef } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { useGSAP } from '../animations/gsap/presets';
import { successTimeline } from '../animations/gsap/transitions';

/** Live order tracking: initial fetch, then real order_events pushed over SSE. */
export function OrderPage() {
  const { id = '' } = useParams();
  const qc = useQueryClient();
  const { order, live } = useLiveOrder(id);

  const cancel = useMutation({
    mutationFn: () => api<Order>(`/api/orders/${id}/cancel`, { method: 'POST', json: {} }),
    onSuccess: (o) => qc.setQueryData(qk.order(id), o),
  });

  const successRef = useRef<HTMLDivElement>(null);
  const justPlaced = Boolean(order.data && order.data.status === 'PLACED' && Date.now() - Date.parse(order.data.placed_at) < 120_000);
  useGSAP(() => { if (justPlaced && successRef.current) successTimeline(successRef.current); }, { dependencies: [justPlaced] });

  if (order.isLoading) return <Spinner label="Loading order…" />;
  if (order.error || !order.data) return <div className="mx-auto max-w-3xl p-6"><ErrorNote>{errorMessage(order.error)}</ErrorNote></div>;
  const o = order.data;

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 md:px-6">
      <Link to="/orders" className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-ink"><ArrowLeft className="size-4" />All orders</Link>
      {justPlaced && (
        <div ref={successRef} className="mb-6 flex items-center gap-3 rounded-lg border border-success/25 bg-success-soft px-4 py-3" role="status">
          <CheckCircle2 data-success-check className="size-6 shrink-0 text-success" />
          <div>
            <div data-success-line className="font-medium text-ink">Order confirmed</div>
            <div data-success-line className="text-sm text-ink-soft">The restaurant has your order. Updates appear here as it moves along.</div>
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">Order {o.order_id.slice(-8)}</p>
          <h1 className="text-2xl text-ink">{STATUS_LABEL[o.status]}</h1>
          <p className="mt-1 text-sm text-muted">{o.restaurant?.name} · placed {dateTime(o.placed_at)}</p>
        </div>
        <div className="flex items-center gap-3">
          {live && o.status !== 'DELIVERED' && o.status !== 'CANCELLED' && <span className="inline-flex items-center gap-1.5 text-xs text-success"><Radio className="size-3.5" />Live updates</span>}
          {o.status !== 'CANCELLED' && (
            <Link to={`/orders/${o.order_id}/track`} className="inline-flex items-center gap-1.5 rounded-md bg-brand px-3 py-1.5 text-sm text-white hover:bg-brand-deep">
              <MapIcon className="size-4" />{o.status === 'DELIVERED' ? 'View route' : 'Track on map'}
            </Link>
          )}
        </div>
      </div>

      <div className="mt-6 grid gap-6 md:grid-cols-[1fr_1.1fr]">
        <div className="card space-y-5 p-5">
          {o.estimated_delivery_at && o.status !== 'CANCELLED' && o.status !== 'DELIVERED' && (
            <div className="rounded-lg bg-subtle/70 p-3">
              <div className="flex items-center gap-1.5 text-xs text-muted"><Clock className="size-3.5" />Estimated arrival</div>
              <div className="text-xl font-semibold text-ink">{time(o.estimated_delivery_at)}</div>
              <div className="text-xs text-muted">about {o.eta_minutes} min from placing · estimate, not a guarantee</div>
            </div>
          )}
          <OrderTimeline status={o.status} events={o.events} />
          {o.cancellable && (
            <div className="border-t border-line pt-4">
              <Button variant="danger" className="w-full" loading={cancel.isPending} onClick={() => { if (confirm('Cancel this order?')) cancel.mutate(); }}>Cancel order</Button>
              {cancel.error && <div className="mt-2"><ErrorNote>{errorMessage(cancel.error)}</ErrorNote></div>}
              <p className="mt-2 text-center text-xs text-muted">Orders can be cancelled until the restaurant starts preparing.</p>
            </div>
          )}
        </div>
        <div className="card space-y-4 p-5">
          <ul className="divide-y divide-line/70">
            {o.items.map((i) => (
              <li key={i.dish_id} className="flex items-center gap-3 py-2 text-sm">
                <VegMark type={i.veg_type} />
                <span className="flex-1 text-ink">{i.name} <span className="text-muted">× {i.quantity}</span></span>
                <span className="tabular-nums">{inr(i.line_total)}</span>
              </li>
            ))}
          </ul>
          <dl className="space-y-1 border-t border-line pt-3 text-sm text-ink-soft">
            <div className="flex justify-between"><dt>Item total</dt><dd>{inr(o.subtotal)}</dd></div>
            <div className="flex justify-between"><dt>Delivery fee</dt><dd>{inr(o.delivery_fee)}</dd></div>
            <div className="flex justify-between"><dt>Platform fee</dt><dd>{inr(o.platform_fee)}</dd></div>
            <div className="flex justify-between pt-1 text-base font-semibold text-ink"><dt>Paid</dt><dd>{inr(o.total)}</dd></div>
          </dl>
          <div className="space-y-2 border-t border-line pt-3 text-xs text-muted">
            <div className="flex items-center gap-1.5"><MapPin className="size-3.5" />{o.delivery_address ?? o.delivery_city}</div>
            <div className="flex flex-wrap gap-1.5"><Badge tone="success">{DIET_LABEL[o.diet_applied]}</Badge>{o.allergens_applied.map((a) => <Badge key={a} tone="danger">No {allergenLabel(a)}</Badge>)}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
