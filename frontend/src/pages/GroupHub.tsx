import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link2, Search, Star, Users, Utensils } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import type { GroupOrder, SearchResponse } from '../lib/types';
import { PageHeader } from '../components/DashboardShell';
import { Button, ErrorNote, Spinner } from '../components/ui';

const STEPS = [
  { icon: Utensils, title: 'Pick a restaurant', text: 'Everyone orders from the same kitchen, so it arrives together.' },
  { icon: Link2, title: 'Share the link', text: 'Friends open it and add their own dishes. No account needed for guests.' },
  { icon: Users, title: 'Lock and check out', text: 'You lock the order, review everyone’s items, and place one order.' },
];

/** Start a group order: choose a restaurant, then share the group link. Uses the real /api/groups flow. */
export function GroupHubPage() {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const list = useQuery({
    queryKey: ['group-hub', query],
    queryFn: () => api<SearchResponse>(`/api/restaurants?sort_by=rating&page_size=12${query ? `&query=${encodeURIComponent(query)}` : ''}`),
  });
  const start = useMutation({
    mutationFn: (restaurantId: string) => api<GroupOrder>('/api/groups', { method: 'POST', json: { restaurant_id: restaurantId } }),
    onSuccess: (g) => navigate(`/group/${g.code}`),
  });

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Order together" title="Group order" description="Collect everyone’s dishes in one shared cart, then place a single order." />

      <ol className="mb-6 grid gap-3 sm:grid-cols-3">
        {STEPS.map((s, i) => (
          <li key={s.title} className="card flex items-start gap-3 p-4">
            <span className="grid size-9 shrink-0 place-items-center rounded-[8px] bg-brand-soft text-brand"><s.icon className="size-4.5" /></span>
            <span>
              <span className="block text-xs font-semibold text-muted">Step {i + 1}</span>
              <span className="block font-medium text-ink">{s.title}</span>
              <span className="mt-0.5 block text-xs text-muted">{s.text}</span>
            </span>
          </li>
        ))}
      </ol>

      <section className="card p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-ink">Choose a restaurant</h2>
          <form onSubmit={(e) => { e.preventDefault(); setQuery(q.trim()); }} className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
            <input className="input pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search restaurants or dishes" aria-label="Search restaurants" />
          </form>
        </div>
        {start.error && <div className="mb-3"><ErrorNote>{errorMessage(start.error)}</ErrorNote></div>}
        {list.isLoading ? (
          <Spinner label="Loading restaurants…" />
        ) : list.error ? (
          <ErrorNote>{errorMessage(list.error)}</ErrorNote>
        ) : list.data && list.data.results.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted">No restaurants match “{query}”.</p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {list.data?.results.map((r) => (
              <li key={r.restaurant_id} className="flex flex-col rounded-[8px] border border-line p-4 transition-colors hover:border-sage">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-medium text-ink">{r.name}</div>
                    <div className="text-xs text-muted">{r.cuisine} · {r.city}</div>
                  </div>
                  {r.rating != null && <span className="inline-flex items-center gap-0.5 rounded bg-success-soft px-1.5 py-0.5 text-xs font-semibold text-success"><Star className="size-3 fill-current" />{r.rating.toFixed(1)}</span>}
                </div>
                <p className={`mt-1 text-xs ${r.is_open ? 'text-success' : 'text-muted'}`}>{r.is_open ? 'Open now' : 'Closed now'}</p>
                <Button size="sm" className="mt-3" disabled={!r.is_open || start.isPending} loading={start.isPending && start.variables === r.restaurant_id} onClick={() => start.mutate(r.restaurant_id)}>
                  <Users className="size-3.5" />Start group order
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
