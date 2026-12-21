import { useRef } from 'react';
import { Check, X } from 'lucide-react';
import type { OrderEvent, OrderStatus } from '../lib/types';
import { STATUS_FLOW, STATUS_LABEL, time } from '../lib/format';
import { useGSAP } from '../animations/gsap/presets';
import { progressTo } from '../animations/gsap/transitions';

export function OrderTimeline({ status, events }: { status: OrderStatus; events: OrderEvent[] }) {
  const at = new Map(events.map((e) => [e.status, e.at]));
  const rail = useRef<HTMLSpanElement>(null);
  const current = STATUS_FLOW.indexOf(status as (typeof STATUS_FLOW)[number]);
  // The progress rail grows to the current step whenever a live status event arrives.
  useGSAP(() => progressTo(rail.current, Math.max(0, current) / (STATUS_FLOW.length - 1)), { dependencies: [current] });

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
    </ol>
  );
}
