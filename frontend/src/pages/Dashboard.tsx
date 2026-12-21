import { Link, Navigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowRight,
  Compass,
  MapPin,
  MessagesSquare,
  Receipt,
  ShoppingBag,
  SlidersHorizontal,
  Wallet,
} from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { qk, useCart, useProfile } from '../lib/queries';
import type { Insights, OrderSummary } from '../lib/types';
import { PageHeader } from '../components/DashboardShell';
import { Badge, Button, ErrorNote, Spinner } from '../components/ui';
import { allergenLabel, dateTime, DIET_LABEL, inr, STATUS_LABEL } from '../lib/format';

const statusTone = (status: string): 'success' | 'danger' | 'warning' =>
  status === 'DELIVERED' ? 'success' : status === 'CANCELLED' ? 'danger' : 'warning';

export function DashboardPage() {
  const profile = useProfile();
  const cart = useCart();
  const orders = useQuery({
    queryKey: qk.orders,
    queryFn: () => api<{ orders: OrderSummary[] }>('/api/orders?page_size=20'),
  });
  const insights = useQuery({
    queryKey: qk.insights,
    queryFn: () => api<Insights>('/api/preferences/insights'),
  });

  if (profile.isLoading || orders.isLoading) return <Spinner label="Loading your dashboard…" />;
  if (profile.error) {
    return (
      <div className="mx-auto max-w-6xl p-6">
        <ErrorNote>{errorMessage(profile.error)}</ErrorNote>
      </div>
    );
  }

  const p = profile.data!;
  const allOrders = orders.data?.orders ?? [];
  const active = allOrders.find((o) => !['DELIVERED', 'CANCELLED'].includes(o.status));
  const cartCount = cart.data?.item_count ?? 0;
  const greetingName = p.name?.trim().split(/\s+/)[0] || '';

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader
        eyebrow="Overview"
        title={`Welcome back${greetingName ? `, ${greetingName}` : ''}.`}
        description="Manage your active orders, saved preferences, and discover dishes tailored to the way you eat."
        actions={
          <>
            <Link to="/genie">
              <Button variant="secondary" className="h-9 rounded-[6px] text-sm">
                <MessagesSquare className="size-4" strokeWidth={1.75} aria-hidden="true" />
                Order with Genie
              </Button>
            </Link>
            <Link to="/restaurants">
              <Button className="h-9 rounded-[6px] text-sm">
                <Compass className="size-4" strokeWidth={1.75} aria-hidden="true" />
                Discover restaurants
              </Button>
            </Link>
          </>
        }
      />

      {/* Key Metrics Strip */}
      <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="card p-4 sm:p-5">
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>Orders placed</span>
            <Receipt className="size-4 text-brand" strokeWidth={1.75} aria-hidden="true" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-ink">
            {insights.data?.order_count ?? allOrders.length}
          </div>
          <p className="mt-1 text-xs text-muted">
            {active ? '1 active order in progress' : 'No active order right now'}
          </p>
        </div>

        <Link to="/cart" className="card block p-4 transition-colors hover:border-sage sm:p-5">
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>My cart</span>
            <ShoppingBag className="size-4 text-brand" strokeWidth={1.75} aria-hidden="true" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-ink">
            {cartCount} {cartCount === 1 ? 'item' : 'items'}
          </div>
          <p className="mt-1 text-xs text-muted tabular-nums">
            {cartCount > 0 ? `Total ${inr(cart.data?.total ?? 0)}` : 'Your cart is empty'}
          </p>
        </Link>

        <Link
          to="/dashboard/preferences"
          className="card block p-4 transition-colors hover:border-sage sm:p-5"
        >
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>Dietary preference</span>
            <SlidersHorizontal className="size-4 text-brand" strokeWidth={1.75} aria-hidden="true" />
          </div>
          <div className="mt-2 text-2xl font-semibold text-ink">
            {DIET_LABEL[p.diet] ?? p.diet}
          </div>
          <p className="mt-1 truncate text-xs text-muted">
            {p.allergens.length > 0
              ? `Avoiding ${p.allergens.length} allergen${p.allergens.length === 1 ? '' : 's'}`
              : 'No allergens excluded'}
          </p>
        </Link>

        <Link
          to="/dashboard/preferences"
          className="card block p-4 transition-colors hover:border-sage sm:p-5"
        >
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>Default budget</span>
            <Wallet className="size-4 text-brand" strokeWidth={1.75} aria-hidden="true" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-ink">
            {p.budget ? inr(p.budget) : 'Flexible'}
          </div>
          <p className="mt-1 text-xs text-muted">
            {p.budget ? 'Per-order ceiling applied' : 'No default limit set'}
          </p>
        </Link>
      </div>

      {/* Main Content Grid */}
      <div className="grid gap-6 xl:grid-cols-[1.55fr_1fr]">
        {/* Left Column — Active Order & Recent Orders */}
        <div className="space-y-6">
          <section className="card p-5">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-base font-semibold text-ink">Active order</h2>
              {active && (
                <Link
                  to={`/orders/${active.order_id}`}
                  className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:text-brand-deep"
                >
                  Live tracking
                  <ArrowRight className="size-3.5" aria-hidden="true" />
                </Link>
              )}
            </div>

            {active ? (
              <Link
                to={`/orders/${active.order_id}`}
                className="block rounded-[6px] border border-line bg-bg p-4 transition-colors hover:border-sage"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-ink">{active.restaurant.name}</div>
                    <div className="mt-1 text-xs text-muted">
                      Placed {dateTime(active.placed_at)} ·{' '}
                      <span className="font-mono">{active.order_id.slice(-8)}</span>
                    </div>
                  </div>
                  <Badge tone="warning">{STATUS_LABEL[active.status]}</Badge>
                </div>
                <div className="mt-4 flex items-center justify-between border-t border-line pt-3 text-sm">
                  <span className="font-medium tabular-nums text-ink">{inr(active.total)}</span>
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-brand">
                    View details
                    <ArrowRight className="size-3.5" aria-hidden="true" />
                  </span>
                </div>
              </Link>
            ) : (
              <div className="rounded-[6px] border border-dashed border-line bg-bg/60 px-4 py-8 text-center">
                <p className="text-sm font-medium text-ink">No active order right now</p>
                <p className="mt-1 text-xs text-muted">
                  Browse local menus or ask Genie for dishes matching your preferences.
                </p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  <Link to="/restaurants">
                    <Button size="sm" variant="secondary" className="rounded-[6px]">
                      Explore restaurants
                    </Button>
                  </Link>
                  <Link to="/genie">
                    <Button size="sm" className="rounded-[6px]">
                      Start Genie chat
                    </Button>
                  </Link>
                </div>
              </div>
            )}
          </section>

          <section className="card overflow-hidden">
            <div className="flex items-center justify-between border-b border-line px-5 py-4">
              <h2 className="text-base font-semibold text-ink">Recent orders</h2>
              <Link
                to="/orders"
                className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:text-brand-deep"
              >
                View all
                <ArrowRight className="size-3.5" aria-hidden="true" />
              </Link>
            </div>

            {allOrders.length > 0 ? (
              <>
                {/* Mobile card list */}
                <div className="divide-y divide-line sm:hidden">
                  {allOrders.slice(0, 6).map((o) => (
                    <Link
                      key={o.order_id}
                      to={`/orders/${o.order_id}`}
                      className="block px-5 py-4 transition-colors hover:bg-bg/70"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate font-medium text-ink">{o.restaurant.name}</div>
                          <div className="mt-0.5 text-xs text-muted">{dateTime(o.placed_at)}</div>
                        </div>
                        <Badge tone={statusTone(o.status)}>{STATUS_LABEL[o.status]}</Badge>
                      </div>
                      <div className="mt-2 flex items-center justify-between">
                        <span className="font-mono text-xs text-muted">{o.order_id.slice(-8)}</span>
                        <span className="text-sm font-medium tabular-nums text-ink">{inr(o.total)}</span>
                      </div>
                    </Link>
                  ))}
                </div>
                {/* Desktop table */}
                <div className="hidden overflow-x-auto sm:block">
                  <table className="w-full min-w-[580px] text-left text-sm">
                    <thead className="border-b border-line bg-bg text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">
                      <tr>
                        <th className="px-5 py-2.5">Order ID</th>
                        <th className="px-4 py-2.5">Restaurant</th>
                        <th className="px-4 py-2.5">Date</th>
                        <th className="px-4 py-2.5 text-right">Total</th>
                        <th className="px-4 py-2.5">Status</th>
                        <th className="px-5 py-2.5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {allOrders.slice(0, 6).map((o) => (
                        <tr key={o.order_id} className="transition-colors hover:bg-bg/70">
                          <td className="px-5 py-3 font-mono text-xs text-muted">
                            {o.order_id.slice(-8)}
                          </td>
                          <td className="px-4 py-3 font-medium text-ink">{o.restaurant.name}</td>
                          <td className="px-4 py-3 text-xs text-muted">{dateTime(o.placed_at)}</td>
                          <td className="px-4 py-3 text-right font-medium tabular-nums text-ink">
                            {inr(o.total)}
                          </td>
                          <td className="px-4 py-3">
                            <Badge tone={statusTone(o.status)}>{STATUS_LABEL[o.status]}</Badge>
                          </td>
                          <td className="px-5 py-3 text-right">
                            <Link
                              to={`/orders/${o.order_id}`}
                              className="text-xs font-medium text-brand hover:text-brand-deep hover:underline"
                            >
                              View details
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <div className="px-5 py-10 text-center text-sm text-muted">
                You have not placed any orders yet.
              </div>
            )}
          </section>
        </div>

        {/* Right Column — Preferences, Address, Favourites */}
        <div className="space-y-6">
          <section className="card p-5">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-base font-semibold text-ink">Food preferences</h2>
              <Link
                to="/dashboard/preferences"
                className="text-xs font-medium text-brand hover:text-brand-deep hover:underline"
              >
                Edit
              </Link>
            </div>
            <dl className="divide-y divide-line text-sm">
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="text-muted">Diet</dt>
                <dd className="font-medium text-ink">{DIET_LABEL[p.diet] ?? p.diet}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="text-muted">Default budget</dt>
                <dd className="font-medium tabular-nums text-ink">
                  {p.budget ? inr(p.budget) : 'No limit'}
                </dd>
              </div>
              <div className="py-2.5">
                <dt className="mb-1.5 text-muted">Excluded allergens</dt>
                <dd className="flex flex-wrap gap-1.5">
                  {p.allergens.length > 0 ? (
                    p.allergens.map((a) => (
                      <span
                        key={a}
                        className="rounded border border-danger/25 bg-danger-soft px-2 py-0.5 text-xs font-medium text-danger"
                      >
                        {allergenLabel(a)}
                      </span>
                    ))
                  ) : (
                    <span className="text-xs text-muted">None declared</span>
                  )}
                </dd>
              </div>
            </dl>
          </section>

          <section className="card p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-semibold text-ink">Saved delivery address</h2>
              <Link
                to="/dashboard/addresses"
                className="text-xs font-medium text-brand hover:text-brand-deep hover:underline"
              >
                Manage
              </Link>
            </div>
            <div className="flex items-start gap-3 rounded-[6px] border border-line bg-bg p-3.5">
              <MapPin
                className="mt-0.5 size-4 shrink-0 text-brand"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <div className="min-w-0 text-sm">
                <div className="font-medium text-ink">{p.city ?? 'City not set'}</div>
                <p className="mt-0.5 text-xs leading-relaxed text-muted">
                  {p.delivery_address || 'Add a street address to keep delivery details ready.'}
                </p>
              </div>
            </div>
          </section>

          {insights.data && insights.data.favourite_dishes.length > 0 && (
            <section className="card p-5">
              <h2 className="mb-3 text-base font-semibold text-ink">Ordered most</h2>
              <ul className="divide-y divide-line text-sm">
                {insights.data.favourite_dishes.slice(0, 4).map((d) => (
                  <li key={d.dish_id} className="flex items-center justify-between gap-3 py-2.5">
                    <div className="min-w-0">
                      <div className="truncate font-medium text-ink">{d.name}</div>
                      <div className="truncate text-xs text-muted">{d.restaurant_name}</div>
                    </div>
                    <span className="shrink-0 text-xs font-medium tabular-nums text-muted">
                      ×{d.times_ordered}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

export function DashboardAlias() {
  return <Navigate to="/profile" replace />;
}
