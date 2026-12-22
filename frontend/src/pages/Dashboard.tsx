import { Link, Navigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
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
import { Button, ErrorNote, Spinner } from '../components/ui';
import { allergenLabel, DIET_LABEL, inr, STATUS_LABEL } from '../lib/format';
import { ActiveOrder, Discovery, GenieActivity, GenieLauncher, LiveCartPreview, RecentOrders } from '../components/DashboardSections';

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
        <Link to="/orders" className="card block p-4 transition-colors hover:border-sage sm:p-5">
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>Orders placed</span>
            <Receipt className="size-4 text-brand" strokeWidth={1.75} aria-hidden="true" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-ink">
            {insights.data?.order_count ?? allOrders.length}
          </div>
          <p className="mt-1 text-xs text-muted">
            {active
              ? `${STATUS_LABEL[active.status]} · ${active.restaurant.name}`
              : insights.data?.average_order_value != null
                ? `Average order ${inr(Math.round(insights.data.average_order_value))}`
                : 'No active order right now'}
          </p>
        </Link>

        <Link to="/cart" className="card block p-4 transition-colors hover:border-sage sm:p-5">
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>My cart</span>
            <ShoppingBag className="size-4 text-brand" strokeWidth={1.75} aria-hidden="true" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-ink">
            {cartCount} {cartCount === 1 ? 'item' : 'items'}
          </div>
          <p className="mt-1 text-xs text-muted tabular-nums">
            {cart.isLoading ? 'Loading…' : cartCount > 0 ? `${inr(cart.data?.total ?? 0)} · ${cart.data?.restaurant?.name ?? ''}` : 'Your cart is empty'}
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

      <GenieLauncher profile={p} hasOrders={allOrders.length > 0} />

      {/* Main Content Grid */}
      <div className="grid gap-6 xl:grid-cols-[1.55fr_1fr]">
        {/* Left Column — Active Order & Recent Orders */}
        <div className="space-y-6">
          <ActiveOrder orderId={active?.order_id} />
          <RecentOrders orders={allOrders} />
        </div>

        {/* Right Column — Preferences, Address, Favourites */}
        <div className="space-y-6">
          <LiveCartPreview />
          <GenieActivity />
          <section className="card p-5">
            <div className="mb-1 flex items-center justify-between">
              <h2 className="text-base font-semibold text-ink">Food preferences</h2>
              <Link
                to="/dashboard/preferences"
                className="text-xs font-medium text-brand hover:text-brand-deep hover:underline"
              >
                Edit
              </Link>
            </div>
            <p className="mb-3 text-xs text-muted">
              Genie uses your food preferences to help filter recommendations and validate your orders.
            </p>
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
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="text-muted">City</dt>
                <dd className="font-medium text-ink">{p.city ?? 'Not set'}</dd>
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

      <Discovery profile={p} favouriteCuisines={insights.data?.favourite_cuisines.map((c) => c.cuisine) ?? []} />
    </div>
  );
}

export function DashboardAlias() {
  return <Navigate to="/profile" replace />;
}
