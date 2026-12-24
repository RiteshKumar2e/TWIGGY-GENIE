import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, QrCode, ShieldAlert, X } from 'lucide-react';
import { inr } from '../lib/format';

const AUTO_PAY_SECONDS = 5;

/**
 * Demo UPI screen: shows a QR and "pays" itself after a short countdown, so a demo needs no phone.
 *
 * The QR holds only a plain-text note, never a upi://pay link or any account, so scanning it with
 * a real UPI app cannot send money to anyone. When the countdown ends, the order is placed on the
 * server; success is shown only after the server confirms it (the checkout page navigates then).
 */
export function UpiQrDialog({ total, confirming, onAutoPay, onCancel, heading = 'Scan to pay (demo)', intro, confirmingText = 'Demo payment received · confirming your order…', docked = false }: {
  total: number; confirming: boolean; onAutoPay: () => void; onCancel: () => void;
  /** Optional wording for other moments, such as paying the rider at the door. */
  heading?: string; intro?: string; confirmingText?: string;
  /**
   * Docked: a compact card in the corner (a bottom sheet on phones) with no backdrop, so the live
   * delivery view behind it (the rider at the door) stays visible.
   */
  docked?: boolean;
}) {
  const [qr, setQr] = useState<string | null>(null);
  const [left, setLeft] = useState(AUTO_PAY_SECONDS);
  const fired = useRef(false);
  const [sent, setSent] = useState(false);
  // The parent re-renders every second (its expiry timer): keep the latest callbacks in refs so
  // a new function identity never restarts the countdown.
  const autoPayRef = useRef(onAutoPay);
  autoPayRef.current = onAutoPay;
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;

  useEffect(() => {
    let alive = true;
    const text = `TWIGGY DEMO PAYMENT - NOT A REAL PAYMENT. Amount shown: Rs ${total}. No money will move. This QR cannot be paid.`;
    void import('qrcode').then((QR) => QR.toDataURL(text, { margin: 1, width: 440, errorCorrectionLevel: 'M', color: { dark: '#26342b', light: '#fffefa' } }))
      .then((url) => { if (alive) setQr(url); })
      .catch(() => { if (alive) setQr(''); });
    return () => { alive = false; };
  }, [total]);

  useEffect(() => {
    if (fired.current) return;
    if (left <= 0) {
      fired.current = true;
      setSent(true);
      autoPayRef.current();
      return;
    }
    const t = setTimeout(() => setLeft((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [left]);

  // Escape cancels, but only before the demo payment has been sent to the server.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !fired.current) cancelRef.current(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const progress = ((AUTO_PAY_SECONDS - Math.max(left, 0)) / AUTO_PAY_SECONDS) * 100;

  return (
    <div
      className={docked
        ? 'pointer-events-none fixed inset-x-0 bottom-0 z-50 flex justify-center p-3 sm:inset-x-auto sm:right-4 sm:bottom-4 sm:p-0'
        : 'fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-ink/35 p-4 backdrop-blur-sm'}
      role="dialog" aria-modal={docked ? undefined : true} aria-labelledby="upi-demo-title"
    >
      <div className={`pointer-events-auto relative w-full overflow-hidden rounded-2xl bg-surface shadow-xl ${docked ? 'max-w-xs border border-line' : 'max-w-sm'}`}>
        <div className="flex items-center gap-2 bg-warning-soft px-4 py-2.5 text-warning">
          <ShieldAlert className="size-4 shrink-0" />
          <p className="text-xs font-semibold">Demo payment mode · just for showing. No real money is charged.</p>
        </div>
        {!sent && (
          <button type="button" onClick={onCancel} aria-label="Cancel demo payment" className="absolute right-2 top-11 grid size-9 place-items-center rounded-full text-muted hover:bg-subtle hover:text-ink">
            <X className="size-4" />
          </button>
        )}
        <div className={docked ? 'px-4 pb-4 pt-3 text-center' : 'px-6 pb-6 pt-5 text-center'}>
          <h2 id="upi-demo-title" className="flex items-center justify-center gap-2 text-lg font-semibold text-ink"><QrCode className="size-5 text-brand" />{heading}</h2>
          {intro && <p className="mt-1 text-sm text-ink-soft">{intro}</p>}
          <p className="mt-0.5 text-2xl font-semibold tabular-nums text-ink">{inr(total)}</p>

          <div className={`relative mx-auto aspect-square rounded-xl border border-line bg-[#fffefa] p-2 ${docked ? 'mt-2 w-32' : 'mt-4 w-56'}`}>
            {qr ? (
              <img src={qr} alt="Demo QR code. It holds a note saying this is not a real payment and cannot be paid." className={`size-full transition-opacity ${confirming ? 'opacity-25' : ''}`} />
            ) : (
              <div className="grid size-full place-items-center text-xs text-muted">{qr === '' ? 'QR unavailable' : <Loader2 className="size-6 animate-spin" />}</div>
            )}
            <span className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 -rotate-12 rounded-md border-2 border-warning bg-surface/90 px-2 py-0.5 text-sm font-bold tracking-wide text-warning">DEMO</span>
            {confirming && (
              <div className="absolute inset-0 grid place-items-center">
                <span className="grid size-14 place-items-center rounded-full bg-success-soft text-success"><CheckCircle2 className="size-8" /></span>
              </div>
            )}
          </div>

          <div className={docked ? 'mt-2' : 'mt-4'} aria-live="polite">
            {confirming ? (
              <p className="inline-flex items-center gap-2 text-sm font-medium text-ink"><Loader2 className="size-4 animate-spin" />{confirmingText}</p>
            ) : (
              <p className="text-sm text-ink-soft">Waiting for payment… In demo mode it completes by itself in <strong className="tabular-nums">{Math.max(left, 0)}s</strong>.</p>
            )}
            <div className={`mx-auto mt-2 h-1.5 overflow-hidden ${docked ? 'w-32' : 'w-56'} rounded-full bg-subtle`}>
              <div className="h-full rounded-full bg-brand transition-[width] duration-1000 ease-linear motion-reduce:transition-none" style={{ width: `${confirming ? 100 : progress}%` }} />
            </div>
          </div>

          <p className={`${docked ? 'mt-2 text-[10.5px]' : 'mt-4 text-[11.5px]'} leading-snug text-muted`}>
            This QR is for show only: it holds a text note, not a UPI payment link, so scanning it with a real UPI app does nothing. No UPI PIN is ever asked for.
          </p>
          {!sent && <button type="button" onClick={onCancel} className="mt-3 text-sm font-medium text-brand hover:text-brand-deep">Cancel</button>}
        </div>
      </div>
    </div>
  );
}
