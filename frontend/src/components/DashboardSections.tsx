import { lazy, Suspense, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  CheckCircle2,
  CircleDashed,
  Clock,
  Hourglass,
  Map as MapIcon,
  MessageSquareText,
  RotateCcw,
  Search,
  ShoppingBag,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { api, ApiError, errorMessage } from '../lib/api';
import { qk, useAddToCart, useCart, useProfile } from '../lib/queries';
import { useLiveOrder } from '../lib/useLiveOrder';
import type { Conversation, GenieMessage, OrderSummary, Profile, ReorderResult, SearchResponse, ToolTrace } from '../lib/types';
import { CUISINES, dateTime, DIET_LABEL, inr, STATUS_LABEL, time, TOOL_LABEL } from '../lib/format';
import { Badge, Button, ErrorNote, Spinner, VegMark } from './ui';
import { CartSummary } from './CartSummary';
import { OrderTimeline } from './OrderTimeline';
import { RideProgress } from './RideProgress';
import { RestaurantCover } from './RestaurantCover';
import { ValidationChecks } from './ValidationChecks';
import { HANDOVER_LABEL } from '../lib/handover';
import { PICKUP_LABEL } from '../lib/pickup';

const SectionHead = ({ title, action }: { title: string; action?: React.ReactNode }) => (
  <div className="mb-4 flex items-center justify-between gap-3">
    <h2 className="text-base font-semibold text-ink">{title}</h2>
    {action}
  </div>
);

const MoreLink = ({ to, children }: { to: string; children: React.ReactNode }) => (
  <Link to={to} className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-brand hover:text-brand-deep">
    {children}
    <ArrowRight className="size-3.5" aria-hidden="true" />
  </Link>
);

/* -------------------------------------------------------------------------------------------- */
/* Genie quick ordering                                                                          */
/* -------------------------------------------------------------------------------------------- */

/** Examples only fill Genie's input box. Nothing is sent, added or ordered until the user sends it. */
function examplesFor(p: Profile): string[] {
  return [
    p.diet === 'nonveg' ? 'Find something spicy under ₹300' : `Find spicy ${DIET_LABEL[p.diet]?.toLowerCase() ?? 'vegetarian'} food under ₹300`,
    p.allergens.includes('peanut') ? 'Order something Jain-friendly without peanuts' : 'Show me Jain-friendly dishes',
    'Show restaurants delivering within 30 minutes',
  ];
}

export function GenieLauncher({ profile, hasOrders }: { profile: Profile; hasOrders: boolean }) {
  const nav = useNavigate();
  const [text, setText] = useState('');
  const conversations = useQuery({ queryKey: qk.conversations, queryFn: () => api<{ conversations: Conversation[] }>('/api/genie/conversations') });
  const examples = [...examplesFor(profile), ...(hasOrders ? ['Reorder my previous meal'] : [])];
  const open = (q: string) => nav(q.trim() ? `/genie?q=${encodeURIComponent(q.trim())}` : '/genie');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    open(text);
  };
  const recent = conversations.data?.conversations.slice(0, 3) ?? [];

  return (
    <section className="card mb-6 overflow-hidden">
      <div className="grid lg:grid-cols-[1.4fr_1fr]">
        <div className="p-5 sm:p-6">
          <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-[0.08em] text-brand">
            <Sparkles className="size-3.5" aria-hidden="true" />
            Order with Genie
          </div>
          <h2 className="mt-2 text-xl font-semibold leading-snug text-ink">Tell Genie what you feel like eating.</h2>
          <p className="mt-1 text-sm text-muted">
            Genie searches Twiggy's live menus through its MCP tools, applies your {DIET_LABEL[profile.diet]?.toLowerCase()} diet
            {profile.allergens.length ? ' and allergies' : ''}, and shows you a preview. Nothing is ordered until you confirm.
          </p>
          <form onSubmit={submit} className="mt-4 flex flex-col gap-2 sm:flex-row">
            <label htmlFor="genie-quick" className="sr-only">What would you like to order?</label>
            <input
              id="genie-quick"
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={500}
              placeholder="e.g. paneer biryani for two under ₹600"
              className="h-11 min-w-0 flex-1 rounded-[6px] border border-line bg-surface px-3 text-sm text-ink outline-none placeholder:text-muted focus:border-brand"
            />
            <Button type="submit" className="h-11 rounded-[6px]">
              Start ordering
              <ArrowRight className="size-4" aria-hidden="true" />
            </Button>
          </form>
          <div className="mt-3 flex flex-wrap gap-2">
            {examples.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => open(q)}
                className="rounded-full border border-line bg-bg px-3 py-1.5 text-left text-xs text-ink-soft transition-colors hover:border-sage hover:text-ink"
              >
                {q}
              </button>
            ))}
          </div>
        </div>
        <div className="border-t border-line bg-bg/60 p-5 sm:p-6 lg:border-l lg:border-t-0">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-ink">Recent conversations</h3>
            <MoreLink to="/genie">All</MoreLink>
          </div>
          {conversations.isLoading ? (
            <p className="text-xs text-muted">Loading…</p>
          ) : recent.length ? (
            <ul className="space-y-1.5">
              {recent.map((c) => (
                <li key={c.id}>
                  <Link to={`/genie/${c.id}`} className="flex items-center gap-2.5 rounded-[6px] px-2 py-2 text-sm transition-colors hover:bg-surface">
                    <MessageSquareText className="size-4 shrink-0 text-brand" strokeWidth={1.75} aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate text-ink">{c.title}</span>
                    <span className="shrink-0 text-[11px] text-muted">{dateTime(c.updated_at)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs leading-relaxed text-muted">No conversations yet. Your chats with Genie will appear here so you can pick up where you left off.</p>
          )}
        </div>
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------------------------- */
/* Live cart preview                                                                             */
/* -------------------------------------------------------------------------------------------- */

/** The real server cart (shared query cache with Genie and the cart page). Totals are the server's. */
export function LiveCartPreview() {
  const cart = useCart();
  const add = useAddToCart();
  const c = cart.data;

  return (
    <section className="card p-5">
      <SectionHead title="My cart" action={c && c.item_count > 0 ? <MoreLink to="/cart">Open cart</MoreLink> : undefined} />
      {cart.isLoading ? (
        <Spinner label="Loading cart…" />
      ) : cart.error ? (
        <ErrorNote>{errorMessage(cart.error)}</ErrorNote>
      ) : !c || c.item_count === 0 ? (
        <div className="rounded-[6px] border border-dashed border-line bg-bg/60 px-4 py-7 text-center">
          <ShoppingBag className="mx-auto size-6 text-sage" strokeWidth={1.5} aria-hidden="true" />
          <p className="mt-2 text-sm font-medium text-ink">Your cart is empty</p>
          <p className="mt-1 text-xs text-muted">Dishes you or Genie add show up here straight away.</p>
        </div>
      ) : (
        <>
          {c.restaurant && (
            <div className="mb-3 flex items-center gap-3">
              <RestaurantCover cuisine={c.restaurant.cuisine} name={c.restaurant.name} size="sm" />
              <div className="min-w-0">
                <Link to={`/restaurants/${c.restaurant.restaurant_id}`} className="block truncate text-sm font-semibold text-ink hover:text-brand">{c.restaurant.name}</Link>
                <div className="text-xs text-muted">{c.restaurant.cuisine} · {c.item_count} {c.item_count === 1 ? 'item' : 'items'}</div>
              </div>
            </div>
          )}
          <CartSummary
            cart={{ ...c, restaurant: null }}
            editable
            compact
            busy={add.isPending}
            onQty={(dishId, qty) => add.mutate({ dish_id: dishId, quantity: Math.max(0, qty), mode: 'set' })}
          />
          {add.error && <div className="mt-2"><ErrorNote>{errorMessage(add.error)}</ErrorNote></div>}
          <div className="mt-4 rounded-[6px] border border-line bg-bg/60 p-3">
            <ValidationChecks cart={c} />
          </div>
          <div className="mt-4 flex gap-2">
            <Link to="/cart" className="flex-1">
              <Button variant="secondary" className="h-10 w-full rounded-[6px] text-sm">Full cart</Button>
            </Link>
            <Link to="/checkout" className="flex-1" aria-disabled={!c.valid}>
              <Button className="h-10 w-full rounded-[6px] text-sm" disabled={!c.valid}>Checkout</Button>
            </Link>
          </div>
          {!c.valid && <p className="mt-2 text-xs text-danger">Fix the issues above before checkout.</p>}
        </>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------------------------- */
/* Genie activity: the persisted MCP tool trace of the latest Genie turn                          */
/* -------------------------------------------------------------------------------------------- */

interface ConversationDetail {
  id: string;
  title: string;
  messages: GenieMessage[];
}

const TOOL_EXPLAIN: Record<string, string> = {
  search_restaurants: 'Searched open restaurants in your city, with your diet and allergen filters applied',
  get_menu: 'Read the menu and marked which dishes you can order',
  add_to_cart: 'Checked the dish against your diet, allergens and budget, then updated your cart',
  view_cart: 'Read your current cart and totals',
  preview_order: 'Revalidated the cart and created a single-use, expiring confirmation',
  place_order: 'Placed the order after your explicit confirmation',
  track_order: 'Read the live status of your order',
  cancel_order: 'Cancelled the order',
};

const STATUS_UI: Record<ToolTrace['status'], { icon: React.ReactNode; text: string; tone: 'success' | 'danger' | 'warning' | 'brand' }> = {
  running: { icon: <CircleDashed className="size-4 text-warning" aria-hidden />, text: 'Running', tone: 'warning' },
  completed: { icon: <CheckCircle2 className="size-4 text-success" aria-hidden />, text: 'Completed', tone: 'success' },
  awaiting_confirmation: { icon: <Hourglass className="size-4 text-brand" aria-hidden />, text: 'Waiting for you', tone: 'brand' },
  failed: { icon: <XCircle className="size-4 text-danger" aria-hidden />, text: 'Rejected', tone: 'danger' },
  blocked: { icon: <Ban className="size-4 text-danger" aria-hidden />, text: 'Blocked by Twiggy', tone: 'danger' },
};

export function GenieActivity() {
  const list = useQuery({ queryKey: qk.conversations, queryFn: () => api<{ conversations: Conversation[] }>('/api/genie/conversations') });
  const latestId = list.data?.conversations[0]?.id;
  const detail = useQuery({
    queryKey: qk.conversation(latestId ?? ''),
    queryFn: () => api<ConversationDetail>(`/api/genie/conversations/${latestId}`),
    enabled: Boolean(latestId),
  });

  // The latest assistant turn that used tools, and the user request that started it.
  const msgs = detail.data?.messages ?? [];
  const turnIdx = msgs.map((m, i) => (m.role === 'assistant' && m.tool_trace.length ? i : -1)).filter((i) => i >= 0).at(-1);
  const turn = turnIdx !== undefined ? msgs[turnIdx] : undefined;
  const request = turnIdx !== undefined ? msgs.slice(0, turnIdx).reverse().find((m) => m.role === 'user') : undefined;

  return (
    <section className="card p-5">
      <SectionHead title="Genie activity" action={latestId ? <MoreLink to={`/genie/${latestId}`}>Open chat</MoreLink> : undefined} />
      {list.isLoading || (Boolean(latestId) && detail.isLoading) ? (
        <Spinner label="Loading activity…" />
      ) : list.error || detail.error ? (
        <ErrorNote>{errorMessage(list.error ?? detail.error)}</ErrorNote>
      ) : !turn ? (
        <p className="rounded-[6px] border border-dashed border-line bg-bg/60 px-4 py-6 text-center text-xs leading-relaxed text-muted">
          When Genie works on an order, each real tool call it makes (search, menu, cart, preview) is listed here with its result.
        </p>
      ) : (
        <>
          {request && (
            <div className="mb-3 rounded-[6px] bg-bg/70 px-3 py-2 text-xs">
              <span className="text-muted">You asked · {time(request.created_at)}</span>
              <p className="mt-0.5 line-clamp-2 text-sm text-ink">“{request.content}”</p>
            </div>
          )}
          <ol className="relative space-y-3">
            {turn.tool_trace.map((t) => {
              const ui = STATUS_UI[t.status];
              return (
                <li key={t.id} className="flex gap-3">
                  <span className="mt-0.5 shrink-0">{ui.icon}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-sm font-medium text-ink">{TOOL_LABEL[t.name] ?? t.name}</span>
                      <Badge tone={ui.tone}>{ui.text}</Badge>
                      {typeof t.ms === 'number' && t.ms > 0 && (
                        <span className="inline-flex items-center gap-0.5 text-[11px] tabular-nums text-muted">
                          <Clock className="size-3" aria-hidden="true" />
                          {t.ms < 1000 ? `${t.ms} ms` : `${(t.ms / 1000).toFixed(1)} s`}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-muted">{TOOL_EXPLAIN[t.name] ?? 'Ran a Twiggy tool'}</p>
                    {t.output && (
                      <p className={`mt-1 break-words text-xs ${t.status === 'failed' || t.status === 'blocked' ? 'text-danger' : 'text-ink-soft'}`}>
                        {t.output}
                      </p>
                    )}
                    <code className="mt-0.5 block font-mono text-[10px] text-muted">{t.name}</code>
                  </div>
                </li>
              );
            })}
          </ol>
          {turn.preview && turn.tool_trace.at(-1)?.status === 'awaiting_confirmation' && (
            <Link to={`/genie/${latestId}`} className="mt-4 flex items-center justify-between gap-2 rounded-[6px] border border-brand/25 bg-brand-soft/50 px-3 py-2.5 text-sm text-brand">
              Preview ready: {inr(turn.preview.total)}. Review and confirm in the chat
              <ArrowRight className="size-4 shrink-0" aria-hidden="true" />
            </Link>
          )}
        </>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------------------------- */
/* Active order with live tracking                                                               */
/* -------------------------------------------------------------------------------------------- */

export function ActiveOrder({ orderId }: { orderId: string | undefined }) {
  return (
    <section className={`card p-5 ${orderId ? 'border-sage shadow-md' : ''}`}>
      {orderId && (
        <span className="mb-2 inline-flex items-center gap-1.5 rounded-full bg-success-soft px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-success">
          <span className="relative flex size-2" aria-hidden="true">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60" />
            <span className="relative inline-flex size-2 rounded-full bg-success" />
          </span>
          Live
        </span>
      )}
      <SectionHead title={orderId ? 'Your order is on its way' : 'Active order'} action={orderId ? <MoreLink to={`/orders/${orderId}`}>Order details</MoreLink> : undefined} />
      {orderId ? (
        <LiveOrderBody id={orderId} />
      ) : (
        <div className="space-y-4">
        <IdleMap />
        <div className="rounded-[6px] border border-dashed border-line bg-bg/60 px-4 py-6 text-center">
          <p className="text-sm font-medium text-ink">No active order right now</p>
          <p className="mt-1 text-xs text-muted">Browse local menus or ask Genie for dishes matching your preferences.</p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <Link to="/restaurants"><Button size="sm" variant="secondary" className="rounded-[6px]">Explore restaurants</Button></Link>
            <Link to="/genie"><Button size="sm" className="rounded-[6px]">Start Genie chat</Button></Link>
          </div>
        </div>
        </div>
      )}
    </section>
  );
}

// City centres, same values as the backend's CITY_REFERENCE_POINTS (backend/src/domain/eta.ts).
const CITY_CENTRE: Record<string, { lat: number; lng: number }> = {
  bengaluru: { lat: 12.9716, lng: 77.5946 },
  mumbai: { lat: 19.076, lng: 72.8777 },
  delhi: { lat: 28.6139, lng: 77.209 },
  hyderabad: { lat: 17.385, lng: 78.4867 },
  chennai: { lat: 13.0827, lng: 80.2707 },
  pune: { lat: 18.5204, lng: 73.8567 },
};

const LocationMap = lazy(() => import('./DeliveryMap').then((m) => ({ default: m.LocationMap })));

/** Before an order exists: show where it will be delivered, so the rider map has a home pin later. */
export function IdleMap() {
  const profile = useProfile();
  const p = profile.data;
  if (!p) return null;
  const pinned = p.delivery_lat != null && p.delivery_lng != null;
  const centre = pinned ? { lat: p.delivery_lat!, lng: p.delivery_lng! } : CITY_CENTRE[(p.city ?? '').toLowerCase()];
  if (!centre) return null;
  return (
    <div className="overflow-hidden rounded-[6px] border border-line">
      <div className="h-72 sm:h-96"><Suspense fallback={<Spinner label="Loading map…" />}><LocationMap lat={centre.lat} lng={centre.lng} pinned={pinned} /></Suspense></div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-surface px-3 py-2.5 text-xs">
        <span className="flex items-center gap-1.5 text-ink-soft">
          <MapIcon className="size-3.5 shrink-0" aria-hidden="true" />
          {pinned ? 'Your delivery pin. When an order is out for delivery, the rider shows here (simulated, not GPS).' : `Showing ${p.city}. Save your delivery pin to track orders on this map.`}
        </span>
        <Link to="/profile" className="font-medium text-brand hover:underline">{pinned ? 'Change pin' : 'Save delivery pin'}</Link>
      </div>
    </div>
  );
}

// MapLibre is large: load it only when an active order has a map to show.
const DeliveryMap = lazy(() => import('./DeliveryMap').then((m) => ({ default: m.DeliveryMap })));

function LiveOrderBody({ id }: { id: string }) {
  const { order, live, tracking } = useLiveOrder(id, { tracking: true });
  const o = order.data;
  const t = tracking.data;
  if (order.isLoading) return <Spinner label="Loading order…" />;
  if (order.error || !o) return <ErrorNote>{errorMessage(order.error)}</ErrorNote>;
  const final = o.status === 'DELIVERED' || o.status === 'CANCELLED';
  const hasMap = Boolean(t && o.status !== 'CANCELLED' && (t.route || (t.restaurant && t.destination)));
  return (
    <div className="space-y-5">
    {t && o.status !== 'CANCELLED' && (
      hasMap ? (
        <div className="overflow-hidden rounded-[6px] border border-line">
          <div className="h-80 sm:h-[26rem]"><Suspense fallback={<Spinner label="Loading map…" />}><DeliveryMap tracking={t} /></Suspense></div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-surface px-3 py-2.5 text-xs">
            <span className="flex items-center gap-1.5 text-ink-soft">
              <MapIcon className="size-3.5 shrink-0" aria-hidden="true" />
              {t.state === 'awaiting_dispatch'
                ? 'Road route preview. The rider appears when the order is picked up.'
                : t.state === 'at_restaurant'
                  ? `${PICKUP_LABEL[t.pickup?.phase ?? 'parking']} · simulated, not GPS`
                : t.state === 'in_transit' || t.state === 'arriving'
                  ? `Rider on the way${t.remaining_distance_km != null ? ` · ${t.remaining_distance_km.toFixed(1)} km left` : ''}${t.eta_minutes != null ? ` · ~${t.eta_minutes} min` : ''} · simulated, not GPS`
                  : t.state === 'at_door'
                    ? `${HANDOVER_LABEL[t.handover?.phase ?? 'parking']} · simulated, not GPS`
                    : 'Delivery route · simulated, not GPS'}
            </span>
            <Link to={`/orders/${o.order_id}/track`} className="font-medium text-brand hover:underline">Full screen →</Link>
          </div>
          {t.state !== 'unavailable' && (
            <div className="border-t border-line bg-surface px-4 py-3"><RideProgress tracking={t} /></div>
          )}
          {t.notice && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-warning-soft px-3 py-2 text-xs text-ink-soft">
              <span>{t.notice}</span>
              {t.needs_location && !final && <Link to="/profile" className="font-medium text-brand hover:underline">Save location</Link>}
            </div>
          )}
        </div>
      ) : t.notice ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-dashed border-line bg-bg/60 px-3 py-2 text-xs text-muted">
          <span>{t.notice}</span>
          {t.needs_location && !final && <Link to="/profile" className="font-medium text-brand hover:underline">Save delivery location</Link>}
        </div>
      ) : null
    )}
    <div className="grid gap-5 sm:grid-cols-[1fr_minmax(0,15rem)]">
      <div className="min-w-0">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold text-ink">{o.restaurant?.name ?? 'Restaurant'}</div>
            <div className="mt-0.5 text-xs text-muted">
              Placed {dateTime(o.placed_at)} · <span className="font-mono">#{o.order_id.slice(-8)}</span>
            </div>
          </div>
          <Badge tone={o.status === 'CANCELLED' ? 'danger' : o.status === 'DELIVERED' ? 'success' : 'warning'}>{STATUS_LABEL[o.status]}</Badge>
        </div>
        <ul className="mt-3 divide-y divide-line/70 text-sm">
          {o.items.map((i) => (
            <li key={i.dish_id} className="flex items-center gap-2 py-1.5">
              <VegMark type={i.veg_type} />
              <span className="min-w-0 flex-1 truncate text-ink">{i.quantity} × {i.name}</span>
              <span className="tabular-nums text-muted">{inr(i.line_total)}</span>
            </li>
          ))}
        </ul>
        <div className="mt-2 flex items-center justify-between border-t border-line pt-2 text-sm font-semibold text-ink">
          <span>Total paid</span>
          <span className="tabular-nums">{inr(o.total)}</span>
        </div>
        {!final && (t?.eta_minutes != null || o.estimated_delivery_at) && (
          <p className="mt-2 flex items-center gap-1.5 text-xs text-muted">
            <Clock className="size-3.5" aria-hidden="true" />
            {t?.eta_minutes != null
              ? <>Arriving in about {t.eta_minutes} min{t.remaining_distance_km != null && <> · {t.remaining_distance_km.toFixed(1)} km left</>}</>
              : <>Estimated arrival around {time(o.estimated_delivery_at!)}</>}
          </p>
        )}
        {o.status !== 'CANCELLED' && (
          <Link
            to={`/orders/${o.order_id}/track`}
            className="mt-3 inline-flex items-center gap-1.5 rounded-[6px] bg-brand px-3 py-1.5 text-xs font-medium text-white hover:bg-brand-deep"
          >
            <MapIcon className="size-3.5" aria-hidden="true" />
            {o.status === 'DELIVERED' ? 'View delivery route' : o.status === 'OUT_FOR_DELIVERY' ? 'Track rider on map' : 'Track on map'}
          </Link>
        )}
        {t?.state === 'in_transit' || t?.state === 'arriving' || t?.state === 'at_door' ? (
          <p className="mt-1 text-[11px] text-muted">Rider position is simulated, not live GPS.</p>
        ) : null}
        {!final && (
          <p className="mt-1 flex items-center gap-1.5 text-[11px] text-muted">
            <span className={`size-1.5 rounded-full ${live ? 'bg-success' : 'bg-warning'}`} aria-hidden="true" />
            {live ? 'Live updates on' : 'Reconnecting to live updates…'}
          </p>
        )}
      </div>
      <OrderTimeline status={o.status} events={o.events} payment={o.payment} />
    </div>
    </div>
  );
}

/* -------------------------------------------------------------------------------------------- */
/* Recent orders with real, revalidated reorder                                                 */
/* -------------------------------------------------------------------------------------------- */

const statusTone = (status: string): 'success' | 'danger' | 'warning' =>
  status === 'DELIVERED' ? 'success' : status === 'CANCELLED' ? 'danger' : 'warning';

export function RecentOrders({ orders }: { orders: OrderSummary[] }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const [result, setResult] = useState<ReorderResult | null>(null);
  const reorder = useMutation({
    mutationFn: ({ id, replace }: { id: string; replace?: boolean }) =>
      api<ReorderResult>(`/api/orders/${id}/reorder`, { method: 'POST', json: replace ? { replace_cart: true } : {} }),
    onSuccess: (r) => {
      qc.setQueryData(qk.cart, r.cart);
      setResult(r);
    },
  });
  const run = (id: string) => {
    setResult(null);
    reorder.mutate(
      { id },
      {
        onError: (e) => {
          if (e instanceof ApiError && e.code === 'CART_RESTAURANT_CONFLICT' && window.confirm(`${e.message.split('.')[0]}. Replace your current cart with this order?`)) {
            reorder.mutate({ id, replace: true });
          }
        },
      },
    );
  };
  const conflictDeclined = reorder.error instanceof ApiError && reorder.error.code === 'CART_RESTAURANT_CONFLICT';

  return (
    <section className="card overflow-hidden">
      <div className="flex items-center justify-between border-b border-line px-5 py-4">
        <h2 className="text-base font-semibold text-ink">Recent orders</h2>
        <MoreLink to="/orders">View all</MoreLink>
      </div>

      {(result || (reorder.error && !conflictDeclined)) && (
        <div className="border-b border-line bg-bg/70 px-5 py-3 text-sm" role="status">
          {reorder.error && !conflictDeclined ? <ErrorNote>{errorMessage(reorder.error)}</ErrorNote> : result ? <ReorderSummary r={result} onCart={() => nav('/cart')} /> : null}
        </div>
      )}

      {orders.length === 0 ? (
        <div className="px-5 py-10 text-center text-sm text-muted">You have not placed any orders yet.</div>
      ) : (
        <ul className="divide-y divide-line">
          {orders.slice(0, 6).map((o) => (
            <li key={o.order_id} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center">
              <Link to={`/orders/${o.order_id}`} className="group min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="truncate font-medium text-ink group-hover:text-brand">{o.restaurant.name}</span>
                  <Badge tone={statusTone(o.status)}>{STATUS_LABEL[o.status]}</Badge>
                </div>
                {o.items && o.items.length > 0 && (
                  <p className="mt-0.5 truncate text-xs text-ink-soft">{o.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}</p>
                )}
                <p className="mt-0.5 text-xs text-muted">
                  {dateTime(o.placed_at)} · <span className="font-mono">#{o.order_id.slice(-8)}</span>
                </p>
              </Link>
              <div className="flex items-center justify-between gap-3 sm:justify-end">
                <span className="text-sm font-semibold tabular-nums text-ink">{inr(o.total)}</span>
                {o.status !== 'DELIVERED' && o.status !== 'CANCELLED' && (
                  <Link to={`/orders/${o.order_id}/track`} className="text-xs font-medium text-brand hover:underline">Track</Link>
                )}
                <Button
                  size="sm"
                  variant="secondary"
                  className="h-9 rounded-[6px]"
                  onClick={() => run(o.order_id)}
                  loading={reorder.isPending && reorder.variables?.id === o.order_id}
                  disabled={reorder.isPending}
                  aria-label={`Reorder from ${o.restaurant.name}`}
                >
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                  Reorder
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ReorderSummary({ r, onCart }: { r: ReorderResult; onCart: () => void }) {
  return (
    <div className="space-y-1.5">
      {r.added.length > 0 ? (
        <p className="flex items-start gap-1.5 text-ink">
          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
          <span>Added {r.added.map((a) => `${a.quantity} × ${a.name}`).join(', ')} from {r.restaurant?.name} at today's prices.</span>
        </p>
      ) : (
        <p className="flex items-start gap-1.5 text-ink">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
          Nothing from this order can be added right now.
        </p>
      )}
      {r.price_changed.map((p) => (
        <p key={p.dish_id} className="pl-5 text-xs text-muted">{p.name}: price changed from {inr(p.old_price)} to {inr(p.new_price)}.</p>
      ))}
      {r.skipped.map((s) => (
        <p key={s.dish_id} className="pl-5 text-xs text-danger">{s.name} not added: {s.reason}</p>
      ))}
      {r.added.length > 0 && (
        <button onClick={onCart} className="pl-5 text-xs font-medium text-brand hover:underline">Review cart · total {inr(r.cart.total)}</button>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------------------------- */
/* Personalised discovery: real search, already filtered by the user's diet, allergens, city     */
/* -------------------------------------------------------------------------------------------- */

export function Discovery({ profile, favouriteCuisines }: { profile: Profile; favouriteCuisines: string[] }) {
  const search = useQuery({
    queryKey: ['search', 'dashboard-picks'],
    queryFn: () => api<SearchResponse>('/api/restaurants?sort_by=rating&page_size=4'),
  });
  const cuisines = [...new Set([...favouriteCuisines, ...CUISINES])].slice(0, 8);
  const results = search.data?.results ?? [];

  return (
    <section className="mt-6">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-ink">Open now{profile.city ? ` in ${profile.city}` : ''}, matched to you</h2>
          <p className="text-xs text-muted">
            Top-rated restaurants with dishes that fit your {DIET_LABEL[profile.diet]?.toLowerCase()} diet
            {profile.allergens.length ? ' and allergies' : ''}. Prices are live.
          </p>
        </div>
        <MoreLink to="/restaurants">All restaurants</MoreLink>
      </div>
      {search.isLoading ? (
        <Spinner label="Finding restaurants…" />
      ) : search.error ? (
        <ErrorNote>{errorMessage(search.error)}</ErrorNote>
      ) : results.length === 0 ? (
        <div className="card px-4 py-8 text-center text-sm text-muted">
          No restaurant near you is open with dishes that fit your preferences right now. Try again later or ask Genie.
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {results.map((r) => (
            <Link key={r.restaurant_id} to={`/restaurants/${r.restaurant_id}`} className="card group block overflow-hidden transition-colors hover:border-sage">
              <RestaurantCover cuisine={r.cuisine} name={r.name} />
              <div className="p-4">
                <div className="flex items-start justify-between gap-2">
                  <span className="min-w-0 truncate text-sm font-semibold text-ink group-hover:text-brand">{r.name}</span>
                  {r.rating != null && <span className="shrink-0 text-xs font-medium tabular-nums text-ink-soft">★ {r.rating.toFixed(1)}</span>}
                </div>
                <p className="text-xs text-muted">
                  {r.cuisine}
                  {r.fastest_eta_minutes != null ? ` · ${r.fastest_eta_minutes} min` : ''}
                  {` · ${r.eligible_dish_count} dishes for you`}
                </p>
                {r.top_matches[0] && (
                  <p className="mt-2 flex items-center gap-1.5 text-xs text-ink-soft">
                    <VegMark type={r.top_matches[0].veg_type} />
                    <span className="min-w-0 flex-1 truncate">{r.top_matches[0].name}</span>
                    <span className="tabular-nums">{inr(r.top_matches[0].price)}</span>
                  </p>
                )}
              </div>
            </Link>
          ))}
        </div>
      )}
      <div className="mt-4 flex flex-wrap gap-2" aria-label="Browse by cuisine">
        {cuisines.map((c) => (
          <Link
            key={c}
            to={`/restaurants?cuisine=${encodeURIComponent(c)}`}
            className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1.5 text-xs text-ink-soft transition-colors hover:border-sage hover:text-ink"
          >
            <Search className="size-3" aria-hidden="true" />
            {c}
          </Link>
        ))}
      </div>
    </section>
  );
}
