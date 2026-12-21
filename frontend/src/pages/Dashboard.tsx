import { Link, Navigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, MapPin, Receipt, ShoppingBag, SlidersHorizontal, UserRound } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { qk, useCart, useProfile } from '../lib/queries';
import type { OrderSummary } from '../lib/types';
import { Badge, Button, ErrorNote, Spinner } from '../components/ui';
import { dateTime, inr, STATUS_LABEL } from '../lib/format';

export function DashboardPage() {
  const profile = useProfile();
  const cart = useCart();
  const orders = useQuery({ queryKey: qk.orders, queryFn: () => api<{ orders: OrderSummary[] }>('/api/orders?page_size=6') });
  if (profile.isLoading || orders.isLoading) return <Spinner label="Loading dashboard…" />;
  if (profile.error) return <div className="mx-auto max-w-5xl p-6"><ErrorNote>{errorMessage(profile.error)}</ErrorNote></div>;
  const p = profile.data!;
  const active = orders.data?.orders.find((o) => !['DELIVERED', 'CANCELLED'].includes(o.status));
  return (
    <div className="mx-auto max-w-6xl px-4 py-8 md:px-6">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div><p className="eyebrow">Your account</p><h1 className="text-3xl">Welcome{p.name ? `, ${p.name}` : ''}</h1></div>
        <Link to="/restaurants"><Button>Discover restaurants</Button></Link>
      </div>
      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <section className="card p-5">
          <div className="mb-4 flex items-center justify-between"><h2 className="text-lg">Active order</h2><Receipt className="size-5 text-muted" /></div>
          {active ? <Link to={`/orders/${active.order_id}`} className="block rounded-lg bg-subtle p-4"><div className="flex items-start justify-between gap-3"><div><div className="font-medium">{active.restaurant.name}</div><div className="mt-1 text-xs text-muted">{STATUS_LABEL[active.status]} · {dateTime(active.placed_at)}</div></div><Badge tone="warning">{STATUS_LABEL[active.status]}</Badge></div><div className="mt-4 flex items-center justify-between text-sm"><span className="tabular-nums">{inr(active.total)}</span><span className="inline-flex items-center gap-1 text-brand">Track order <ArrowRight className="size-3.5" /></span></div></Link> : <div className="rounded-lg border border-dashed border-line py-8 text-center"><p className="text-sm text-muted">No active order right now.</p><Link to="/genie" className="mt-2 inline-block text-sm font-medium text-brand">Order with Genie</Link></div>}
        </section>
        <section className="card p-5">
          <div className="mb-4 flex items-center justify-between"><h2 className="text-lg">Account summary</h2><UserRound className="size-5 text-muted" /></div>
          <dl className="space-y-3 text-sm"><div className="flex justify-between gap-3"><dt className="text-muted">Diet</dt><dd className="font-medium">{p.diet}</dd></div><div className="flex justify-between gap-3"><dt className="text-muted">Allergens avoided</dt><dd className="text-right">{p.allergens.length ? p.allergens.join(', ') : 'None'}</dd></div><div className="flex justify-between gap-3"><dt className="text-muted">Default budget</dt><dd>{p.budget ? inr(p.budget) : 'No limit'}</dd></div></dl>
          <Link to="/dashboard/preferences" className="mt-5 inline-flex items-center gap-1 text-sm font-medium text-brand"><SlidersHorizontal className="size-4" />Edit preferences</Link>
        </section>
      </div>
      <div className="mt-4 grid gap-4 sm:grid-cols-3">
        <Link to="/dashboard/cart" className="card flex items-center gap-3 p-4 hover:shadow-[var(--shadow-lift)]"><ShoppingBag className="size-5 text-brand" /><div><div className="text-sm font-medium">Cart</div><div className="text-xs text-muted">{cart.data?.item_count ?? 0} items · {inr(cart.data?.total ?? 0)}</div></div></Link>
        <Link to="/dashboard/addresses" className="card flex items-center gap-3 p-4 hover:shadow-[var(--shadow-lift)]"><MapPin className="size-5 text-brand" /><div><div className="text-sm font-medium">Delivery address</div><div className="max-w-[220px] truncate text-xs text-muted">{p.delivery_address || p.city || 'Not set'}</div></div></Link>
        <Link to="/dashboard/orders" className="card flex items-center gap-3 p-4 hover:shadow-[var(--shadow-lift)]"><Receipt className="size-5 text-brand" /><div><div className="text-sm font-medium">Order history</div><div className="text-xs text-muted">{orders.data?.orders.length ?? 0} recent orders</div></div></Link>
      </div>
      <section className="mt-8"><div className="mb-3 flex items-center justify-between"><h2 className="text-lg">Recent orders</h2><Link to="/dashboard/orders" className="text-sm text-brand">View all</Link></div>{orders.data?.orders.length ? <div className="card divide-y divide-line">{orders.data.orders.slice(0, 5).map((o) => <Link key={o.order_id} to={`/orders/${o.order_id}`} className="flex items-center gap-4 p-4 hover:bg-subtle/50"><div className="min-w-0 flex-1"><div className="text-sm font-medium">{o.restaurant.name}</div><div className="text-xs text-muted">{dateTime(o.placed_at)} · {o.order_id.slice(-8)}</div></div><Badge tone={o.status === 'DELIVERED' ? 'success' : o.status === 'CANCELLED' ? 'danger' : 'warning'}>{STATUS_LABEL[o.status]}</Badge><div className="w-20 text-right text-sm tabular-nums">{inr(o.total)}</div></Link>)}</div> : <div className="card p-8 text-center text-sm text-muted">You have no orders yet.</div>}</section>
    </div>
  );
}

export function DashboardAlias() {
  return <Navigate to="/profile" replace />;
}
