import { CheckCircle2, XCircle } from 'lucide-react';
import type { Cart } from '../lib/types';
import { allergenLabel, DIET_LABEL, inr } from '../lib/format';

/**
 * The checks Twiggy's backend ran on this cart, read from the cart it returned (line `ok` flags and
 * cart `issues`). Nothing is computed or assumed here; place_order revalidates everything again.
 */
export function ValidationChecks({ cart, className = '' }: { cart: Cart; className?: string }) {
  const codes = new Set(cart.issues.map((i) => i.code));
  const r = cart.restrictions;
  const allLinesOk = cart.items.every((i) => i.ok);
  const checks = [
    {
      ok: allLinesOk,
      label: `Diet: ${DIET_LABEL[r.diet] ?? r.diet}`,
      detail: allLinesOk ? 'Every dish fits' : 'A dish does not fit',
    },
    {
      ok: allLinesOk,
      label: r.allergens.length ? `Allergens: no ${r.allergens.map(allergenLabel).join(', ')}` : 'Allergens',
      detail: r.allergens.length ? (allLinesOk ? 'None found in these dishes' : 'Conflict found') : 'None declared',
    },
    {
      ok: !codes.has('BUDGET_EXCEEDED'),
      label: r.budget_limit != null ? `Budget: ${inr(r.budget_limit)}` : 'Budget',
      detail: r.budget_limit == null ? 'No limit set' : codes.has('BUDGET_EXCEEDED') ? `Total ${inr(cart.total)} is over` : `Total ${inr(cart.total)} fits, fees included`,
    },
    {
      ok: !codes.has('RESTAURANT_CLOSED') && !codes.has('RESTAURANT_NOT_DELIVERABLE') && !codes.has('DISH_UNAVAILABLE'),
      label: 'Restaurant & dishes',
      detail: codes.has('RESTAURANT_CLOSED') ? 'Restaurant is closed' : codes.has('RESTAURANT_NOT_DELIVERABLE') ? 'Does not deliver to you' : codes.has('DISH_UNAVAILABLE') ? 'A dish is unavailable' : 'Open and available',
    },
  ];
  return (
    <ul className={`grid gap-1.5 text-xs sm:grid-cols-2 ${className}`} aria-label="Order checks">
      {checks.map((c) => (
        <li key={c.label} className="flex items-start gap-1.5">
          {c.ok ? <CheckCircle2 className="mt-px size-3.5 shrink-0 text-success" aria-hidden /> : <XCircle className="mt-px size-3.5 shrink-0 text-danger" aria-hidden />}
          <span className="min-w-0">
            <span className="font-medium text-ink">{c.label}</span>
            <span className="text-muted"> · {c.detail}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
