import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, Clock, Info, MapPin, Plus, Search, Star, Users } from 'lucide-react';
import { api, ApiError, errorMessage } from '../lib/api';
import { useAddToCart, useCart } from '../lib/queries';
import type { GroupOrder, MenuDish, MenuResponse } from '../lib/types';
import { allergenLabel, inr } from '../lib/format';
import { RestaurantCover } from '../components/RestaurantCover';
import { Badge, Button, ErrorNote, SpiceMeter, Spinner, VegMark } from '../components/ui';
import { useReveal } from '../animations/hooks/useReveal';
import { useAuth } from '../store/auth';
import { usePageTitle } from '../components/RouteMeta';

export function RestaurantPage() {
  const { id = '' } = useParams();
  const menu = useQuery({ queryKey: ['menu', id], queryFn: () => api<MenuResponse>(`/api/restaurants/${id}/menu`) });
  const cart = useCart();
  const add = useAddToCart();
  const [filter, setFilter] = useState('');
  const [onlyEligible, setOnlyEligible] = useState(true);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string; conflict?: string } | null>(null);
  const signedIn = Boolean(useAuth((s) => s.token));
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  // A guest who tapped "Add" comes back here after logging in with ?add=<dish>. We ask before adding:
  // their profile's diet and allergens now apply, so the dish may no longer be right for them.
  const pendingId = signedIn ? params.get('add') : null;
  const clearPending = () => setParams((p) => { p.delete('add'); return p; }, { replace: true });
  // ?dish=<id> (from a Genie recommendation) scrolls to that dish and highlights it.
  const focusDish = params.get('dish');
  usePageTitle(menu.data?.restaurant.name);
  const startGroup = useMutation({
    mutationFn: () => api<GroupOrder>('/api/groups', { method: 'POST', json: { restaurant_id: id } }),
    onSuccess: (g) => navigate(`/group/${g.code}`),
    onError: (e) => setNotice({ tone: 'err', text: errorMessage(e) }),
  });

  const dishes = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return (menu.data?.dishes ?? []).filter((d) => (!onlyEligible || d.eligible) && (!f || d.name.toLowerCase().includes(f)));
  }, [menu.data, filter, onlyEligible]);

  const listRef = useReveal<HTMLUListElement>([id, dishes.length, onlyEligible, filter]);

  useEffect(() => {
    if (!focusDish || !menu.data) return;
    const d = menu.data.dishes.find((x) => x.dish_id === focusDish);
    if (d && !d.eligible) setOnlyEligible(false);
    const t = window.setTimeout(() => document.getElementById(`dish-${focusDish}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 80);
    return () => window.clearTimeout(t);
  }, [focusDish, menu.data]);

  const addDish = async (d: MenuDish, replace = false) => {
    if (!signedIn) {
      navigate('/login', { state: { from: `/restaurants/${id}?add=${encodeURIComponent(d.dish_id)}`, reason: 'cart' } });
      return;
    }
    setNotice(null);
    try {
      await add.mutateAsync({ dish_id: d.dish_id, quantity: 1, replace_cart: replace || undefined });
      setNotice({ tone: 'ok', text: `Added ${d.name} to your cart.` });
    } catch (e) {
      const conflict = e instanceof ApiError && e.code === 'CART_RESTAURANT_CONFLICT' ? d.dish_id : undefined;
      setNotice({ tone: 'err', text: errorMessage(e), conflict });
    }
  };

  if (menu.isLoading) return <Spinner label="Loading menu…" />;
  if (menu.error || !menu.data) return <div className="mx-auto max-w-3xl p-6"><ErrorNote>{errorMessage(menu.error)}</ErrorNote></div>;
  const { restaurant: r } = menu.data;
  const qtyInCart = new Map((cart.data?.items ?? []).map((i) => [i.dish_id, i.quantity]));
  const pending = pendingId ? menu.data.dishes.find((d) => d.dish_id === pendingId) : undefined;

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 md:px-6">
      <Link to="/restaurants" className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-ink"><ArrowLeft className="size-4" />All restaurants</Link>
      {!signedIn && (
        <p className="mb-4 rounded-lg border border-line bg-surface px-4 py-3 text-sm text-ink-soft">
          You're browsing as a guest. <Link to="/login" state={{ from: `/restaurants/${id}` }} className="font-medium text-brand-deep underline underline-offset-2">Log in</Link> or <Link to="/signup" state={{ from: `/restaurants/${id}` }} className="font-medium text-brand-deep underline underline-offset-2">create an account</Link> to order. Your diet and allergy settings filter this menu once you're signed in.
        </p>
      )}
      {pendingId && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-brand/30 bg-brand-soft px-4 py-3 text-sm" role="status">
          {pending?.eligible && menu.data.accepting_orders ? (
            <>
              <span className="text-ink">Add <strong>{pending.name}</strong> ({inr(pending.price)}) to your cart?</span>
              <span className="flex gap-2">
                <Button size="sm" onClick={() => { clearPending(); void addDish(pending); }}>Add to cart</Button>
                <Button size="sm" variant="ghost" onClick={clearPending}>Not now</Button>
              </span>
            </>
          ) : (
            <>
              <span className="text-ink">{pending ? `${pending.name} doesn't fit your diet or allergy settings, or the restaurant isn't taking orders, so it wasn't added.` : "That dish isn't on this menu any more."}</span>
              <Button size="sm" variant="ghost" onClick={clearPending}>Dismiss</Button>
            </>
          )}
        </div>
      )}
      <div className="card overflow-hidden">
        <RestaurantCover cuisine={r.cuisine} name={r.name} size="lg" closed={!r.is_open} />
        <div className="space-y-4 p-5 md:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="text-2xl text-ink">{r.name}</h1>
              <p className="mt-1 text-sm text-muted">{r.cuisine} · {r.city} · {'₹'.repeat(r.price_band ?? 1)}</p>
            </div>
            <div className="flex items-center gap-2">
              {r.rating != null && <span className="inline-flex items-center gap-1 rounded-md bg-success-soft px-2 py-1 text-sm font-semibold text-success"><Star className="size-3.5 fill-current" />{r.rating.toFixed(1)}</span>}
              {r.is_open ? <Badge tone="success">Open · {r.open_hours}</Badge> : <Badge tone="danger">Closed</Badge>}
            </div>
          </div>
          <div className="flex flex-wrap gap-4 text-sm text-ink-soft">
            {r.distance_km != null && <span className="inline-flex items-center gap-1.5"><MapPin className="size-4" />{r.distance_km} km away</span>}
            <span className="inline-flex items-center gap-1.5"><Clock className="size-4" />ETA shown per dish (prep + travel)</span>
            {signedIn && menu.data.accepting_orders && (
              <Button size="sm" variant="secondary" className="max-sm:h-10 max-sm:w-full sm:ml-auto" loading={startGroup.isPending} onClick={() => startGroup.mutate()}>
                <Users className="size-4" />Start a group order
              </Button>
            )}
          </div>
          {r.untrusted_description && (
            <p className="text-sm leading-relaxed text-ink-soft">
              {r.untrusted_description}
              {r.description_flagged && <span className="mt-1 flex items-center gap-1 text-xs text-warning"><Info className="size-3.5" />Part of this restaurant's description looked like instructions to an AI and was removed.</span>}
            </p>
          )}
          {!menu.data.accepting_orders && <ErrorNote>{menu.data.not_accepting_reason}</ErrorNote>}
        </div>
      </div>

      <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-lg text-ink">Menu</h2>
          <span className="text-sm text-muted">{signedIn ? `${menu.data.eligible_count} of ${menu.data.dish_count} dishes fit your diet and allergies` : `${menu.data.dish_count} dishes`}</span>
        </div>
        <div className="flex flex-wrap items-center gap-3 sm:ml-auto">
          {signedIn && <label className="flex items-center gap-2 text-sm text-ink-soft"><input type="checkbox" checked={onlyEligible} onChange={(e) => setOnlyEligible(e.target.checked)} className="accent-brand" />Only dishes for me</label>}
          <div className="relative flex-1 sm:flex-none">
            <Search className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted" />
            <input className="input w-full py-1.5 pl-8 text-sm sm:w-48" placeholder="Filter menu" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter menu" />
          </div>
        </div>
      </div>

      {notice && (
        <div className={`mt-4 flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2 text-sm ${notice.tone === 'ok' ? 'border-success/25 bg-success-soft text-success' : 'border-danger/25 bg-danger-soft text-danger'}`} role="status">
          <span className="flex-1">{notice.text}</span>
          {notice.tone === 'ok' && <Link to="/cart" className="font-medium underline">View cart</Link>}
          {notice.conflict && <Button size="sm" variant="secondary" onClick={() => { const d = menu.data!.dishes.find((x) => x.dish_id === notice.conflict); if (d) void addDish(d, true); }}>Start a new cart</Button>}
        </div>
      )}

      <ul ref={listRef} className="mt-4 divide-y divide-line rounded-lg border border-line bg-surface">
        {dishes.map((d) => (
          <li key={d.dish_id} id={`dish-${d.dish_id}`} data-reveal aria-current={d.dish_id === focusDish ? 'true' : undefined} className={`flex items-start gap-4 p-4 max-sm:gap-3 max-sm:px-3.5 ${d.dish_id === focusDish ? 'bg-brand-soft ring-2 ring-inset ring-brand/40' : d.eligible ? '' : 'bg-subtle/40'}`}>
            <span className="mt-1.5"><VegMark type={d.veg_type} /></span>
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-ink">{d.name}</span>
                {d.jain_friendly && <Badge tone="success">Jain</Badge>}
                <SpiceMeter level={d.spice_level} />
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                <span className="text-sm font-medium tabular-nums text-ink">{inr(d.price)}</span>
                {d.eta_minutes != null && <span className="inline-flex items-center gap-1"><Clock className="size-3" />{d.eta_minutes} min</span>}
                {d.rating != null && <span className="inline-flex items-center gap-0.5"><Star className="size-3" />{d.rating.toFixed(1)}</span>}
                {d.allergen_info === 'missing' ? <Badge tone="warning">Allergen info missing</Badge> : d.allergens?.length ? <span>Contains {d.allergens.map(allergenLabel).join(', ')}</span> : <span>No listed allergens</span>}
              </div>
              {!d.eligible && d.ineligible_reasons.map((m) => <div key={m} className="flex items-center gap-1 text-xs text-danger"><AlertTriangle className="size-3" />{m}</div>)}
            </div>
            {d.eligible && menu.data.accepting_orders ? (
              <Button size="sm" variant="secondary" className="shrink-0 max-lg:h-10" onClick={() => void addDish(d)} loading={add.isPending && add.variables?.dish_id === d.dish_id}>
                <Plus className="size-3.5" />{qtyInCart.get(d.dish_id) ? `Add (${qtyInCart.get(d.dish_id)})` : 'Add'}
              </Button>
            ) : (
              <span className="pt-1 text-xs text-muted">{d.eligible ? 'Unavailable' : 'Not for you'}</span>
            )}
          </li>
        ))}
        {dishes.length === 0 && <li className="p-8 text-center text-sm text-muted">No dishes match.</li>}
      </ul>
    </div>
  );
}
