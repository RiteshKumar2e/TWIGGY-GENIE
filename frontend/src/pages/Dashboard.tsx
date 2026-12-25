import type { ReactNode } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  CheckCircle2,
  CircleAlert,
  Compass,
  IndianRupee,
  MapPin,
  MessagesSquare,
  Receipt,
  ShoppingBag,
  TrendingUp,
} from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { qk, useCart, useProfile } from '../lib/queries';
import type { Insights, OrderSummary, Profile } from '../lib/types';
import { PageHeader } from '../components/DashboardShell';
import { Button, ErrorNote, Spinner } from '../components/ui';
import { allergenLabel, DIET_LABEL, inr, STATUS_LABEL } from '../lib/format';
import { ActiveOrder, Discovery, GenieActivity, GenieLauncher, LiveCartPreview, RecentOrders } from '../components/DashboardSections';

function greeting(d = new Date()): string {
  const h = d.getHours();
  return h < 5 ? 'Good evening' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

/** One headline number with its icon tile. Every value shown comes from the API, never a placeholder. */
function Metric({ to, label, value, hint, icon, tone = 'brand' }: { to: string; label: string; value: ReactNode; hint: ReactNode; icon: ReactNode; tone?: 'brand' | 'success' | 'warning' }) {
  const tile = tone === 'success' ? 'bg-success-soft text-success' : tone === 'warning' ? 'bg-warning-soft text-warning' : 'bg-brand-soft text-brand';
  return (
    <Link to={to} className="card group flex items-start gap-3.5 p-4 transition-all hover:-translate-y-0.5 hover:border-sage hover:shadow-md sm:p-5">
      <span className={`grid size-10 shrink-0 place-items-center rounded-[8px] ${tile}`} aria-hidden="true">{icon}</span>
      <span className="min-w-0">
        <span className="block text-xs font-medium text-muted">{label}</span>
        <span className="mt-0.5 block truncate text-xl font-semibold tabular-nums tracking-[-0.01em] text-ink">{value}</span>
        <span className="mt-0.5 block truncate text-xs text-muted">{hint}</span>
      </span>
    </Link>
  );
}

/** Diet, allergens, budget and delivery location in one place, with what is still missing. */
function ProfileCard({ p }: { p: Profile }) {
  const pinned = p.delivery_lat != null && p.delivery_lng != null;
  return (
    <section className="card p-5">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-base font-semibold text-ink">Your profile</h2>
        <Link to="/dashboard/preferences" className="text-xs font-medium text-brand hover:text-brand-deep hover:underline">Edit</Link>
      </div>
      <dl className="grid grid-cols-2 gap-3 text-sm">
        <div className="rounded-[6px] bg-bg p-3">
          <dt className="text-xs text-muted">Diet</dt>
          <dd className="mt-0.5 font-medium text-ink">{DIET_LABEL[p.diet] ?? p.diet}</dd>
        </div>
        <div className="rounded-[6px] bg-bg p-3">
          <dt className="text-xs text-muted">Budget per order</dt>
          <dd className="mt-0.5 font-medium tabular-nums text-ink">{p.budget ? inr(p.budget) : 'Flexible'}</dd>
        </div>
        <div className="col-span-2 rounded-[6px] bg-bg p-3">
          <dt className="text-xs text-muted">Allergens Genie avoids</dt>
          <dd className="mt-1.5 flex flex-wrap gap-1.5">
            {p.allergens.length > 0 ? (
              p.allergens.map((a) => (
                <span key={a} className="rounded border border-danger/25 bg-danger-soft px-2 py-0.5 text-xs font-medium text-danger">{allergenLabel(a)}</span>
              ))
            ) : (
              <span className="text-xs text-muted">None declared</span>
            )}
          </dd>
        </div>
      </dl>
      <div className="mt-3 flex items-start gap-3 rounded-[6px] border border-line p-3">
        <MapPin className="mt-0.5 size-4 shrink-0 text-brand" strokeWidth={1.75} aria-hidden="true" />
        <div className="min-w-0 flex-1 text-sm">
          <div className="font-medium text-ink">{p.city ?? 'City not set'}</div>
          <p className="mt-0.5 truncate text-xs text-muted">{p.delivery_address || 'No street address saved'}</p>
          <p className={`mt-1.5 inline-flex items-center gap-1 text-xs font-medium ${pinned ? 'text-success' : 'text-warning'}`}>
            {pinned ? <CheckCircle2 className="size-3.5" aria-hidden="true" /> : <CircleAlert className="size-3.5" aria-hidden="true" />}
            {pinned ? 'Delivery pin saved for live tracking' : 'No delivery pin: tracking uses your city centre'}
          </p>
        </div>
        <Link to="/dashboard/addresses" className="shrink-0 text-xs font-medium text-brand hover:underline">{pinned ? 'Change' : 'Set pin'}</Link>
      </div>
    </section>
  );
}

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
  const firstName = p.name?.trim().split(/\s+/)[0] || '';
  const ins = insights.data;
  const orderCount = ins?.order_count ?? allOrders.filter((o) => o.status !== 'CANCELLED').length;
  // Insights' average is over the same non-cancelled orders it counts, so the product is the total spent.
  const totalSpent = ins?.average_order_value != null ? Math.round(ins.average_order_value * ins.order_count) : null;
  const delivered = allOrders.filter((o) => o.status === 'DELIVERED').length;
  const today = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader
        eyebrow={today}
        title={`${greeting()}${firstName ? `, ${firstName}` : ''}.`}
        description={
          active
            ? `Your order from ${active.restaurant.name} is ${(STATUS_LABEL[active.status] ?? active.status).toLowerCase()}. Follow it live below.`
            : 'Order from local kitchens or let Genie build a meal that fits your diet and budget.'
        }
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

      {/* A live order is the most important thing on the page: full width, first. */}
      {active && (
        <div className="mb-6">
          <ActiveOrder orderId={active.order_id} />
        </div>
      )}

      <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Metric
          to="/orders"
          label="Orders"
          icon={<Receipt className="size-5" strokeWidth={1.75} />}
          value={orderCount}
          hint={active ? `1 in progress · ${delivered} delivered` : delivered ? `${delivered} delivered` : 'No orders yet'}
          tone={active ? 'warning' : 'brand'}
        />
        <Metric
          to="/orders"
          label="Total spent"
          icon={<IndianRupee className="size-5" strokeWidth={1.75} />}
          value={totalSpent != null ? inr(totalSpent) : inr(0)}
          hint={orderCount ? `Across ${orderCount} order${orderCount === 1 ? '' : 's'}` : 'Nothing spent yet'}
        />
        <Metric
          to="/orders"
          label="Average order"
          icon={<TrendingUp className="size-5" strokeWidth={1.75} />}
          value={ins?.average_order_value != null ? inr(Math.round(ins.average_order_value)) : '—'}
          hint={p.budget ? `Your budget: ${inr(p.budget)}` : 'No budget limit set'}
          tone="success"
        />
        <Metric
          to="/cart"
          label="Cart"
          icon={<ShoppingBag className="size-5" strokeWidth={1.75} />}
          value={`${cartCount} ${cartCount === 1 ? 'item' : 'items'}`}
          hint={cart.isLoading ? 'Loading…' : cartCount > 0 ? `${inr(cart.data?.total ?? 0)} · ${cart.data?.restaurant?.name ?? ''}` : 'Your cart is empty'}
        />
      </div>

      <GenieLauncher profile={p} hasOrders={allOrders.length > 0} />

      {/* min-w-0: a grid column may not grow past the screen to fit its widest child (map, long rows). */}
      <div className="grid gap-6 xl:grid-cols-[1.55fr_1fr]">
        <div className="min-w-0 space-y-6">
          {!active && <ActiveOrder orderId={undefined} />}
          <RecentOrders orders={allOrders} />
        </div>

        <div className="min-w-0 space-y-6">
          <LiveCartPreview />
          <ProfileCard p={p} />
          {ins && ins.favourite_dishes.length > 0 && (
            <section className="card p-5">
              <h2 className="mb-3 text-base font-semibold text-ink">Ordered most</h2>
              <ul className="divide-y divide-line text-sm">
                {ins.favourite_dishes.slice(0, 4).map((d, i) => (
                  <li key={d.dish_id} className="flex items-center gap-3 py-2.5">
                    <span className="grid size-6 shrink-0 place-items-center rounded-full bg-brand-soft text-[11px] font-semibold text-brand">{i + 1}</span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium text-ink">{d.name}</div>
                      <div className="truncate text-xs text-muted">{d.restaurant_name}</div>
                    </div>
                    <span className="shrink-0 text-xs font-medium tabular-nums text-muted">×{d.times_ordered}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <GenieActivity />
        </div>
      </div>

      <Discovery profile={p} favouriteCuisines={ins?.favourite_cuisines.map((c) => c.cuisine) ?? []} />
    </div>
  );
}

export function DashboardAlias() {
  return <Navigate to="/profile" replace />;
}
