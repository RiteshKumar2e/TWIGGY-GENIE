import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, Banknote, Bike, ChefHat, Clock, CreditCard, Info, LockKeyhole, MapPin, Minus, Plus, ShieldCheck, Smartphone, Trash2, XCircle } from 'lucide-react';
import { api, ApiError, errorMessage } from '../lib/api';
import { qk, useAddToCart, useCart } from '../lib/queries';
import type { Cart, CheckoutResult, PaymentMethod, PreviewResponse } from '../lib/types';
import { allergenLabel, DIET_LABEL, inr } from '../lib/format';
import { newIdempotencyKey, PAYMENT_METHODS } from '../lib/payments';
import { AddressBook } from '../components/AddressBook';
import { UpiQrDialog } from '../components/UpiQrDialog';
import { Badge, Button, EmptyState, ErrorNote, Spinner, VegMark } from '../components/ui';

const METHOD_ICON: Record<PaymentMethod, typeof Smartphone> = { upi_demo: Smartphone, card_demo: CreditCard, cod_demo: Banknote };

/** Codes after which the current preview can no longer be used: preview again. */
const STALE_PREVIEW = new Set(['CART_CHANGED', 'CONFIRMATION_EXPIRED', 'CONFIRMATION_USED', 'CONFIRMATION_INVALID', 'PRICE_MISMATCH']);

/**
 * Checkout: the real cart, priced by the server. Every cart or address change produces a fresh
 * preview and confirmation ID; placing uses that ID once, with a demo payment method.
 */
export function CheckoutPage() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const cart = useCart();
  const add = useAddToCart();
  const [method, setMethod] = useState<PaymentMethod>('upi_demo');
  const [simulateFailure, setSimulateFailure] = useState(false);
  const [ack, setAck] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const idemKey = useRef(newIdempotencyKey());

  const version = cart.data?.version;
  const hasItems = (cart.data?.items.length ?? 0) > 0;
  // A preview exists for one cart version only: any change re-keys it, so the confirmation is fresh.
  const preview = useQuery({
    queryKey: ['checkout-preview', cart.data?.cart_id, version],
    queryFn: () => api<PreviewResponse>('/api/orders/preview', { method: 'POST' }),
    enabled: Boolean(cart.data && hasItems && cart.data.valid),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const p = preview.data;
  const shown: Cart | undefined = p?.preview ?? cart.data;

  // New confirmation → new attempt: reset the idempotency key and the high-value tick.
  useEffect(() => {
    idemKey.current = newIdempotencyKey();
    setAck(false);
  }, [p?.confirmation_id]);

  const secondsLeft = useCountdown(p?.expires_at);
  const expired = secondsLeft !== null && secondsLeft <= 0;

  const place = useMutation({
    mutationFn: async () => {
      if (!p) throw new Error('No order preview yet.');
      const started = Date.now();
      if (p.requires_high_value_ack) {
        if (!ack) throw new Error('Confirm the order amount first.');
        await api(`/api/orders/confirmations/${encodeURIComponent(p.confirmation_id)}/high-value-ack`, { method: 'POST' });
      }
      try {
        return await api<CheckoutResult>('/api/checkout/place', {
          method: 'POST',
          json: {
            confirmation_id: p.confirmation_id,
            payment_method: method,
            expected_total: p.preview.total,
            idempotency_key: idemKey.current,
            ...(method !== 'cod_demo' && simulateFailure ? { simulate_failure: true } : {}),
          },
        });
      } finally {
        // Keep the processing state on screen long enough to read; the server has already answered.
        const wait = 900 - (Date.now() - started);
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      }
    },
    onSuccess: (r) => {
      qc.setQueryData(qk.order(r.order.order_id), r.order);
      void qc.invalidateQueries({ queryKey: qk.cart });
      void qc.invalidateQueries({ queryKey: qk.orders });
      nav(`/orders/${r.order.order_id}/confirmed`, { replace: true });
    },
    onError: (e) => {
      setQrOpen(false);
      // A failed simulation stored nothing: the same preview can be retried with a fresh key.
      idemKey.current = newIdempotencyKey();
      if (e instanceof ApiError && STALE_PREVIEW.has(e.code)) {
        void qc.invalidateQueries({ queryKey: qk.cart });
        void preview.refetch();
      }
    },
  });

  // UPI demo shows a QR that completes itself; card and cash on delivery go straight to the server.
  const startPay = () => {
    place.reset();
    if (method === 'upi_demo') setQrOpen(true);
    else place.mutate();
  };
  const autoPay = useCallback(() => place.mutate(), [place]);
  const cancelQr = useCallback(() => setQrOpen(false), []);

  const failure = place.error instanceof ApiError ? place.error : null;
  const simulatedFailure = failure?.code === 'PAYMENT_SIMULATED_FAILED';

  if (cart.isLoading) return <Spinner label="Loading your cart…" />;
  if (cart.error || !cart.data) return <div className="mx-auto max-w-2xl p-6"><ErrorNote>{errorMessage(cart.error)}</ErrorNote></div>;
  if (!hasItems) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-10">
        <div className="card">
          <EmptyState title="Your cart is empty" action={<div className="flex gap-2"><Link to="/genie"><Button>Ask Genie</Button></Link><Link to="/restaurants"><Button variant="secondary">Browse restaurants</Button></Link></div>}>
            Add dishes from a restaurant first, then come back to check out.
          </EmptyState>
        </div>
      </div>
    );
  }

  const c = shown!;
  const canPlace = Boolean(p) && !preview.isFetching && !expired && cart.data.valid && (!p!.requires_high_value_ack || ack) && !place.isPending && !qrOpen;
  const payLabel = method === 'cod_demo' ? 'Place order · pay on delivery' : `Pay ${inr(c.total)} · demo`;

  return (
    <div className="mx-auto max-w-6xl px-4 pb-32 pt-6 md:px-6 lg:pb-12">
      <Link to="/cart" className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-ink"><ArrowLeft className="size-4" />Back to cart</Link>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">Checkout</p>
          <h1 className="text-2xl text-ink md:text-3xl">Review and pay</h1>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-warning/30 bg-warning-soft px-3 py-1 text-xs font-medium text-warning">
          <Info className="size-3.5" />Demo checkout · no real payments
        </span>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="space-y-6">
          <Section n={1} title="Delivery address" icon={MapPin}>
            <AddressBook disabled={place.isPending} />
          </Section>

          <Section n={2} title={`Your order from ${c.restaurant?.name ?? 'the restaurant'}`} icon={ChefHat}>
            {c.restaurant && <p className="-mt-2 mb-3 text-xs text-muted">{c.restaurant.cuisine} · {c.restaurant.city}</p>}
            <ul className="divide-y divide-line/70">
              {cart.data.items.map((i) => (
                <li key={i.dish_id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 sm:flex-nowrap">
                  <DishThumb name={i.name} veg={i.veg_type} />
                  <div className="min-w-0 flex-1 basis-[calc(100%-4.25rem)] sm:basis-auto">
                    <div className="flex items-start gap-1.5"><span className="mt-0.5"><VegMark type={i.veg_type} /></span><span className="text-sm font-medium leading-snug text-ink sm:truncate">{i.name}</span></div>
                    <div className="text-xs text-muted">{inr(i.unit_price)} each{i.allergens?.length ? ` · contains ${i.allergens.map(allergenLabel).join(', ')}` : ''}</div>
                    {!i.ok && i.issues.map((m) => <div key={m} className="mt-1 text-xs text-danger">{m}</div>)}
                  </div>
                  <div className="ml-auto flex items-center gap-3 max-sm:w-full max-sm:justify-between max-sm:pl-[4.25rem]">
                    <div className="flex items-center rounded-lg border border-line bg-surface">
                      <button type="button" aria-label={i.quantity === 1 ? `Remove ${i.name}` : `One less ${i.name}`} disabled={add.isPending || place.isPending} onClick={() => add.mutate({ dish_id: i.dish_id, quantity: i.quantity - 1, mode: 'set' })} className="grid size-9 place-items-center text-ink-soft hover:text-brand disabled:opacity-40">
                        {i.quantity === 1 ? <Trash2 className="size-4" /> : <Minus className="size-4" />}
                      </button>
                      <span className="w-6 text-center text-sm tabular-nums" aria-label={`Quantity ${i.quantity}`}>{i.quantity}</span>
                      <button type="button" aria-label={`One more ${i.name}`} disabled={add.isPending || place.isPending} onClick={() => add.mutate({ dish_id: i.dish_id, quantity: i.quantity + 1, mode: 'set' })} className="grid size-9 place-items-center text-ink-soft hover:text-brand disabled:opacity-40">
                        <Plus className="size-4" />
                      </button>
                    </div>
                    <span className="w-16 text-right text-sm font-medium tabular-nums text-ink">{inr(i.line_total)}</span>
                  </div>
                </li>
              ))}
            </ul>
            {add.error && <div className="mt-2"><ErrorNote>{errorMessage(add.error)}</ErrorNote></div>}
            <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-muted">
              <ShieldCheck className="size-3.5 text-success" />Checked against
              <Badge tone="success">{DIET_LABEL[c.restrictions.diet]}</Badge>
              {c.restrictions.allergens.map((a) => <Badge key={a} tone="danger">No {allergenLabel(a)}</Badge>)}
              {c.restrictions.budget_limit != null && <Badge tone="warning">Budget {inr(c.restrictions.budget_limit)}</Badge>}
            </div>
          </Section>

          <Section n={3} title="Payment method" icon={CreditCard}>
            <div className="grid gap-3" role="radiogroup" aria-label="Payment method">
              {PAYMENT_METHODS.map((m) => {
                const Icon = METHOD_ICON[m.id];
                const on = method === m.id;
                return (
                  <button key={m.id} type="button" role="radio" aria-checked={on} disabled={place.isPending} onClick={() => { setMethod(m.id); place.reset(); }}
                    className={`flex w-full items-start gap-3 rounded-xl border p-4 text-left transition-colors ${on ? 'border-brand bg-brand-soft/60 ring-1 ring-brand' : 'border-line bg-surface hover:border-sage'}`}>
                    <span className={`grid size-10 shrink-0 place-items-center rounded-full ${on ? 'bg-brand text-surface' : 'bg-subtle text-ink-soft'}`}><Icon className="size-5" /></span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-ink">{m.title}</span>
                        <span className="rounded-full bg-warning-soft px-2 py-0.5 text-[11px] font-semibold text-warning">{m.tag}</span>
                      </span>
                      <span className="mt-0.5 block text-sm text-ink-soft">{m.description}</span>
                      <span className="mt-1 block text-xs text-muted">{m.outcome}</span>
                    </span>
                    <span className={`mt-1 grid size-5 shrink-0 place-items-center rounded-full border-2 ${on ? 'border-brand' : 'border-line'}`}>{on && <span className="size-2.5 rounded-full bg-brand" />}</span>
                  </button>
                );
              })}
            </div>
            {method !== 'cod_demo' && (
              <label className="mt-3 flex items-start gap-2 text-xs text-muted">
                <input type="checkbox" className="mt-0.5 accent-brand" checked={simulateFailure} onChange={(e) => { setSimulateFailure(e.target.checked); place.reset(); }} />
                <span>Demo tool: make this simulated payment fail, to see that no order is created and your cart stays as it is.</span>
              </label>
            )}
          </Section>
        </div>

        <aside className="lg:sticky lg:top-20 lg:self-start">
          <div className="card space-y-5 p-5">
            <div>
              <h2 className="text-base font-semibold text-ink">Bill details</h2>
              <p className="text-xs text-muted">Calculated by Twiggy's server{preview.isFetching ? ' · updating…' : ''}</p>
            </div>
            <dl className="space-y-2.5 text-sm">
              {(c.price_lines ?? fallbackLines(c)).map((l) => (
                <div key={l.code} className="flex items-start justify-between gap-3">
                  <dt>
                    <div className="text-ink-soft">{l.label}</div>
                    {l.code !== 'ITEMS' && <div className="text-[11.5px] leading-snug text-muted">{l.explanation}</div>}
                  </dt>
                  <dd className="tabular-nums text-ink">{inr(l.amount)}</dd>
                </div>
              ))}
              <div className="flex items-center justify-between border-t border-line pt-3 text-base font-semibold text-ink">
                <dt>To pay</dt><dd className="tabular-nums">{inr(c.total)}</dd>
              </div>
            </dl>
            <p className="text-[11.5px] text-muted">No coupons or discounts are offered. {(c.tax ?? 0) === 0 ? 'No tax is added: prices are as listed on the menu.' : ''}</p>

            <div className="rounded-xl bg-subtle/70 p-3 text-sm">
              {c.eta?.etaMinutes != null ? (
                <>
                  <div className="flex items-center gap-1.5 text-xs text-muted"><Clock className="size-3.5" />Estimated delivery</div>
                  <div className="text-lg font-semibold text-ink">About {c.eta.etaMinutes} min</div>
                  <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-ink-soft">
                    {c.eta.prepMinutes != null && <span className="inline-flex items-center gap-1"><ChefHat className="size-3" />{c.eta.prepMinutes} min to prepare</span>}
                    {c.eta.travelMinutes != null && <span className="inline-flex items-center gap-1"><Bike className="size-3" />{c.eta.travelMinutes} min ride{c.eta.distanceKm != null ? ` · ${c.eta.distanceKm} km` : ''}</span>}
                  </div>
                  <div className="mt-1 text-[11.5px] text-muted">An estimate, not a guarantee{c.delivery.point === 'city_centre' ? '. Measured from the city centre, since your address has no map pin.' : '.'}</div>
                </>
              ) : (
                <div className="text-xs text-muted">Delivery time not available for this order.</div>
              )}
              {c.delivery.city && <div className="mt-2 flex items-start gap-1.5 border-t border-line pt-2 text-xs text-ink-soft"><MapPin className="mt-0.5 size-3.5 shrink-0" />{c.delivery.address ? `${c.delivery.address}, ` : ''}{c.delivery.city}</div>}
            </div>

            {!cart.data.valid && (
              <div className="space-y-1 rounded-lg border border-danger/25 bg-danger-soft p-3 text-xs text-danger" role="alert">
                {[...new Set(cart.data.issues.map((i) => i.message))].map((m) => <div key={m} className="flex gap-1.5"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" />{m}</div>)}
              </div>
            )}
            {preview.error && cart.data.valid && <ErrorNote>{errorMessage(preview.error)}</ErrorNote>}

            {p?.requires_high_value_ack && (
              <label className="flex gap-3 rounded-lg border border-warning/30 bg-warning-soft p-3 text-sm text-ink-soft">
                <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5 accent-brand" />
                <span>This order is <strong>{inr(p.preview.total)}</strong>, above {inr(p.high_value_threshold)}. I confirm this amount.</span>
              </label>
            )}

            {failure && (
              <div role="alert" className={`rounded-lg border p-3 text-sm ${simulatedFailure ? 'border-danger/25 bg-danger-soft text-danger' : 'border-warning/30 bg-warning-soft text-ink-soft'}`}>
                <div className="flex items-center gap-1.5 font-medium">{simulatedFailure ? <XCircle className="size-4" /> : <AlertTriangle className="size-4 text-warning" />}{simulatedFailure ? 'Demo payment failed' : 'Order not placed'}</div>
                <p className="mt-1 text-xs">{failure.message}{STALE_PREVIEW.has(failure.code) ? ' The summary above has been refreshed.' : ''}</p>
              </div>
            )}
            {place.error && !failure && <ErrorNote>{errorMessage(place.error)}</ErrorNote>}

            <div className="hidden lg:block">
              <PlaceButton disabled={!canPlace} loading={place.isPending} label={payLabel} onClick={startPay} />
            </div>
            <p className="text-center text-[11.5px] text-muted">
              {expired ? <button type="button" className="font-medium text-brand underline" onClick={() => void preview.refetch()}>Preview expired: refresh it</button>
                : p && secondsLeft !== null ? `This confirmation is for exactly this cart and expires in ${fmtSeconds(secondsLeft)}.` : 'Preparing your order preview…'}
            </p>
          </div>
        </aside>
      </div>

      {/* Phone and tablet: the pay button stays in reach. */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface/95 px-4 py-3 backdrop-blur lg:hidden" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>
        <div className="mx-auto flex max-w-2xl items-center gap-3">
          <div className="shrink-0">
            <div className="text-[11px] text-muted">To pay</div>
            <div className="text-lg font-semibold tabular-nums text-ink">{inr(c.total)}</div>
          </div>
          <PlaceButton disabled={!canPlace} loading={place.isPending} label={method === 'cod_demo' ? 'Place order' : 'Pay · demo'} onClick={startPay} />
        </div>
      </div>

      {qrOpen && <UpiQrDialog total={c.total} confirming={place.isPending} onAutoPay={autoPay} onCancel={cancelQr} />}
      {place.isPending && !qrOpen && <ProcessingDialog method={method} total={c.total} />}
    </div>
  );
}

function Section({ n, title, icon: Icon, children }: { n: number; title: string; icon: typeof MapPin; children: React.ReactNode }) {
  return (
    <section className="card p-5 md:p-6" aria-labelledby={`checkout-s${n}`}>
      <h2 id={`checkout-s${n}`} className="mb-4 flex items-center gap-2 text-base font-semibold text-ink">
        <span className="grid size-7 place-items-center rounded-full bg-brand-soft text-brand"><Icon className="size-4" /></span>{title}
      </h2>
      {children}
    </section>
  );
}

function PlaceButton({ disabled, loading, label, onClick }: { disabled: boolean; loading: boolean; label: string; onClick: () => void }) {
  return (
    <Button size="lg" className="w-full" disabled={disabled} loading={loading} onClick={onClick}>
      {!loading && <LockKeyhole className="size-4" />}{label}
    </Button>
  );
}

/** No dish photos exist in the dataset, so a lettered tile stands in. It is not presented as a photo. */
function DishThumb({ name, veg }: { name: string; veg: string }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  const tint = veg === 'nonveg' ? 'from-[#efe3d6] to-[#e2cdb8] text-[#7a5537]' : veg === 'egg' ? 'from-[#f4ecd4] to-[#e8d9ae] text-[#7a6531]' : 'from-sage-light to-[#c9d7c2] text-brand-deep';
  return <span aria-hidden className={`grid size-14 shrink-0 place-items-center rounded-xl bg-gradient-to-br font-semibold ${tint}`}>{initials}</span>;
}

function ProcessingDialog({ method, total }: { method: PaymentMethod; total: number }) {
  const Icon = METHOD_ICON[method];
  const title = method === 'cod_demo' ? 'Placing your order' : `Simulating ${method === 'upi_demo' ? 'UPI' : 'card'} payment`;
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-ink/30 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-live="polite" aria-label={title}>
      <div className="w-full max-w-sm rounded-2xl bg-surface p-6 text-center shadow-xl">
        <span className="relative mx-auto grid size-16 place-items-center rounded-full bg-brand-soft text-brand">
          <span className="absolute inset-0 animate-ping rounded-full bg-brand/15 motion-reduce:hidden" />
          <Icon className="size-7" />
        </span>
        <h2 className="mt-4 text-lg font-semibold text-ink">{title}</h2>
        <p className="mt-1 text-sm text-ink-soft">{inr(total)} · checking your cart and confirmation with the server.</p>
        <p className="mt-3 text-xs text-muted">Demo only. No real money is charged.</p>
      </div>
    </div>
  );
}

function fallbackLines(c: Cart) {
  return [
    { code: 'ITEMS' as const, label: 'Item total', amount: c.subtotal, explanation: '' },
    { code: 'DELIVERY_FEE' as const, label: 'Delivery fee', amount: c.delivery_fee, explanation: 'A flat fee per order.' },
    { code: 'PLATFORM_FEE' as const, label: 'Platform fee', amount: c.platform_fee, explanation: 'A flat fee per order.' },
  ].filter((l) => l.code === 'ITEMS' || l.amount > 0);
}

function useCountdown(iso: string | undefined): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!iso) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [iso]);
  return useMemo(() => (iso ? Math.max(0, Math.round((Date.parse(iso) - now) / 1000)) : null), [iso, now]);
}

const fmtSeconds = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
