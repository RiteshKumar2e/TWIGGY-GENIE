import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, LockKeyhole } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { qk } from '../lib/queries';
import type { Order, PreviewResponse } from '../lib/types';
import { inr } from '../lib/format';
import { CartSummary } from '../components/CartSummary';
import { Button, ErrorNote, Spinner } from '../components/ui';

/** Order confirmation screen: preview → explicit confirmation → place with the single-use ID. */
export function CheckoutPage() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const [ack, setAck] = useState(false);
  const preview = useMutation({ mutationFn: () => api<PreviewResponse>('/api/orders/preview', { method: 'POST' }) });
  const place = useMutation({
    mutationFn: async ({ preview: p, acknowledgeHighValue }: { preview: PreviewResponse; acknowledgeHighValue: boolean }) => {
      if (p.requires_high_value_ack) {
        if (!acknowledgeHighValue) throw new Error('Confirm the high-value order amount before placing it.');
        await api<{ acknowledged: boolean }>(`/api/orders/confirmations/${encodeURIComponent(p.confirmation_id)}/high-value-ack`, { method: 'POST' });
      }
      return api<Order>('/api/orders', { method: 'POST', json: { confirmation_id: p.confirmation_id } });
    },
    onSuccess: (o) => {
      void qc.invalidateQueries({ queryKey: qk.cart });
      void qc.invalidateQueries({ queryKey: qk.orders });
      nav(`/orders/${o.order_id}`, { replace: true });
    },
  });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => preview.mutate(), []);

  return (
    <div className="mx-auto max-w-2xl px-4 py-8 md:px-6">
      <Link to="/cart" className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-ink"><ArrowLeft className="size-4" />Back to cart</Link>
      <p className="eyebrow">Confirm order</p>
      <h1 className="mb-6 text-2xl text-ink">Review and confirm</h1>
      {preview.isPending && <Spinner label="Checking availability, safety and prices…" />}
      {preview.error && (
        <div className="space-y-3"><ErrorNote>{errorMessage(preview.error)}</ErrorNote><Link to="/cart"><Button variant="secondary">Fix cart</Button></Link></div>
      )}
      {preview.data && (
        <div className="card space-y-5 p-5 md:p-6">
          <CartSummary cart={preview.data.preview} />
          {preview.data.requires_high_value_ack && (
            <label className="flex gap-3 rounded-lg border border-warning/30 bg-warning-soft p-3 text-sm text-ink-soft">
              <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5 accent-brand" />
              <span><AlertTriangle className="mr-1 inline size-4 text-warning" />This order is <strong>{inr(preview.data.preview.total)}</strong>, above {inr(preview.data.high_value_threshold)}. I confirm I want to spend this amount.</span>
            </label>
          )}
          {place.error && <ErrorNote>{errorMessage(place.error)} <button className="underline" onClick={() => { setAck(false); place.reset(); preview.mutate(); }}>Refresh preview</button></ErrorNote>}
          <Button size="lg" className="w-full" loading={place.isPending} disabled={preview.data.requires_high_value_ack && !ack} onClick={() => place.mutate({ preview: preview.data!, acknowledgeHighValue: ack })}>
            <LockKeyhole className="size-4" /> Place order · {inr(preview.data.preview.total)}
          </Button>
          <p className="text-center text-xs text-muted">This confirmation is valid for {Math.round(preview.data.expires_in_seconds / 60)} minutes and only for exactly this cart.</p>
        </div>
      )}
    </div>
  );
}
