import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Banknote, CheckCircle2, Clock, CreditCard, Map as MapIcon, MapPin, Phone, Radio, ReceiptText, Smartphone, StickyNote, WifiOff } from 'lucide-react';
import { errorMessage } from '../lib/api';
import { useLiveOrder } from '../lib/useLiveOrder';
import { dateTime, inr, STATUS_LABEL, time } from '../lib/format';
import { ADDRESS_LABEL, METHOD_LABEL, PAYMENT_STATUS_LABEL, PAYMENT_STATUS_TONE, paymentResultMessage } from '../lib/payments';
import type { PaymentMethod } from '../lib/types';
import { OrderTimeline } from '../components/OrderTimeline';
import { PayAtDoor } from '../components/PayAtDoor';
import { Badge, Button, ErrorNote, Spinner, VegMark } from '../components/ui';
import { useGSAP } from '../animations/gsap/presets';
import { successTimeline } from '../animations/gsap/transitions';

const DeliveryMap = lazy(() => import('../components/DeliveryMap').then((m) => ({ default: m.DeliveryMap })));
const METHOD_ICON: Record<PaymentMethod, typeof Smartphone> = { upi_demo: Smartphone, card_demo: CreditCard, cod_demo: Banknote };

/**
 * Shown right after checkout. Everything here is the server's order record, kept live over the
 * same authenticated SSE stream as the order and tracking pages.
 */
export function OrderConfirmedPage() {
  const { id = '' } = useParams();
  const { order, live, tracking, lastEventAt } = useLiveOrder(id, { tracking: true });
  const heroRef = useRef<HTMLDivElement>(null);
  const loaded = Boolean(order.data);
  useGSAP(() => { if (loaded && heroRef.current) successTimeline(heroRef.current); }, { dependencies: [loaded] });
  const now = useNow(5000);

  if (order.isLoading) return <Spinner label="Loading your order…" />;
  if (order.error || !order.data) return <div className="mx-auto max-w-3xl p-6"><ErrorNote>{errorMessage(order.error)}</ErrorNote></div>;
  const o = order.data;
  const pay = o.payment ?? null;
  const Icon = pay ? METHOD_ICON[pay.method] : ReceiptText;
  const done = o.status === 'DELIVERED' || o.status === 'CANCELLED';
  const t = tracking.data;
  // Kept after delivery too, so the hand-over at the door can be seen.
  const showMap = (o.status === 'OUT_FOR_DELIVERY' || o.status === 'DELIVERED') && t && t.route && t.state !== 'unavailable';
  const stale = !done && !live && lastEventAt !== null && now - lastEventAt > 20_000;

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 md:px-6">
      <div ref={heroRef} className="card overflow-hidden">
        <div className="flex flex-col gap-4 bg-brand-soft/70 p-5 sm:flex-row sm:items-center md:p-6" role="status">
          <CheckCircle2 data-success-check className="size-12 shrink-0 text-success" />
          <div className="min-w-0 flex-1">
            <p data-success-line className="eyebrow">Order {o.order_id}</p>
            <h1 data-success-line className="text-2xl text-ink">{o.status === 'CANCELLED' ? 'Order cancelled' : 'Order placed'}</h1>
            <p data-success-line className="mt-1 text-sm text-ink-soft">{o.restaurant?.name} · {dateTime(o.placed_at)}</p>
          </div>
          {o.status !== 'CANCELLED' && (
            <Link to={`/orders/${o.order_id}/track`} className="shrink-0"><Button size="lg"><MapIcon className="size-4" />Track order</Button></Link>
          )}
        </div>
        {pay && (
          <div className={`flex items-start gap-3 border-t border-line px-5 py-4 md:px-6 ${pay.method === 'cod_demo' ? 'bg-warning-soft/50' : 'bg-success-soft/50'}`}>
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-surface text-ink-soft"><Icon className="size-5" /></span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-ink">{METHOD_LABEL[pay.method]}</span>
                <Badge tone={PAYMENT_STATUS_TONE[pay.status]}>{PAYMENT_STATUS_LABEL[pay.status]}</Badge>
              </div>
              <p className="mt-0.5 text-sm text-ink-soft">
                {pay.status === 'SIMULATED_SUCCESS' || pay.status === 'PAYMENT_DUE' ? paymentResultMessage(pay.method) : pay.status_message}
              </p>
            </div>
            <span className="shrink-0 text-lg font-semibold tabular-nums text-ink">{inr(pay.amount)}</span>
          </div>
        )}
      </div>

      <div className="mt-6 grid gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
        <div className="space-y-6">
          <div className="card space-y-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-ink">{STATUS_LABEL[o.status] ?? o.status}</h2>
              {!done && (live
                ? <span className="inline-flex items-center gap-1.5 text-xs text-success"><Radio className="size-3.5" />Live updates</span>
                : <span className="inline-flex items-center gap-1.5 text-xs text-warning"><WifiOff className="size-3.5" />Reconnecting…</span>)}
            </div>
            {stale && <p className="rounded-lg bg-warning-soft px-3 py-2 text-xs text-warning">Updates paused; showing the last known status. Reconnecting automatically.</p>}
            {o.estimated_delivery_at && !done && (
              <div className="rounded-lg bg-subtle/70 p-3">
                <div className="flex items-center gap-1.5 text-xs text-muted"><Clock className="size-3.5" />Estimated arrival</div>
                <div className="text-xl font-semibold text-ink">{time(o.estimated_delivery_at)}</div>
                <div className="text-xs text-muted">
                  {t?.eta_minutes != null && o.status === 'OUT_FOR_DELIVERY' ? `Rider about ${t.eta_minutes} min away · ` : `About ${o.eta_minutes} min from placing · `}estimate
                </div>
              </div>
            )}
            <OrderTimeline status={o.status} events={o.events} payment={o.payment} />
            <PayAtDoor order={o} tracking={t} />
          </div>

          {showMap && (
            <div className="card overflow-hidden">
              <div className="h-72"><Suspense fallback={<Spinner label="Loading map…" />}><DeliveryMap tracking={t} /></Suspense></div>
              <p className="px-4 py-2 text-xs text-muted">Simulated rider following the road route, not live GPS.</p>
            </div>
          )}
          {!showMap && !done && o.status !== 'OUT_FOR_DELIVERY' && (
            <p className="text-xs text-muted">The map appears here once your order is out for delivery.</p>
          )}
        </div>

        <div className="card space-y-4 p-5">
          <h2 className="text-base font-semibold text-ink">Order summary</h2>
          <ul className="divide-y divide-line/70">
            {o.items.map((i) => (
              <li key={i.dish_id} className="flex items-center gap-3 py-2 text-sm">
                <VegMark type={i.veg_type} />
                <span className="min-w-0 flex-1 text-ink">{i.name} <span className="text-muted">× {i.quantity}</span></span>
                <span className="tabular-nums">{inr(i.line_total)}</span>
              </li>
            ))}
          </ul>
          <dl className="space-y-1 border-t border-line pt-3 text-sm text-ink-soft">
            <div className="flex justify-between"><dt>Item total</dt><dd className="tabular-nums">{inr(o.subtotal)}</dd></div>
            {o.delivery_fee > 0 && <div className="flex justify-between"><dt>Delivery fee</dt><dd className="tabular-nums">{inr(o.delivery_fee)}</dd></div>}
            {o.platform_fee > 0 && <div className="flex justify-between"><dt>Platform fee</dt><dd className="tabular-nums">{inr(o.platform_fee)}</dd></div>}
            {(o.tax ?? 0) > 0 && <div className="flex justify-between"><dt>Taxes</dt><dd className="tabular-nums">{inr(o.tax)}</dd></div>}
            <div className="flex justify-between pt-1 text-base font-semibold text-ink"><dt>Total</dt><dd className="tabular-nums">{inr(o.total)}</dd></div>
          </dl>
          <div className="space-y-1.5 border-t border-line pt-3 text-sm">
            <div className="text-xs font-medium text-muted">Delivering to</div>
            <div className="flex items-start gap-1.5 text-ink-soft">
              <MapPin className="mt-0.5 size-4 shrink-0" />
              <span>
                {o.delivery_details?.label && <strong className="font-medium text-ink">{ADDRESS_LABEL[o.delivery_details.label]} · </strong>}
                {o.delivery_address ? `${o.delivery_address}, ` : ''}{o.delivery_city}
              </span>
            </div>
            {o.delivery_details?.recipient_name && (
              <div className="flex flex-wrap gap-x-3 pl-5 text-xs text-muted">
                <span>{o.delivery_details.recipient_name}</span>
                {o.delivery_details.phone && <span className="inline-flex items-center gap-1"><Phone className="size-3" />{o.delivery_details.phone}</span>}
                {o.delivery_details.instructions && <span className="inline-flex items-center gap-1"><StickyNote className="size-3" />{o.delivery_details.instructions}</span>}
              </div>
            )}
          </div>
          <div className="flex flex-wrap gap-2 border-t border-line pt-4">
            <Link to={`/orders/${o.order_id}`}><Button variant="secondary">Order details</Button></Link>
            <Link to="/orders"><Button variant="ghost">All orders</Button></Link>
          </div>
        </div>
      </div>
    </div>
  );
}

function useNow(everyMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}
