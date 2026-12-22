import { Link, Navigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api';
import { qk } from '../lib/queries';
import type { OrderSummary } from '../lib/types';
import { dateTime, STATUS_LABEL } from '../lib/format';
import { IdleMap } from '../components/DashboardSections';
import { Button, ErrorNote, Spinner } from '../components/ui';

/** Sidebar "Track order": opens the map for the active order, or lists them when there are several. */
export function TrackHubPage() {
  const orders = useQuery({ queryKey: qk.orders, queryFn: () => api<{ orders: OrderSummary[] }>('/api/orders?page_size=20') });
  if (orders.isLoading) return <Spinner label="Finding your order…" />;
  if (orders.error) return <div className="mx-auto max-w-3xl p-6"><ErrorNote>{errorMessage(orders.error)}</ErrorNote></div>;
  const active = (orders.data?.orders ?? []).filter((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED');
  if (active.length === 1) return <Navigate to={`/orders/${active[0]!.order_id}/track`} replace />;

  return (
    <div className="mx-auto max-w-4xl space-y-5 px-4 py-8 md:px-6">
      <div>
        <p className="eyebrow">Orders</p>
        <h1 className="text-2xl text-ink">Track order</h1>
        <p className="mt-1 text-sm text-muted">Follow your order on the map. The rider is simulated, not live GPS.</p>
      </div>
      {active.length > 1 ? (
        <ul className="card divide-y divide-line">
          {active.map((o) => (
            <li key={o.order_id}>
              <Link to={`/orders/${o.order_id}/track`} className="flex items-center justify-between gap-3 px-5 py-4 hover:bg-bg/70">
                <span className="min-w-0">
                  <span className="block truncate font-medium text-ink">{o.restaurant.name}</span>
                  <span className="text-xs text-muted">{dateTime(o.placed_at)} · {STATUS_LABEL[o.status]}</span>
                </span>
                <span className="text-sm font-medium text-brand">Track →</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className="card space-y-4 p-5">
          <IdleMap />
          <div className="text-center">
            <p className="text-sm font-medium text-ink">No active order to track</p>
            <p className="mt-1 text-xs text-muted">Place an order and the rider will appear on this map once it is out for delivery.</p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <Link to="/restaurants"><Button size="sm" variant="secondary">Explore restaurants</Button></Link>
              <Link to="/genie"><Button size="sm">Order with Genie</Button></Link>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
