import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Copy, Lock, Plus, Search, Share2, Star, Trash2, Unlock, Users } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { qk, useCart, useProfile } from '../lib/queries';
import type { Cart, GroupMenu, GroupOrder } from '../lib/types';
import { inr } from '../lib/format';
import { useAuth } from '../store/auth';
import { usePageTitle } from '../components/RouteMeta';
import { Badge, Button, ErrorNote, Field, SpiceMeter, Spinner, VegMark } from '../components/ui';

/** A guest's identity for one group lives only in this browser. */
interface Me { name: string; key: string | null }
const storeKey = (code: string) => `twiggy-group-${code}`;
const loadMe = (code: string): Me => {
  try {
    const v = JSON.parse(localStorage.getItem(storeKey(code)) ?? 'null') as Me | null;
    return v && typeof v.name === 'string' ? v : { name: '', key: null };
  } catch {
    return { name: '', key: null };
  }
};
const saveMe = (code: string, me: Me) => localStorage.setItem(storeKey(code), JSON.stringify(me));

export function GroupOrderPage() {
  const { code = '' } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const signedIn = Boolean(useAuth((s) => s.token));
  const profile = useProfile();
  const cart = useCart();
  const [me, setMe] = useState<Me>(() => loadMe(code));
  const [nameDraft, setNameDraft] = useState(me.name);
  const [filter, setFilter] = useState('');
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);

  const groupKey = ['group', code, me.key] as const;
  const group = useQuery({
    queryKey: groupKey,
    queryFn: () => api<GroupOrder>(`/api/groups/${code}/view`, { method: 'POST', json: me.key ? { participant_key: me.key } : {} }),
    refetchInterval: (q) => (q.state.data?.status === 'open' ? 4000 : false),
  });
  const menu = useQuery({ queryKey: ['group-menu', code], queryFn: () => api<GroupMenu>(`/api/groups/${code}/menu`), staleTime: 60_000 });
  usePageTitle(group.data ? `Group order · ${group.data.restaurant.name}` : 'Group order');

  const displayName = signedIn ? (nameDraft.trim() || profile.data?.name?.split(' ')[0] || '') : me.name;
  const shareUrl = typeof window !== 'undefined' ? `${window.location.origin}/group/${code}` : '';

  const add = useMutation({
    mutationFn: (dishId: string) =>
      api<{ participant_key: string | null; group: GroupOrder }>(`/api/groups/${code}/items`, {
        method: 'POST',
        json: { dish_id: dishId, quantity: 1, name: displayName || undefined, ...(me.key ? { participant_key: me.key } : {}) },
      }),
    onSuccess: (r, dishId) => {
      if (r.participant_key && r.participant_key !== me.key) {
        const next = { ...me, key: r.participant_key };
        saveMe(code, next);
        setMe(next);
      }
      qc.setQueryData(['group', code, r.participant_key ?? me.key], r.group);
      const dish = menu.data?.dishes.find((d) => d.dish_id === dishId);
      setNotice({ tone: 'ok', text: `Added ${dish?.name ?? 'dish'} for ${displayName}.` });
    },
    onError: (e) => setNotice({ tone: 'err', text: errorMessage(e) }),
  });

  const remove = useMutation({
    mutationFn: (itemId: string) => api<GroupOrder>(`/api/groups/${code}/items/${itemId}/remove`, { method: 'POST', json: me.key ? { participant_key: me.key } : {} }),
    onSuccess: (g) => qc.setQueryData(groupKey, g),
    onError: (e) => setNotice({ tone: 'err', text: errorMessage(e) }),
  });

  const checkout = useMutation({
    mutationFn: () => api<{ cart: Cart; group: GroupOrder }>(`/api/groups/${code}/checkout`, { method: 'POST', json: {} }),
    onSuccess: (r) => {
      qc.setQueryData(qk.cart, r.cart);
      qc.setQueryData(groupKey, r.group);
      nav('/checkout');
    },
    onError: (e) => { setConfirmReplace(false); setNotice({ tone: 'err', text: errorMessage(e) }); },
  });

  const reopen = useMutation({
    mutationFn: () => api<GroupOrder>(`/api/groups/${code}/reopen`, { method: 'POST', json: {} }),
    onSuccess: (g) => qc.setQueryData(groupKey, g),
    onError: (e) => setNotice({ tone: 'err', text: errorMessage(e) }),
  });

  const dishes = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return (menu.data?.dishes ?? []).filter((d) => !f || d.name.toLowerCase().includes(f));
  }, [menu.data, filter]);

  if (group.isLoading) return <Spinner label="Opening group order…" />;
  if (group.error || !group.data) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 p-6">
        <ErrorNote>{errorMessage(group.error)}</ErrorNote>
        <Link to="/restaurants" className="text-sm font-medium text-brand hover:underline">Browse restaurants</Link>
      </div>
    );
  }
  const g = group.data;
  const open = g.status === 'open';
  const needsName = !signedIn && !me.name;
  const hostCartHasOther = Boolean(cart.data && cart.data.items.length > 0);

  const share = async () => {
    const text = `Join my Twiggy group order from ${g.restaurant.name}: add what you want before I check out.`;
    if (typeof navigator.share === 'function') {
      try { await navigator.share({ title: 'Twiggy group order', text, url: shareUrl }); return; } catch { /* fall back to copy */ }
    }
    await navigator.clipboard?.writeText(shareUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const startCheckout = () => {
    if (hostCartHasOther && !confirmReplace) { setConfirmReplace(true); return; }
    checkout.mutate();
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 md:px-6">
      <Link to={`/restaurants/${g.restaurant.restaurant_id}`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-ink"><ArrowLeft className="size-4" />{g.restaurant.name}</Link>

      <div className="card space-y-4 p-5 md:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="eyebrow flex items-center gap-1.5"><Users className="size-3.5" />Group order</p>
            <h1 className="mt-1 text-2xl text-ink">{g.restaurant.name}</h1>
            <p className="mt-1 text-sm text-muted">{g.is_host ? 'You are hosting' : `Hosted by ${g.host_name}`} · {g.restaurant.cuisine} · {g.restaurant.city}</p>
          </div>
          <div className="flex items-center gap-2">
            {g.restaurant.rating != null && <span className="inline-flex items-center gap-1 rounded-md bg-success-soft px-2 py-1 text-sm font-semibold text-success"><Star className="size-3.5 fill-current" />{g.restaurant.rating.toFixed(1)}</span>}
            {g.status === 'open' && <Badge tone="success">Open for picks</Badge>}
            {g.status === 'locked' && <Badge tone="warning"><Lock className="size-3" />Host is checking out</Badge>}
            {g.status === 'expired' && <Badge tone="danger">Expired</Badge>}
          </div>
        </div>
        {g.is_host && open && (
          <div className="flex flex-col gap-2 rounded-lg border border-line bg-subtle/50 p-3 sm:flex-row sm:items-center">
            <input readOnly value={shareUrl} onFocus={(e) => e.currentTarget.select()} className="input min-w-0 flex-1 text-sm" aria-label="Share link" />
            <Button variant="secondary" onClick={() => void share()} className="max-sm:w-full">
              {copied ? <><Check className="size-4" />Copied</> : typeof navigator.share === 'function' ? <><Share2 className="size-4" />Share link</> : <><Copy className="size-4" />Copy link</>}
            </Button>
          </div>
        )}
        <p className="text-xs leading-relaxed text-muted">{g.rules} Nothing is ordered until {g.is_host ? 'you review and confirm' : `${g.host_name} reviews and confirms`} the final preview.</p>
        {!g.accepting_orders && <ErrorNote>{g.not_accepting_reason}</ErrorNote>}
      </div>

      {notice && (
        <div className={`mt-4 rounded-lg border px-3 py-2 text-sm ${notice.tone === 'ok' ? 'border-success/25 bg-success-soft text-success' : 'border-danger/25 bg-danger-soft text-danger'}`} role="status">{notice.text}</div>
      )}

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
        {/* Basket: first on phones so everyone sees what is already in. */}
        <aside className="card order-first p-4 lg:sticky lg:top-20 lg:order-last">
          <div className="flex items-center justify-between">
            <h2 className="text-lg text-ink">Basket</h2>
            <span className="text-sm text-muted">{g.items.reduce((s, i) => s + i.quantity, 0)} items</span>
          </div>
          {g.people.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted">Nobody has added anything yet.</p>
          ) : (
            <div className="mt-3 space-y-4">
              {g.people.map((p) => (
                <div key={p.name}>
                  <div className="mb-1.5 flex items-center justify-between text-sm">
                    <span className="font-medium text-ink">{p.name}</span>
                    <span className="tabular-nums text-muted">{inr(p.subtotal)}</span>
                  </div>
                  <ul className="space-y-1">
                    {g.items.filter((i) => i.participant_name === p.name).map((i) => (
                      <li key={i.item_id} className="flex items-center gap-2 text-sm">
                        <VegMark type={i.veg_type} />
                        <span className="min-w-0 flex-1 truncate text-ink-soft">{i.dish_name} × {i.quantity}</span>
                        <span className="tabular-nums text-ink-soft">{inr(i.line_total)}</span>
                        {open && i.removable && (
                          <button onClick={() => remove.mutate(i.item_id)} aria-label={`Remove ${i.dish_name}`} className="grid size-8 place-items-center rounded text-muted hover:bg-subtle hover:text-danger"><Trash2 className="size-3.5" /></button>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
          <div className="mt-4 space-y-1 border-t border-line pt-3 text-sm">
            <div className="flex justify-between"><span className="text-muted">Food subtotal</span><span className="tabular-nums">{inr(g.subtotal)}</span></div>
            {g.estimated_total > 0 && <div className="flex justify-between"><span className="text-muted">Estimated total with fees</span><span className="font-medium tabular-nums text-ink">{inr(g.estimated_total)}</span></div>}
          </div>

          {g.is_host && g.status !== 'expired' && (
            <div className="mt-4 space-y-2">
              {confirmReplace && <p className="rounded-lg border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-ink-soft">Your cart already has items. Checking out the group replaces them.</p>}
              {open ? (
                <Button className="w-full" onClick={startCheckout} loading={checkout.isPending} disabled={g.items.length === 0 || !g.accepting_orders}>
                  <Lock className="size-4" />{confirmReplace ? 'Replace my cart and check out' : 'Lock and check out'}
                </Button>
              ) : (
                <>
                  <Button className="w-full" onClick={startCheckout} loading={checkout.isPending}>Continue to checkout</Button>
                  <Button variant="ghost" className="w-full" onClick={() => reopen.mutate()} loading={reopen.isPending}><Unlock className="size-4" />Reopen for changes</Button>
                </>
              )}
              <p className="text-center text-[11px] text-muted">Your budget, diet and allergy rules are checked again at checkout.</p>
            </div>
          )}
          {!g.is_host && !signedIn && (
            <p className="mt-4 text-center text-xs text-muted">Want to order for yourself too? <Link to="/signup" className="font-medium text-brand hover:underline">Create a Twiggy account</Link></p>
          )}
        </aside>

        <section>
          {open && needsName && (
            <form
              className="card mb-4 flex flex-col gap-3 p-4 sm:flex-row sm:items-end"
              onSubmit={(e) => { e.preventDefault(); const n = nameDraft.trim().slice(0, 40); if (!n) return; const next = { ...me, name: n }; saveMe(code, next); setMe(next); }}
            >
              <div className="flex-1"><Field label="Your name" hint={`So ${g.host_name} knows what is yours.`}><input className="input w-full" value={nameDraft} maxLength={40} onChange={(e) => setNameDraft(e.target.value)} placeholder="e.g. Asha" autoComplete="given-name" /></Field></div>
              <Button type="submit" disabled={!nameDraft.trim()} className="max-sm:w-full">Join</Button>
            </form>
          )}
          {open && !needsName && !signedIn && (
            <p className="mb-3 text-sm text-ink-soft">Adding as <strong>{me.name}</strong>. <button className="text-brand underline underline-offset-2" onClick={() => { const next = { ...me, name: '' }; saveMe(code, next); setMe(next); }}>Change</button></p>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-lg text-ink">Menu</h2>
            <span className="text-sm text-muted">{menu.data ? `${menu.data.dishes.length} dishes fit the group's rules` : ''}</span>
            <div className="relative w-full sm:ml-auto sm:w-56">
              <Search className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted" />
              <input className="input w-full py-1.5 pl-8 text-sm" placeholder="Filter menu" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter menu" />
            </div>
          </div>
          {menu.isLoading && <Spinner label="Loading menu…" />}
          {menu.error && <ErrorNote>{errorMessage(menu.error)}</ErrorNote>}
          <ul className="mt-4 divide-y divide-line rounded-lg border border-line bg-surface">
            {dishes.map((d) => (
              <li key={d.dish_id} className="flex items-center gap-3 p-4 max-sm:px-3.5">
                <VegMark type={d.veg_type} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-ink">{d.name}</div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                    <span className="font-medium text-ink-soft">{inr(d.price)}</span>
                    {d.spice_level != null && <SpiceMeter level={d.spice_level} />}
                    {d.eta_minutes != null && <span>~{d.eta_minutes} min</span>}
                  </div>
                </div>
                <Button size="sm" variant="secondary" className="shrink-0 max-lg:h-10" disabled={!open || needsName || !g.accepting_orders || add.isPending} onClick={() => add.mutate(d.dish_id)}>
                  <Plus className="size-4" />Add
                </Button>
              </li>
            ))}
            {menu.data && dishes.length === 0 && <li className="p-6 text-center text-sm text-muted">No dishes match.</li>}
          </ul>
        </section>
      </div>
    </div>
  );
}
