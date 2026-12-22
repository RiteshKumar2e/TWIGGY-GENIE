import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Heart, Plus, Repeat, Store, UtensilsCrossed } from 'lucide-react';
import { api, ApiError, errorMessage } from '../lib/api';
import { qk, useAddToCart } from '../lib/queries';
import type { Insights, OrderSummary } from '../lib/types';
import { inr } from '../lib/format';
import { PageHeader } from '../components/DashboardShell';
import { Button, ErrorNote, Spinner } from '../components/ui';

/** Favourites are learned from real order history: nothing here is curated or invented. */
export function FavouritesPage() {
  const insights = useQuery({ queryKey: qk.insights, queryFn: () => api<Insights>('/api/preferences/insights') });
  const orders = useQuery({ queryKey: qk.orders, queryFn: () => api<{ orders: OrderSummary[] }>('/api/orders?page_size=20') });
  const add = useAddToCart();
  const [notice, setNotice] = useState<{ id: string; text: string; conflict?: boolean } | null>(null);

  // Restaurants ranked by how often the customer ordered from them (cancelled orders excluded).
  const restaurants = useMemo(() => {
    const m = new Map<string, { id: string; name: string; count: number; spent: number; last: string }>();
    for (const o of orders.data?.orders ?? []) {
      if (o.status === 'CANCELLED') continue;
      const r = m.get(o.restaurant.id) ?? { id: o.restaurant.id, name: o.restaurant.name, count: 0, spent: 0, last: o.placed_at };
      r.count++;
      r.spent += o.total;
      if (o.placed_at > r.last) r.last = o.placed_at;
      m.set(o.restaurant.id, r);
    }
    return [...m.values()].sort((a, b) => b.count - a.count || b.last.localeCompare(a.last)).slice(0, 6);
  }, [orders.data]);

  const addDish = (dishId: string, name: string, replace = false) =>
    add.mutate(
      { dish_id: dishId, quantity: 1, replace_cart: replace || undefined },
      {
        onSuccess: () => setNotice({ id: dishId, text: `${name} added to your cart.` }),
        onError: (e) =>
          setNotice({ id: dishId, text: errorMessage(e), conflict: e instanceof ApiError && e.status === 409 }),
      },
    );

  if (insights.isLoading || orders.isLoading) return <Spinner label="Loading favourites…" />;
  if (insights.error) return <div className="mx-auto max-w-6xl p-6"><ErrorNote>{errorMessage(insights.error)}</ErrorNote></div>;
  const ins = insights.data!;
  const empty = ins.favourite_dishes.length === 0 && restaurants.length === 0;

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Your taste" title="Favourites" description="Dishes and restaurants you come back to, learned from your orders. Only dishes that still fit your diet and allergens appear here." />

      {empty ? (
        <div className="card grid place-items-center px-6 py-14 text-center">
          <Heart className="size-8 text-muted" strokeWidth={1.5} />
          <p className="mt-3 font-medium text-ink">No favourites yet</p>
          <p className="mt-1 max-w-sm text-sm text-muted">Order a few times and your go-to dishes and restaurants will show up here, ready to add in one tap.</p>
          <div className="mt-5 flex gap-2">
            <Link to="/restaurants"><Button variant="secondary" size="sm">Explore restaurants</Button></Link>
            <Link to="/genie"><Button size="sm">Order with Genie</Button></Link>
          </div>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
          <section className="card p-5">
            <h2 className="mb-3 flex items-center gap-2 text-base font-semibold text-ink"><UtensilsCrossed className="size-4 text-brand" />Dishes you order most</h2>
            {ins.favourite_dishes.length === 0 ? (
              <p className="text-sm text-muted">No dish has been ordered more than once yet.</p>
            ) : (
              <ul className="divide-y divide-line">
                {ins.favourite_dishes.map((d, i) => (
                  <li key={d.dish_id} className="py-3">
                    <div className="flex items-center gap-3">
                      <span className="grid size-8 shrink-0 place-items-center rounded-full bg-brand-soft text-xs font-semibold text-brand">{i + 1}</span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-ink">{d.name}</div>
                        <div className="truncate text-xs text-muted">
                          <Link to={`/restaurants/${d.restaurant_id}`} className="hover:text-brand hover:underline">{d.restaurant_name ?? 'Restaurant'}</Link> · ordered {d.times_ordered}× · {inr(d.price)}
                        </div>
                      </div>
                      <Button size="sm" variant="secondary" loading={add.isPending && add.variables?.dish_id === d.dish_id} onClick={() => addDish(d.dish_id, d.name)} aria-label={`Add ${d.name} to cart`}>
                        <Plus className="size-3.5" />Add
                      </Button>
                    </div>
                    {notice?.id === d.dish_id && (
                      <div className={`mt-2 flex flex-wrap items-center gap-2 rounded-[6px] px-3 py-2 text-xs ${notice.conflict ? 'bg-warning-soft text-ink-soft' : 'bg-success-soft text-success'}`} role="status">
                        <span>{notice.text}</span>
                        {notice.conflict && (
                          <button type="button" className="font-medium text-brand hover:underline" onClick={() => addDish(d.dish_id, d.name, true)}>Start a new cart with this</button>
                        )}
                        {!notice.conflict && <Link to="/cart" className="font-medium text-brand hover:underline">View cart</Link>}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <div className="space-y-6">
            <section className="card p-5">
              <h2 className="mb-3 flex items-center gap-2 text-base font-semibold text-ink"><Store className="size-4 text-brand" />Restaurants you love</h2>
              <ul className="space-y-2">
                {restaurants.map((r) => (
                  <li key={r.id}>
                    <Link to={`/restaurants/${r.id}`} className="flex items-center gap-3 rounded-[6px] border border-line p-3 transition-colors hover:border-sage hover:bg-bg">
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-ink">{r.name}</div>
                        <div className="text-xs text-muted">{r.count} order{r.count === 1 ? '' : 's'} · {inr(r.spent)} spent</div>
                      </div>
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-brand"><Repeat className="size-3.5" />Order again</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
            {ins.favourite_cuisines.length > 0 && (
              <section className="card p-5">
                <h2 className="mb-3 text-base font-semibold text-ink">Cuisines you pick</h2>
                <div className="flex flex-wrap gap-2">
                  {ins.favourite_cuisines.map((c) => (
                    <Link key={c.cuisine} to={`/restaurants?cuisine=${encodeURIComponent(c.cuisine)}`} className="rounded-full border border-line bg-bg px-3 py-1.5 text-sm text-ink-soft hover:border-sage hover:text-ink">
                      {c.cuisine} <span className="text-xs text-muted">· {c.orders}</span>
                    </Link>
                  ))}
                </div>
              </section>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
