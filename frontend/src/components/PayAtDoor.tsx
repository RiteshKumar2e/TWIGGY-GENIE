import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { QrCode } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { qk } from '../lib/queries';
import type { Order } from '../lib/types';
import { UpiQrDialog } from './UpiQrDialog';
import { Button } from './ui';

const seenKey = (id: string) => `twiggy:pay-at-door:${id}`;
/** Time from the rider stopping to the person reaching the gate on the tracking map (homeModel.ts). */
const DOOR_WALK_MS = 6500;

/**
 * Cash on Delivery demo: when the order is delivered (the rider is at the door) a demo QR opens
 * and pays itself, then the payment shows as settled. It opens by itself once per order and
 * browser session; after Cancel, a button reopens it. No real money moves.
 */
export function PayAtDoor({ order }: { order: Order }) {
  const qc = useQueryClient();
  const due = order.status === 'DELIVERED' && order.payment?.method === 'cod_demo' && order.payment.status === 'PAYMENT_DUE';
  const [open, setOpen] = useState(false);

  // Just delivered: wait until the person on the map has walked out to the gate (about 6 s), then
  // open. Opened later (or on another page), it shows straight away.
  const deliveredAt = order.events.find((e) => e.status === 'DELIVERED')?.at;
  useEffect(() => {
    if (!due || sessionStorage.getItem(seenKey(order.order_id))) return;
    const age = deliveredAt ? Date.now() - Date.parse(deliveredAt) : Infinity;
    const wait = age >= 0 && age < 60_000 ? Math.max(0, DOOR_WALK_MS - age) : 0;
    const timer = setTimeout(() => {
      sessionStorage.setItem(seenKey(order.order_id), '1');
      setOpen(true);
    }, wait);
    return () => clearTimeout(timer);
  }, [due, order.order_id, deliveredAt]);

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
        />
      )}
    </>
  );
}
