import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { MessagesSquare, Receipt, Search } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { qk } from '../lib/queries';
import type { OrderSummary } from '../lib/types';
import { dateTime, inr, STATUS_LABEL } from '../lib/format';
import { PageHeader } from '../components/DashboardShell';
import { Badge, Button, EmptyState, ErrorNote, Spinner } from '../components/ui';

const tone = (s: string) =>
  (s === 'DELIVERED' ? 'success' : s === 'CANCELLED' ? 'danger' : 'warning') as
    | 'success'
    | 'danger'
    | 'warning';

type Filter = 'all' | 'active' | 'delivered' | 'cancelled';

export function OrdersPage() {
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const orders = useQuery({
    queryKey: qk.orders,
    queryFn: () => api<{ orders: OrderSummary[] }>('/api/orders?page_size=50'),
  });

  const filtered = useMemo(() => {
    const list = orders.data?.orders ?? [];
    return list.filter((o) => {
      if (filter === 'active' && ['DELIVERED', 'CANCELLED'].includes(o.status)) return false;
      if (filter === 'delivered' && o.status !== 'DELIVERED') return false;
      if (filter === 'cancelled' && o.status !== 'CANCELLED') return false;
      if (query.trim()) {
        const q = query.trim().toLowerCase();
        return (
          o.restaurant.name.toLowerCase().includes(q) || o.order_id.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [orders.data?.orders, filter, query]);

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader
        eyebrow="Orders"
        title="My orders"
        description="Track active deliveries and review your complete ordering history."
        actions={
          <Link to="/genie">
            <Button className="h-9 rounded-[6px] text-sm">
              <MessagesSquare className="size-4" strokeWidth={1.75} aria-hidden="true" />
              Order with Genie
            </Button>
          </Link>
        }
      />

      {/* Filter & Search Bar */}
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1 rounded-[6px] border border-line bg-surface p-1">
          {(
            [
              { id: 'all', label: 'All orders' },
              { id: 'active', label: 'Active' },
              { id: 'delivered', label: 'Delivered' },
              { id: 'cancelled', label: 'Cancelled' },
            ] as Array<{ id: Filter; label: string }>
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`rounded-[5px] px-3 py-1.5 text-xs font-medium transition-colors ${
                filter === f.id
                  ? 'bg-brand-soft text-brand-deep'
                  : 'text-muted hover:bg-subtle hover:text-ink'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-72">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted"
            aria-hidden="true"
          />
          <input
            type="search"
            className="input h-9 pl-9 text-sm"
            placeholder="Search restaurant or order ID…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search orders"
          />
        </div>
      </div>

      {orders.isLoading && <Spinner label="Loading your orders…" />}
      {orders.error && <ErrorNote>{errorMessage(orders.error)}</ErrorNote>}

      {!orders.isLoading && !orders.error && filtered.length === 0 && (
        <div className="card">
          <EmptyState
            icon={<Receipt className="size-8" />}
            title={orders.data?.orders.length ? 'No matching orders' : 'No orders yet'}
            action={
              orders.data?.orders.length ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setFilter('all');
                    setQuery('');
                  }}
                >
                  Clear filters
                </Button>
              ) : (
                <Link to="/genie">
                  <Button size="sm">Order with Genie</Button>
                </Link>
              )
            }
          >
            {orders.data?.orders.length
              ? 'Try clearing your search or choosing a different status filter.'
              : 'Your past and active orders will appear here.'}
          </EmptyState>
        </div>
      )}

      {filtered.length > 0 && (
        <div className="card overflow-hidden">
          {/* Mobile card list */}
          <div className="divide-y divide-line sm:hidden">
            {filtered.map((o) => (
              <Link
                key={o.order_id}
                to={`/orders/${o.order_id}`}
                className="block px-4 py-4 transition-colors hover:bg-bg/70"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-medium text-ink">{o.restaurant.name}</div>
                    <div className="mt-0.5 text-xs text-muted">{dateTime(o.placed_at)}</div>
                  </div>
                  <Badge tone={tone(o.status)}>{STATUS_LABEL[o.status]}</Badge>
                </div>
                <div className="mt-2 flex items-center justify-between">
                  <span className="font-mono text-xs text-muted">{o.order_id.slice(-10)}</span>
                  <span className="text-sm font-medium tabular-nums text-ink">{inr(o.total)}</span>
                </div>
              </Link>
            ))}
          </div>
          {/* Desktop table */}
          <div className="hidden overflow-x-auto sm:block">
            <table className="w-full min-w-[680px] text-left text-sm">
              <thead className="border-b border-line bg-bg text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">
                <tr>
                  <th className="px-5 py-3">Order ID</th>
                  <th className="px-4 py-3">Restaurant</th>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3 text-right">Total</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-5 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filtered.map((o) => (
                  <tr key={o.order_id} className="transition-colors hover:bg-bg/70">
                    <td className="px-5 py-3.5 font-mono text-xs text-muted">
                      {o.order_id.slice(-10)}
                    </td>
                    <td className="px-4 py-3.5 font-medium text-ink">{o.restaurant.name}</td>
                    <td className="px-4 py-3.5 text-xs text-muted">{dateTime(o.placed_at)}</td>
                    <td className="px-4 py-3.5 text-right font-medium tabular-nums text-ink">
                      {inr(o.total)}
                    </td>
                    <td className="px-4 py-3.5">
                      <Badge tone={tone(o.status)}>{STATUS_LABEL[o.status]}</Badge>
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      {o.status === 'OUT_FOR_DELIVERY' && (
                        <Link
                          to={`/orders/${o.order_id}/track`}
                          className="mr-3 text-xs font-medium text-brand hover:text-brand-deep hover:underline"
                        >
                          Track on map
                        </Link>
                      )}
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
        </div>
      )}
    </div>
  );
}
