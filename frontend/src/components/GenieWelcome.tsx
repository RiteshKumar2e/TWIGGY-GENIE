import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { MapPin, RefreshCw, Sparkles } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { qk } from '../lib/queries';
import type { Insights, Profile, SearchResponse } from '../lib/types';
import { inr } from '../lib/format';
import { cuisinePhoto, fitsDiet, localHour, MEAL_COPY, mealPeriodAt, rankRecommendations, resolveTimeZone, suggestionChips, type MealPeriod, type Recommendation } from '../lib/mealTime';
import { Button, VegMark } from './ui';

/**
 * The meal period on the delivery location's clock. Re-checked every 30 seconds, so the screen moves
 * from lunch to evening snacks on its own, and at once when the delivery location (time zone) changes.
 */
export function useMealPeriod(timeZone: string | null): { period: MealPeriod; hour: number } {
  const read = () => {
    const now = new Date();
    return { period: mealPeriodAt(now, timeZone), hour: localHour(now, timeZone) };
  };
  const [state, setState] = useState(read);
  useEffect(() => {
    const tick = () => setState((prev) => {
      const next = read();
      return next.period === prev.period && next.hour === prev.hour ? prev : next;
    });
    tick();
    const id = window.setInterval(tick, 30_000);
    return () => window.clearInterval(id);
  }, [timeZone]);
  return state;
}

interface Props {
  profile: Profile | undefined;
  /** Sends a prompt through the normal Genie conversation flow. */
  onAsk: (text: string) => void;
  weatherKind?: string | null;
}

/** Welcome area for a new Genie conversation: meal-aware greeting, real dishes nearby and prompts. */
export function GenieWelcome({ profile: p, onAsk, weatherKind }: Props) {
  const timeZone = resolveTimeZone(p?.delivery_lat, p?.delivery_lng);
  const { period, hour } = useMealPeriod(timeZone);
  const copy = MEAL_COPY[period];
  const hasLocation = Boolean(p?.city);

  // One search per delivery location + restrictions. The key changes when any of them does, so a
  // quick switch of address shows the new results, never a late answer for the old one (React Query
  // aborts the superseded request through `signal`). The meal period only re-ranks: no new request.
  const recs = useQuery({
    queryKey: ['genie-recs', p?.city ?? null, p?.delivery_lat ?? null, p?.delivery_lng ?? null, p?.diet ?? null, (p?.allergens ?? []).join(','), p?.budget ?? null],
    queryFn: async ({ signal }) => {
      // The search API pages at 20 restaurants; a city has a few dozen at most, so read up to three pages.
      const url = (page: number) => `/api/restaurants?page_size=20&page=${page}${p?.budget != null ? `&max_price=${p.budget}` : ''}`;
      const first = await api<SearchResponse>(url(1), { signal });
      const pages = Math.min(3, Math.ceil(first.total_results / 20));
      const rest = await Promise.all(Array.from({ length: pages - 1 }, (_, i) => api<SearchResponse>(url(i + 2), { signal })));
      return { ...first, results: [...first.results, ...rest.flatMap((r) => r.results)] };
    },
    enabled: Boolean(p) && hasLocation,
    staleTime: 2 * 60_000,
    retry: 1,
  });
  const insights = useQuery({ queryKey: qk.insights, queryFn: () => api<Insights>('/api/preferences/insights'), enabled: Boolean(p), staleTime: 5 * 60_000, retry: false });

  const diet = p?.diet ?? 'veg';
  const dishes = useMemo(
    () => (recs.data ? rankRecommendations(recs.data.results, { period, diet, budget: p?.budget ?? null, favouriteCuisines: insights.data?.favourite_cuisines.map((c) => c.cuisine) }) : []),
    [recs.data, period, diet, p?.budget, insights.data],
  );
  const inventory = useMemo(
    () => (recs.data ? recs.data.results.flatMap((r) => r.top_matches.filter((d) => fitsDiet(d, diet)).map((d) => d.name.toLowerCase())) : null),
    [recs.data, diet],
  );
  const chips = useMemo(
    () => suggestionChips({ period, diet, budget: p?.budget ?? null, inventory, weatherKind, seed: hour }, 3),
    [period, diet, p?.budget, inventory, weatherKind, hour],
  );

  return (
    <div className="space-y-6 pt-2 md:pt-6">
      <header>
        <p className="flex flex-wrap items-center gap-x-2 text-xs font-medium uppercase tracking-wider text-brand-deep">
          {copy.label}
          {p?.city && <span className="inline-flex items-center gap-1 font-normal normal-case tracking-normal text-muted"><MapPin className="size-3" aria-hidden />{p.city}</span>}
        </p>
        <h2 className="mt-1.5 text-2xl text-ink md:text-[1.75rem]">{copy.greeting}</h2>
        <p className="mt-1 text-sm text-muted">Explore dishes available near your delivery location.</p>
      </header>

      <DishRow
        title={copy.section}
        hasLocation={hasLocation}
        profileLoading={!p}
        loading={recs.isLoading}
        error={recs.error}
        retry={() => void recs.refetch()}
        retrying={recs.isFetching}
        dishes={dishes}
        budget={p?.budget ?? null}
        onPick={(d) => onAsk(`I would like ${d.name} from ${d.restaurant_name}`)}
      />

      <section aria-labelledby="ask-genie-heading">
        <h3 id="ask-genie-heading" className="flex items-center gap-1.5 text-sm font-medium text-ink"><Sparkles className="size-3.5 text-brand" aria-hidden />Ask Genie</h3>
        <ul className="mt-2.5 flex flex-wrap gap-2">
          {chips.map((c) => (
            <li key={c}>
              <button
                type="button"
                onClick={() => onAsk(c)}
                className="rounded-full border border-line bg-surface px-3.5 py-1.5 text-left text-sm text-ink-soft transition-colors hover:border-brand/50 hover:bg-brand-soft hover:text-ink max-sm:px-3 max-sm:text-[13px]"
              >
                {c}
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/**
 * Three quick picks, not a catalogue: Genie is the way to order. Tapping a pick hands it to Genie,
 * which adds it to the cart and shows the usual preview; nothing is ordered until the user says yes.
 */
function DishRow(props: {
  title: string;
  hasLocation: boolean;
  profileLoading: boolean;
  loading: boolean;
  error: unknown;
  retry: () => void;
  retrying: boolean;
  dishes: Recommendation[];
  budget: number | null;
  onPick: (d: Recommendation) => void;
}) {
  const { title, hasLocation, profileLoading, loading, error, retry, retrying, dishes, budget, onPick } = props;
  const picks = dishes.filter((d) => d.accepting_orders).slice(0, 3);

  let body: React.ReactNode;
  if (profileLoading || (hasLocation && loading)) {
    body = (
      <ul className="grid gap-2" aria-hidden>
        {[0, 1, 2].map((i) => (
          <li key={i} className="flex items-center gap-3 rounded-lg border border-line bg-surface p-2">
            <div className="size-12 shrink-0 animate-pulse rounded-md bg-subtle motion-reduce:animate-none" />
            <div className="flex-1 space-y-1.5"><div className="h-3 w-3/4 rounded bg-subtle" /><div className="h-2.5 w-1/2 rounded bg-subtle" /></div>
          </li>
        ))}
      </ul>
    );
  } else if (!hasLocation) {
    body = (
      <RowNote>
        Add a delivery address to see dishes from restaurants that deliver to you. <Link to="/profile" className="font-medium text-brand-deep underline underline-offset-2">Set delivery address</Link>
      </RowNote>
    );
  } else if (error) {
    body = (
      <RowNote tone="err">
        <span>Could not load dishes near you: {errorMessage(error)}</span>
        <Button size="sm" variant="secondary" onClick={retry} loading={retrying}><RefreshCw className="size-3.5" aria-hidden />Retry</Button>
      </RowNote>
    );
  } else if (picks.length === 0) {
    body = (
      <RowNote>
        No open restaurant near you has dishes that fit your diet, allergies{budget != null ? ` and ${inr(budget)} budget` : ''} right now. Ask Genie below.
      </RowNote>
    );
  } else {
    body = (
      <ul aria-label={title} className="grid gap-2">
        {picks.map((d) => <DishPick key={d.dish_id} d={d} onPick={() => onPick(d)} />)}
      </ul>
    );
  }

  return (
    <section aria-labelledby="recs-heading">
      <h3 id="recs-heading" className="mb-2 text-sm font-medium text-ink">{title}</h3>
      {body}
    </section>
  );
}

function DishPick({ d, onPick }: { d: Recommendation; onPick: () => void }) {
  const [photoFailed, setPhotoFailed] = useState(false);
  const photo = cuisinePhoto(d.cuisine, Number(d.dish_id.replace(/\D/g, '')) % 2 === 1);
  return (
    <li>
      <button
        type="button"
        onClick={onPick}
        title={`Ask Genie for ${d.name}`}
        aria-label={`Ask Genie for ${d.name} from ${d.restaurant_name}, ${inr(d.price)}`}
        className="flex w-full items-center gap-3 rounded-lg border border-line bg-surface p-2 text-left transition-colors hover:border-brand/50 hover:bg-brand-soft"
      >
        <span className="relative size-12 shrink-0 overflow-hidden rounded-md bg-subtle">
          {photo && !photoFailed && <img src={photo} alt="" loading="lazy" decoding="async" onError={() => setPhotoFailed(true)} className="absolute inset-0 size-full object-cover" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5"><VegMark type={d.veg_type} /><span className="truncate text-sm font-medium text-ink">{d.name}</span></span>
          <span className="mt-0.5 block truncate text-xs text-muted">
            <span className="font-medium tabular-nums text-ink-soft">{inr(d.price)}</span> · {d.restaurant_name}{d.eta_minutes != null ? ` · ${d.eta_minutes} min` : ''}
          </span>
        </span>
      </button>
    </li>
  );
}

function RowNote({ children, tone }: { children: React.ReactNode; tone?: 'err' }) {
  return (
    <div role={tone === 'err' ? 'alert' : undefined} className={`flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3.5 text-sm ${tone === 'err' ? 'border-danger/25 bg-danger-soft text-danger' : 'border-line bg-surface text-ink-soft'}`}>
      {children}
    </div>
  );
}
