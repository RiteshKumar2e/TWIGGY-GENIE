import { useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Clock, Search, ShieldCheck, SlidersHorizontal, Star } from 'lucide-react';
import { MOBILE_QUERY, useMediaQuery } from '../lib/useMediaQuery';
import { BottomSheet } from '../components/BottomSheet';
import { api } from '../lib/api';
import type { SearchResponse } from '../lib/types';
import { allergenLabel, CUISINES, DIET_LABEL, inr } from '../lib/format';
import { RestaurantCover } from '../components/RestaurantCover';
import { Badge, EmptyState, ErrorNote, Field, Spinner, VegMark } from '../components/ui';
import { Carousel } from '../components/Carousel';
import { CUISINE_SLIDER, RESTAURANT_SLIDER } from '../animations/glide/sliderConfig';
import { useReveal } from '../animations/hooks/useReveal';

const SORTS = [
  { v: 'relevance', l: 'Best match' },
  { v: 'rating', l: 'Top rated' },
  { v: 'eta', l: 'Fastest' },
  { v: 'price', l: 'Cheapest' },
];
/** Preset options plus the value from the URL, so a link like ?max_price=200 shows "under ₹200", not "Any price". */
const withCurrent = (presets: number[], current: string | null) => {
  const n = Number(current);
  return current && Number.isFinite(n) && n > 0 && !presets.includes(n) ? [...presets, n].sort((a, b) => a - b) : presets;
};
const FILTER_KEYS = ['cuisine', 'max_price', 'max_eta_minutes', 'min_spice', 'min_rating'];

export function Discover() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('query') ?? '');
  const set = (k: string, v: string | null) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    next.delete('page');
    setParams(next, { replace: true });
  };
  const qs = useMemo(() => {
    const p = new URLSearchParams(params);
    if (!p.get('page_size')) p.set('page_size', '12');
    return p.toString();
  }, [params]);
  const search = useQuery({ queryKey: ['search', qs], queryFn: () => api<SearchResponse>(`/api/restaurants?${qs}`) });
  const page = Number(params.get('page') ?? 1);
  // Featured: the city's top-rated restaurants (real search, sorted by rating), shown when no filter is active.
  const featured = useQuery({ queryKey: ['featured'], queryFn: () => api<SearchResponse>('/api/restaurants?sort_by=rating&page_size=12') });
  const filtered = [...params.keys()].some((k) => k !== 'page');
  const gridRef = useReveal([qs, search.data?.results.length]);
  const isMobile = useMediaQuery(MOBILE_QUERY);
  const [sheetOpen, setSheetOpen] = useState(false);
  const activeFilters = FILTER_KEYS.filter((k) => params.get(k)).length;
  const clearFilters = () => {
    const next = new URLSearchParams(params);
    FILTER_KEYS.forEach((k) => next.delete(k));
    next.delete('page');
    setParams(next, { replace: true });
  };

  /** The filter controls; inline on larger screens, stacked and labelled in the phone bottom sheet. */
  const filterSelects = (cls: string, labelled = false) => {
    const wrap = (label: string, el: ReactNode) => (labelled ? <Field key={label} label={label}>{el}</Field> : el);
    return (
      <>
        {wrap('Cuisine', <select key="cuisine" className={cls} value={params.get('cuisine') ?? ''} onChange={(e) => set('cuisine', e.target.value || null)} aria-label="Cuisine">
          <option value="">All cuisines</option>
          {CUISINES.map((c) => <option key={c}>{c}</option>)}
        </select>)}
        {wrap('Dish price', <select key="price" className={cls} value={params.get('max_price') ?? ''} onChange={(e) => set('max_price', e.target.value || null)} aria-label="Max dish price">
          <option value="">Any price</option>
          {withCurrent([150, 250, 350, 500], params.get('max_price')).map((p) => <option key={p} value={p}>Dishes under ₹{p}</option>)}
        </select>)}
        {wrap('Delivery time', <select key="eta" className={cls} value={params.get('max_eta_minutes') ?? ''} onChange={(e) => set('max_eta_minutes', e.target.value || null)} aria-label="Delivery time">
          <option value="">Any delivery time</option>
          {withCurrent([30, 40, 50], params.get('max_eta_minutes')).map((m) => <option key={m} value={m}>Within {m} min</option>)}
        </select>)}
        {wrap('Spice', <select key="spice" className={cls} value={params.get('min_spice') ?? ''} onChange={(e) => set('min_spice', e.target.value || null)} aria-label="Spice">
          <option value="">Any spice</option>
          <option value="3">Spicy (3+)</option>
          <option value="4">Very spicy (4+)</option>
        </select>)}
        {wrap('Rating', <select key="rating" className={cls} value={params.get('min_rating') ?? ''} onChange={(e) => set('min_rating', e.target.value || null)} aria-label="Rating">
          <option value="">Any rating</option>
          <option value="4">4.0+</option>
          <option value="4.5">4.5+</option>
        </select>)}
      </>
    );
  };

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 md:px-6 md:py-8">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="eyebrow">Discover</p>
          <h1 className="text-2xl text-ink">{search.data?.city ?? params.get('city') ? `Restaurants in ${search.data?.city ?? params.get('city')}` : 'Restaurants in every city'}</h1>
        </div>
        <form onSubmit={(e) => { e.preventDefault(); set('query', q.trim() || null); }} className="relative w-full md:w-96">
          <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
          <input className="input pl-9" placeholder="Search dishes, e.g. paneer biryani" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search dishes" />
        </form>
      </div>

      <div className="flex flex-col gap-2">
        {isMobile ? (
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setSheetOpen(true)} className="inline-flex h-11 items-center gap-2 rounded-lg border border-line bg-surface px-4 text-sm font-medium text-ink" aria-haspopup="dialog">
              <SlidersHorizontal className="size-4" aria-hidden /> Filters
              {activeFilters > 0 && <span className="grid min-w-5 place-items-center rounded-full bg-brand px-1.5 text-[11px] font-semibold leading-5 text-surface">{activeFilters}</span>}
            </button>
            {activeFilters > 0 && <button type="button" onClick={clearFilters} className="h-11 px-2 text-sm text-muted underline underline-offset-2">Clear all</button>}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">{filterSelects('input w-auto py-1.5 text-sm')}</div>
        )}
        <div className="flex sm:justify-end">
          <div className="flex rounded-lg border border-line bg-surface p-0.5 max-sm:w-full">
            {SORTS.map((s) => (
              <button key={s.v} onClick={() => set('sort_by', s.v === 'relevance' ? null : s.v)} aria-pressed={(params.get('sort_by') ?? 'relevance') === s.v} className={`rounded-md px-3 py-1 text-xs max-sm:min-h-9 max-sm:flex-1 max-sm:px-1 ${(params.get('sort_by') ?? 'relevance') === s.v ? 'bg-brand text-surface' : 'text-ink-soft hover:bg-subtle'}`}>{s.l}</button>
            ))}
          </div>
        </div>
      </div>

      {sheetOpen && (
        <BottomSheet
          title="Filter restaurants"
          onClose={() => setSheetOpen(false)}
          footer={
            <div className="flex gap-2">
              <button type="button" onClick={clearFilters} disabled={activeFilters === 0} className="h-12 flex-1 rounded-lg border border-line text-sm font-medium text-ink disabled:opacity-40">Clear all</button>
              <button type="button" onClick={() => setSheetOpen(false)} className="h-12 flex-[2] rounded-lg bg-brand text-sm font-medium text-surface">
                {search.isFetching ? 'Updating…' : `Show ${search.data?.total_results ?? ''} results`}
              </button>
            </div>
          }
        >
          <div className="grid gap-4">{filterSelects('input h-12', true)}</div>
        </BottomSheet>
      )}

      {isMobile ? (
        <section aria-label="Browse by cuisine" className="space-y-3">
          <h2 className="text-lg text-ink">Browse by cuisine</h2>
          <div className="grid grid-cols-2 gap-2">
            {CUISINES.map((c) => (
              <button key={c} onClick={() => set('cuisine', params.get('cuisine') === c ? null : c)} aria-pressed={params.get('cuisine') === c}
                className={`min-h-12 rounded-lg border px-3 py-2.5 text-left text-sm transition-colors ${params.get('cuisine') === c ? 'border-brand bg-brand-soft font-medium text-brand-deep' : 'border-line bg-surface text-ink-soft'}`}>
                {c}
              </button>
            ))}
          </div>
        </section>
      ) : (
      <Carousel
        title="Browse by cuisine"
        items={CUISINES}
        options={CUISINE_SLIDER}
        getKey={(c) => c}
        render={(c) => (
          <button onClick={() => set('cuisine', params.get('cuisine') === c ? null : c)} aria-pressed={params.get('cuisine') === c}
            className={`w-full rounded-lg border px-3 py-3 text-left text-sm transition-colors ${params.get('cuisine') === c ? 'border-brand bg-brand-soft font-medium text-brand-deep' : 'border-line bg-surface text-ink-soft hover:border-sage'}`}>
            {c}
          </button>
        )}
      />
      )}

      {!filtered && featured.data && isMobile && featured.data.results.length > 0 && (
        <section aria-label="Top rated near you" className="space-y-3">
          <div>
            <h2 className="text-lg text-ink">Top rated near you</h2>
            <p className="text-sm text-muted">Highest-rated restaurants {featured.data.city ? `delivering in ${featured.data.city}` : 'across all six cities'}</p>
          </div>
          <ul className="card divide-y divide-line overflow-hidden">
            {featured.data.results.map((r) => (
              <li key={r.restaurant_id}>
                <Link to={`/restaurants/${r.restaurant_id}`} className="flex items-center gap-3 px-3 py-2.5 active:bg-subtle">
                  <RestaurantCover cuisine={r.cuisine} name={r.name} size="sm" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-ink">{r.name}</div>
                    <div className="text-xs text-muted">{r.cuisine}{r.fastest_eta_minutes != null ? ` · from ${r.fastest_eta_minutes} min` : ''}</div>
                  </div>
                  {r.rating != null && <span className="shrink-0 text-xs font-medium text-success">★ {r.rating.toFixed(1)}</span>}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!filtered && featured.data && !isMobile && (
        <Carousel
          title="Top rated near you"
          subtitle={`Highest-rated restaurants ${featured.data.city ? `delivering in ${featured.data.city}` : 'across all six cities'}`}
          items={featured.data.results}
          options={RESTAURANT_SLIDER}
          getKey={(r) => r.restaurant_id}
          render={(r) => (
            <Link to={`/restaurants/${r.restaurant_id}`} className="card block overflow-hidden transition-shadow hover:shadow-[var(--shadow-lift)]">
              <RestaurantCover cuisine={r.cuisine} name={r.name} />
              <div className="space-y-1 p-3">
                <div className="flex items-center justify-between gap-2"><span className="truncate font-medium text-ink">{r.name}</span>{r.rating != null && <span className="text-xs font-medium text-success">★ {r.rating.toFixed(1)}</span>}</div>
                <div className="text-xs text-muted">{r.cuisine}{r.fastest_eta_minutes != null ? ` · from ${r.fastest_eta_minutes} min` : ''}</div>
              </div>
            </Link>
          )}
        />
      )}

      {search.data && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
          <ShieldCheck className="size-3.5 text-success" /> Showing only dishes safe for you:
          <Badge tone="success">{DIET_LABEL[search.data.applied_restrictions.diet]}</Badge>
          {search.data.applied_restrictions.allergens.map((a) => <Badge key={a} tone="danger">No {allergenLabel(a)}</Badge>)}
          {search.data.hidden_for_safety > 0 && <span>· {search.data.hidden_for_safety} unsafe dishes hidden</span>}
        </div>
      )}

      {search.isLoading && <Spinner label="Finding restaurants…" />}
      {search.error && <ErrorNote>{(search.error as Error).message}</ErrorNote>}
      {search.data && search.data.results.length === 0 && (
        <EmptyState icon={<Search className="size-8" />} title="Nothing matches yet">Try removing a filter, or ask Genie for ideas.</EmptyState>
      )}

      <h2 className="text-lg text-ink">{!filtered ? 'All restaurants' : search.data ? `${search.data.total_results} results` : 'Searching…'}</h2>
      <div ref={gridRef} className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {search.data?.results.map((r) => (
          <Link key={r.restaurant_id} data-reveal to={`/restaurants/${r.restaurant_id}`} className="card group overflow-hidden transition-shadow hover:shadow-[var(--shadow-lift)]">
            <RestaurantCover cuisine={r.cuisine} name={r.name} />
            <div className="space-y-3 p-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-base leading-tight text-ink group-hover:text-brand-deep">{r.name}</h3>
                  <p className="text-xs text-muted">{r.cuisine} · {'₹'.repeat(r.price_band ?? 1)}</p>
                </div>
                {r.rating != null && <span className="inline-flex items-center gap-1 rounded-md bg-success-soft px-1.5 py-0.5 text-xs font-semibold text-success"><Star className="size-3 fill-current" />{r.rating.toFixed(1)}</span>}
              </div>
              <div className="flex items-center gap-3 text-xs text-ink-soft">
                {r.fastest_eta_minutes != null && <span className="inline-flex items-center gap-1"><Clock className="size-3.5" />from {r.fastest_eta_minutes} min</span>}
                {r.distance_km != null && <span>{r.distance_km} km</span>}
                <span>{r.eligible_dish_count} dishes for you</span>
              </div>
              <ul className="space-y-1 border-t border-line pt-2.5">
                {r.top_matches.slice(0, 3).map((d) => (
                  <li key={d.dish_id} className="flex items-center gap-2 text-sm">
                    <VegMark type={d.veg_type} />
                    <span className="flex-1 truncate text-ink-soft">{d.name}</span>
                    <span className="tabular-nums text-ink">{inr(d.price)}</span>
                  </li>
                ))}
              </ul>
            </div>
          </Link>
        ))}
      </div>

      {search.data && search.data.total_results > search.data.page_size && (
        <div className="flex items-center justify-center gap-3 pt-2 text-sm">
          <button disabled={page <= 1} onClick={() => { const n = new URLSearchParams(params); n.set('page', String(page - 1)); setParams(n); }} className="rounded-lg border border-line px-3 py-1.5 disabled:opacity-40">Previous</button>
          <span className="text-muted">Page {page} of {Math.ceil(search.data.total_results / search.data.page_size)}</span>
          <button disabled={page * search.data.page_size >= search.data.total_results} onClick={() => { const n = new URLSearchParams(params); n.set('page', String(page + 1)); setParams(n); }} className="rounded-lg border border-line px-3 py-1.5 disabled:opacity-40">Next</button>
        </div>
      )}
    </div>
  );
}
