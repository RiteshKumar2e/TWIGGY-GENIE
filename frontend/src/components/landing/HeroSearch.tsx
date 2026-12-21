import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, MapPin, Search, Star } from 'lucide-react';
import { CITIES, inr } from '../../lib/format';
import { usePublicSearch, type PublicSearchParams } from '../../lib/publicCatalog';
import { useAuth } from '../../store/auth';
import { Spinner } from '../ui';

/**
 * Location + dish/cuisine/restaurant search wired to the live catalogue. Results show inline, so
 * visitors see real restaurants before being asked to sign in; opening one asks for an account
 * only when needed.
 */
export function HeroSearch() {
  const signedIn = Boolean(useAuth((s) => s.token));
  const [city, setCity] = useState('Bengaluru');
  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState<PublicSearchParams | null>(null);
  const search = usePublicSearch(submitted);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setSubmitted({ city, query: query.trim() || undefined, page_size: 5 });
  };
  const discoverHref = `/restaurants?${new URLSearchParams({ city, ...(query.trim() ? { query: query.trim() } : {}) })}`;
  const open = (path: string) => (signedIn ? { to: path } : { to: '/signup', state: { from: path } });

  return (
    <div className="w-full">
      <form
        onSubmit={submit}
        role="search"
        aria-label="Find restaurants"
        className="hero-search grid gap-2 rounded-xl border border-line bg-surface p-2 shadow-[0_18px_40px_-24px_rgba(38,52,43,0.45)] sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)_auto]"
      >
        <label className="flex h-12 items-center gap-2 rounded-lg px-3 transition-colors focus-within:bg-subtle">
          <MapPin className="size-4 shrink-0 text-brand" aria-hidden />
          <span className="sr-only">City</span>
          <select value={city} onChange={(e) => setCity(e.target.value)} className="w-full min-w-0 bg-transparent text-sm font-medium text-ink outline-none">
            {CITIES.map((c) => <option key={c}>{c}</option>)}
          </select>
        </label>
        <label className="flex h-12 items-center gap-2 rounded-lg px-3 transition-colors focus-within:bg-subtle sm:border-l sm:border-line sm:rounded-l-none">
          <Search className="size-4 shrink-0 text-muted" aria-hidden />
          <span className="sr-only">Dish, cuisine or restaurant</span>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            maxLength={120}
            placeholder="Biryani, dosa, Hakka noodles…"
            className="w-full min-w-0 bg-transparent text-sm text-ink outline-none placeholder:text-muted"
          />
        </label>
        <button type="submit" className="inline-flex h-12 items-center justify-center gap-2 rounded-lg bg-brand px-6 text-sm font-medium text-surface transition-colors hover:bg-brand-deep active:scale-[0.98]">
          Search
        </button>
      </form>

      {submitted && (
        <div className="mt-2 overflow-hidden rounded-xl border border-line bg-surface text-left shadow-[0_18px_40px_-24px_rgba(38,52,43,0.45)]" aria-live="polite">
          {search.isLoading && <div className="p-4"><Spinner label="Searching restaurants…" /></div>}
          {search.isError && <p className="p-4 text-sm text-danger">We couldn't reach the restaurant list just now. Please try again in a moment.</p>}
          {search.data && search.data.results.length === 0 && (
            <p className="p-4 text-sm text-ink-soft">No open restaurants in {submitted.city} match "{submitted.query}". Try a cuisine such as South Indian or Biryani.</p>
          )}
          {search.data && search.data.results.length > 0 && (
            <>
              <ul className="max-h-[42vh] divide-y divide-line overflow-y-auto">
                {search.data.results.map((r) => (
                  <li key={r.restaurant_id}>
                    <Link {...open(`/restaurants/${r.restaurant_id}`)} className="flex items-start justify-between gap-4 px-4 py-3 transition-colors hover:bg-subtle">
                      <div className="min-w-0">
                        <div className="truncate font-medium text-ink">{r.name}</div>
                        <div className="truncate text-xs text-muted">
                          {r.cuisine} · {r.top_matches.map((d) => d.name).join(', ')}
                        </div>
                      </div>
                      <div className="shrink-0 text-right text-xs text-ink-soft">
                        {r.rating != null && <div className="inline-flex items-center gap-0.5 font-medium text-ink"><Star className="size-3 fill-current text-warning" aria-hidden />{r.rating.toFixed(1)}</div>}
                        <div>{r.fastest_eta_minutes != null ? `~${r.fastest_eta_minutes} min · ` : ''}from {inr(r.cheapest_eligible_price)}</div>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-bg px-4 py-2.5 text-xs text-muted">
                <span>{search.data.total_results} restaurants · delivery times estimated from the {search.data.city ?? 'city'} centre</span>
                <Link {...open(discoverHref)} className="inline-flex items-center gap-1 font-medium text-brand-deep hover:underline">
                  {signedIn ? 'See all results' : 'Sign up to order'} <ArrowRight className="size-3.5" />
                </Link>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
