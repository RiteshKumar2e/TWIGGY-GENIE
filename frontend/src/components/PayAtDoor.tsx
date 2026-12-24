import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { QrCode } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { HANDOVER_SECONDS, handoverClock, phaseStart } from '../lib/handover';
import { qk } from '../lib/queries';
import type { Order, Tracking } from '../lib/types';
import { UpiQrDialog } from './UpiQrDialog';
import { Button } from './ui';

const seenKey = (id: string) => `twiggy:pay-at-door:${id}`;
/** Schedule second (lib/handover.ts) when the bag is in the customer's hands on the map (homeModel.ts). */
const BAG_HANDED_OVER = phaseStart('handing_over') + 2.5;

/**
 * Cash on Delivery demo: once the rider is at the door and has handed the bag over (the server's
 * hand-over phase, shown on the map), a demo QR opens and pays itself, then the payment shows as
 * settled. It opens by itself once per order and browser session; after Cancel, a button reopens
 * it. No real money moves. Without tracking (order page) it opens when the order is delivered.
 */
export function PayAtDoor({ order, tracking }: { order: Order; tracking?: Tracking | null }) {
  const qc = useQueryClient();
  const cashDue = order.payment?.method === 'cod_demo' && order.payment.status === 'PAYMENT_DUE';
  const atDoor = order.status === 'OUT_FOR_DELIVERY' && tracking?.state === 'at_door' && Boolean(tracking.handover);
  const due = cashDue && (order.status === 'DELIVERED' || atDoor);
  const [open, setOpen] = useState(false);

  // Server time minus device time, so the opening lines up with what the map shows.
  const offset = useRef(0);
  const computedAt = tracking?.computed_at;
  useEffect(() => {
    const server = computedAt ? Date.parse(computedAt) : NaN;
    if (Number.isFinite(server)) offset.current = server - Date.now();
  }, [computedAt]);

  const handover = atDoor ? tracking?.handover ?? null : null;
  const arrivedAt = handover?.arrived_at;
  const endsAt = handover?.ends_at;
  useEffect(() => {
    if (!due || sessionStorage.getItem(seenKey(order.order_id))) return;
    let wait = 0;
    if (arrivedAt && endsAt) {
      // At the door: wait until the bag has changed hands in the scene.
      const clock = handoverClock({ handover: { arrived_at: arrivedAt, ends_at: endsAt, seconds: HANDOVER_SECONDS, phase: 'handing_over' } }, offset.current) ?? 0;
      const spanMs = Date.parse(endsAt) - Date.parse(arrivedAt);
      const msPerSecond = Number.isFinite(spanMs) && spanMs > 0 ? spanMs / HANDOVER_SECONDS : 1000;
      wait = Math.max(0, (BAG_HANDED_OVER - clock) * msPerSecond);
    }
    const timer = setTimeout(() => {
      sessionStorage.setItem(seenKey(order.order_id), '1');
      setOpen(true);
    }, wait);
    return () => clearTimeout(timer);
  }, [due, order.order_id, arrivedAt, endsAt]);

  const pay = useMutation({
    mutationFn: () => api(`/api/orders/${order.order_id}/pay-on-delivery`, { method: 'POST' }),
    onSettled: () => {
      setOpen(false);
      void qc.invalidateQueries({ queryKey: qk.order(order.order_id) });
      void qc.invalidateQueries({ queryKey: qk.orders });
    },
  });

  if (!due && !open) return null;
  return (
    <>
      {due && !open && (
        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-subtle p-3 text-sm">
          <span className="flex-1 text-ink-soft">{pay.isError ? errorMessage(pay.error) : 'Your rider is at the door. Cash payment is due (demo).'}</span>
          <Button onClick={() => setOpen(true)}><QrCode className="size-4" />Pay at door (demo)</Button>
        </div>
      )}
      {open && (
        <UpiQrDialog
          total={order.payment?.amount ?? order.total}
          confirming={pay.isPending}
          heading="Rider has arrived · pay at door"
          intro="Your order is here. Scan to pay the rider (demo)."
          confirmingText="Demo payment received · settling with your rider…"
          onAutoPay={() => pay.mutate()}
          onCancel={() => setOpen(false)}
          docked={Boolean(tracking)}
        />
      )}
    </>
  );
}
