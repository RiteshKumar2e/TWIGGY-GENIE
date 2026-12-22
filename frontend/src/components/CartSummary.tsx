import { AlertTriangle, Clock, MapPin, Minus, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import type { Cart } from '../lib/types';
import { allergenLabel, DIET_LABEL, inr } from '../lib/format';
import { Badge, VegMark } from './ui';
import { useEffect, useRef } from 'react';
import { highlight } from '../animations/gsap/transitions';
import { useReveal } from '../animations/hooks/useReveal';

export function CartSummary({ cart, editable, onQty, busy, compact }: { cart: Cart; editable?: boolean; onQty?: (dishId: string, qty: number) => void; busy?: boolean; compact?: boolean }) {
  const totalRef = useRef<HTMLDivElement>(null);
  const prevTotal = useRef(cart.total);
  // Tint the total briefly when it changes (Genie or the user edited the cart).
  useEffect(() => {
    if (prevTotal.current !== cart.total) highlight(totalRef.current);
    prevTotal.current = cart.total;
  }, [cart.total]);
  const listRef = useReveal<HTMLUListElement>([cart.items.map((i) => i.dish_id).join()]);
  return (
    <div className="space-y-4">
      {cart.restaurant && (
        <div>
          <div className="eyebrow">From</div>
          <div className="text-base font-semibold leading-tight text-ink">{cart.restaurant.name}</div>
          <div className="text-xs text-muted">{cart.restaurant.cuisine} · {cart.restaurant.city}</div>
        </div>
      )}
      <ul ref={listRef} className="divide-y divide-line/70">
        {cart.items.map((i) => (
          <li key={i.dish_id} data-reveal className="flex items-start gap-3 py-2.5 max-sm:flex-wrap max-sm:items-center max-sm:gap-y-2">
            <span className="mt-1"><VegMark type={i.veg_type} /></span>
            <div className="min-w-0 flex-1 max-sm:basis-[calc(100%-1.625rem)]">
              <div className="text-sm font-medium text-ink">{i.name}</div>
              <div className="text-xs text-muted">{inr(i.unit_price)} each{i.allergens?.length ? ` · ${i.allergens.map(allergenLabel).join(', ')}` : ''}</div>
              {!i.ok && i.issues.map((m) => <div key={m} className="mt-1 text-xs text-danger">{m}</div>)}
            </div>
            {editable && onQty ? (
              <div className="flex items-center gap-1 rounded-lg border border-line bg-surface max-sm:ml-[1.625rem]">
                <button aria-label={i.quantity === 1 ? `Remove ${i.name}` : `Decrease ${i.name}`} disabled={busy} onClick={() => onQty(i.dish_id, i.quantity - 1)} className="grid size-7 place-items-center text-ink-soft hover:text-brand disabled:opacity-40 max-lg:size-9">
                  {i.quantity === 1 ? <Trash2 className="size-3.5" /> : <Minus className="size-3.5" />}
                </button>
                <span className="w-5 text-center text-sm tabular-nums">{i.quantity}</span>
                <button aria-label={`Increase ${i.name}`} disabled={busy} onClick={() => onQty(i.dish_id, i.quantity + 1)} className="grid size-7 place-items-center text-ink-soft hover:text-brand disabled:opacity-40 max-lg:size-9">
                  <Plus className="size-3.5" />
                </button>
              </div>
            ) : (
              <span className="text-sm tabular-nums text-muted max-sm:ml-[1.625rem]">× {i.quantity}</span>
            )}
            <span className="w-16 text-right text-sm tabular-nums text-ink max-sm:ml-auto max-sm:w-auto max-sm:font-medium">{inr(i.line_total)}</span>
          </li>
        ))}
      </ul>
      <dl className="space-y-1.5 border-t border-line pt-3 text-sm">
        <Row k="Item total" v={inr(cart.subtotal)} />
        <Row k="Delivery fee" v={inr(cart.delivery_fee)} />
        <Row k="Platform fee" v={inr(cart.platform_fee)} />
        <div ref={totalRef} className="-mx-1.5 flex justify-between rounded px-1.5 pt-1.5 text-base font-semibold text-ink"><dt>Total</dt><dd className="tabular-nums">{inr(cart.total)}</dd></div>
      </dl>
      {!compact && (
        <div className="space-y-2 text-xs text-muted">
          {cart.eta?.etaMinutes != null && (
            <div className="flex items-center gap-1.5"><Clock className="size-3.5" /> About {cart.eta.etaMinutes} min ({cart.eta.prepMinutes} prep + {cart.eta.travelMinutes} travel, {cart.eta.distanceKm} km)</div>
          )}
          {cart.delivery.city && (
            <div className="flex items-center gap-1.5"><MapPin className="size-3.5" /> {cart.delivery.address ?? cart.delivery.city}{cart.delivery.point === 'city_centre' ? ' (ETA from city centre)' : ''}</div>
          )}
          <div className="flex flex-wrap items-center gap-1.5">
            <ShieldCheck className="size-3.5 text-success" />
            <Badge tone="success">{DIET_LABEL[cart.restrictions.diet]}</Badge>
            {cart.restrictions.allergens.map((a) => <Badge key={a} tone="danger">No {allergenLabel(a)}</Badge>)}
            {cart.restrictions.budget_limit != null && <Badge tone="warning">Budget {inr(cart.restrictions.budget_limit)}</Badge>}
          </div>
        </div>
      )}
      {cart.issues.length > 0 && (
        <div className="space-y-1 rounded-lg border border-danger/25 bg-danger-soft p-3 text-xs text-danger">
          {[...new Set(cart.issues.map((i) => i.message))].map((m) => <div key={m} className="flex gap-1.5"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" />{m}</div>)}
        </div>
      )}
    </div>
  );
}

const Row = ({ k, v }: { k: string; v: string }) => (
  <div className="flex justify-between text-ink-soft"><dt>{k}</dt><dd className="tabular-nums">{v}</dd></div>
);
