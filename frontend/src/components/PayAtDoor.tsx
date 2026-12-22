import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { QrCode } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { qk } from '../lib/queryKeys';
import type { Order } from '../lib/types';
import { UpiQrDialog } from './UpiQrDialog';

const seenKey = (id: string) => `twiggy:pay-at-door:${id}`;

/**
 * Cash on Delivery demo: when the order is delivered (the rider is at the door) a demo QR opens
 * and pays itself, then the payment shows as settled. It opens by itself once per order and
 * browser session; after Cancel, a button reopens it. No real money moves.
 */
export function PayAtDoor({ order }: { order: Order }) {
  const qc = useQueryClient();
  const due = order.status === 'DELIVERED' && order.payment?.method === 'cod_demo' && order.payment.status === 'PAYMENT_DUE';
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!due || sessionStorage.getItem(seenKey(order.order_id))) return;
    sessionStorage.setItem(seenKey(order.order_id), '1');
    setOpen(true);
  }, [due, order.order_id]);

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
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-subtle p-3 text-sm">
          <span className="flex-1 text-ink-soft">{pay.isError ? errorMessage(pay.error) : 'Your rider is at the door. Cash payment is due (demo).'}</span>
          <button type="button" onClick={() => setOpen(true)} className="btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-sm"><QrCode className="size-4" />Pay at door (demo)</button>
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
