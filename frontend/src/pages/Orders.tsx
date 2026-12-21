import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Receipt } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { qk } from '../lib/queries';
import type { OrderSummary } from '../lib/types';
import { dateTime, inr, STATUS_LABEL } from '../lib/format';
import { Badge, Button, EmptyState, ErrorNote, Spinner } from '../components/ui';

const tone = (s: string) => (s === 'DELIVERED' ? 'success' : s === 'CANCELLED' ? 'danger' : 'warning') as 'success' | 'danger' | 'warning';

export function OrdersPage() {
  const orders = useQuery({ queryKey: qk.orders, queryFn: () => api<{ orders: OrderSummary[] }>('/api/orders?page_size=50') });
  return (
    <div className="mx-auto max-w-3xl px-4 py-8 md:px-6">
      <p className="eyebrow">History</p>
      <h1 className="mb-6 text-2xl text-ink">Your orders</h1>
      {orders.isLoading && <Spinner />}
      {orders.error && <ErrorNote>{errorMessage(orders.error)}</ErrorNote>}
      {orders.data?.orders.length === 0 && (
        <div className="card"><EmptyState icon={<Receipt className="size-8" />} title="No orders yet" action={<Link to="/genie"><Button>Order with Genie</Button></Link>}>Your past and current orders will appear here.</EmptyState></div>
      )}
      <ul className="space-y-3">
        {orders.data?.orders.map((o) => (
          <li key={o.order_id}>
            <Link to={`/orders/${o.order_id}`} className="card flex items-center gap-4 p-4 transition-shadow hover:shadow-[var(--shadow-lift)]">
              <div className="min-w-0 flex-1">
                <div className="font-display text-lg text-ink">{o.restaurant.name}</div>
                <div className="text-xs text-muted">{dateTime(o.placed_at)} · {o.order_id.slice(-8)}</div>
              </div>
              <Badge tone={tone(o.status)}>{STATUS_LABEL[o.status]}</Badge>
              <span className="w-20 text-right tabular-nums text-ink">{inr(o.total)}</span>
              <ChevronRight className="size-4 text-muted" />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
