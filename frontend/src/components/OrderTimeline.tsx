import { useRef } from 'react';
import { Banknote, Check, X } from 'lucide-react';
import type { OrderEvent, OrderStatus, Payment } from '../lib/types';
import { STATUS_FLOW, STATUS_LABEL, inr, time } from '../lib/format';
import { useGSAP } from '../animations/gsap/presets';
import { progressTo } from '../animations/gsap/transitions';

/**
 * The payment step shown after "Delivered". Cash on Delivery settles at the door, so it ticks
 * once the rider has delivered and the demo QR at the door has paid itself; UPI and Card were
 * simulated at checkout, so they are done from the start. Everything here is a demo: no money moves.
 */
function paymentStep(payment: Payment, delivered: boolean) {
  if (payment.method === 'cod_demo') {
    if (payment.status === 'SIMULATED_SUCCESS') return { done: true, label: 'Paid at the door', note: `${inr(payment.amount)} via demo QR · no real money`, at: payment.updated_at };
    return delivered
      ? { done: false, label: 'Payment due at the door', note: `${inr(payment.amount)} · scan the demo QR to pay the rider`, at: undefined }
      : { done: false, label: 'Pay on delivery', note: `${inr(payment.amount)} when the rider arrives · demo`, at: undefined };
  }
  const via = payment.method === 'upi_demo' ? 'UPI' : 'card';
  return { done: true, label: `Paid via ${via}`, note: `${inr(payment.amount)} · simulated, no real money`, at: payment.created_at };
}

export function OrderTimeline({ status, events, payment }: { status: OrderStatus; events: OrderEvent[]; payment?: Payment | null }) {
  const at = new Map(events.map((e) => [e.status, e.at]));
  const rail = useRef<HTMLSpanElement>(null);
  const current = STATUS_FLOW.indexOf(status as (typeof STATUS_FLOW)[number]);
  const delivered = status === 'DELIVERED';
  const pay = payment && status !== 'CANCELLED' ? paymentStep(payment, delivered) : null;
  // One extra row after "Delivered" when there is a payment step; the rail reaches it once delivered and paid.
  const lastIndex = STATUS_FLOW.length - 1 + (pay ? 1 : 0);
  const reached = Math.max(0, current) + (pay?.done && delivered ? 1 : 0);
  // The progress rail grows to the current step whenever a live status event arrives.
  useGSAP(() => progressTo(rail.current, reached / lastIndex), { dependencies: [reached, lastIndex] });

  if (status === 'CANCELLED') {
    return (
      <ol className="space-y-3">
        {events.map((e) => (
          <li key={e.status} className="flex items-center gap-3 text-sm">
            <span className={`grid size-6 place-items-center rounded-full ${e.status === 'CANCELLED' ? 'bg-danger text-surface' : 'bg-success text-surface'}`}>
              {e.status === 'CANCELLED' ? <X className="size-3.5" /> : <Check className="size-3.5" />}
            </span>
            <span className="flex-1 text-ink">{STATUS_LABEL[e.status]}</span>
            <span className="text-xs text-muted">{time(e.at)}</span>
          </li>
        ))}
      </ol>
    );
  }
  return (
    <ol className="relative space-y-4">
      <span className="absolute left-3 top-3 h-[calc(100%-1.5rem)] w-px bg-line" aria-hidden />
      <span ref={rail} className="absolute left-3 top-3 h-[calc(100%-1.5rem)] w-px origin-top scale-y-0 bg-success" aria-hidden />
      {STATUS_FLOW.map((s, i) => {
        const done = i <= current;
        return (
          <li key={s} className="relative flex items-center gap-3">
            <span className={`relative grid size-6 shrink-0 place-items-center rounded-full border transition-colors duration-300 ${done ? 'border-success bg-success text-surface' : 'border-line bg-surface text-muted'}`}>
              {done ? <Check className="size-3.5" /> : <span className="size-1.5 rounded-full bg-sage" />}
            </span>
            <span className={`flex-1 text-sm ${done ? 'text-ink' : 'text-muted'} ${i === current && s !== 'DELIVERED' ? 'font-medium' : ''}`}>{STATUS_LABEL[s]}</span>
            <span className="text-xs tabular-nums text-muted">{at.get(s) ? time(at.get(s)!) : ''}</span>
          </li>
        );
      })}
      {pay && (
        <li className="relative flex items-center gap-3">
          <span className={`relative grid size-6 shrink-0 place-items-center rounded-full border transition-colors duration-300 ${pay.done ? 'border-success bg-success text-surface' : 'border-line bg-surface text-muted'}`}>
            {pay.done ? <Check className="size-3.5" /> : <Banknote className="size-3.5" />}
          </span>
          <span className="min-w-0 flex-1">
            <span className={`block text-sm ${pay.done ? 'text-ink' : 'text-muted'}`}>{pay.label}</span>
            <span className="block text-xs text-muted">{pay.note}</span>
          </span>
          <span className="text-xs tabular-nums text-muted">{pay.at ? time(pay.at) : ''}</span>
        </li>
      )}
    </ol>
  );
}
