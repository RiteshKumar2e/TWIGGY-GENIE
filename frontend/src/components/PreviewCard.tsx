import { AlertTriangle, ReceiptText } from 'lucide-react';
import type { GenieMessage } from '../lib/types';
import { CartSummary } from './CartSummary';
import { Button } from './ui';
import { ValidationChecks } from './ValidationChecks';

/** Order preview shown in chat. Approval is a real user message; the server decides. */
export function PreviewCard({ preview, active, onConfirm, onChange, busy }: { preview: NonNullable<GenieMessage['preview']>; active: boolean; onConfirm: () => void; onChange: () => void; busy?: boolean }) {
  return (
    <div className={`card overflow-hidden ${active ? 'ring-1 ring-brand/30' : 'opacity-75'}`}>
      <div className="flex items-center gap-2 border-b border-line bg-brand-soft/60 px-4 py-2.5 max-sm:flex-wrap">
        <ReceiptText className="size-4 text-brand" />
        <span className="text-sm font-semibold text-brand">Order preview</span>
        <span className="ml-auto text-xs text-muted">{active ? 'Awaiting your confirmation' : 'No longer active'}</span>
      </div>
      <div className="p-4">
        <CartSummary cart={preview} />
        <div className="mt-3 rounded-lg border border-line bg-bg/60 p-3">
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">Checked by Twiggy</div>
          <ValidationChecks cart={preview} />
        </div>
        {preview.requires_high_value_ack && (
          <div className="mt-3 flex gap-2 rounded-lg border border-warning/30 bg-warning-soft p-3 text-xs text-ink-soft">
            <AlertTriangle className="size-4 shrink-0 text-warning" />
            This order is above ₹2,000, so Twiggy will ask you to confirm twice.
          </div>
        )}
        {active && (
          <p className="mt-3 text-xs text-muted">Nothing is ordered until you confirm. The confirmation is single-use and expires{preview.expires_at ? ` at ${new Date(preview.expires_at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}` : ' shortly'}.</p>
        )}
        {active && (
          <div className="mt-4 flex gap-2 max-sm:[&>button]:h-11">
            <Button onClick={onConfirm} loading={busy} className="flex-1">Yes, place my order</Button>
            <Button variant="secondary" onClick={onChange} disabled={busy}>Change</Button>
          </div>
        )}
      </div>
    </div>
  );
}
