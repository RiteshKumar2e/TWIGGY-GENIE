import { useEffect, useRef } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Compass,
  Heart,
  LayoutDashboard,
  LifeBuoy,
  Users,
  Map as MapIcon,
  MapPin,
  MessagesSquare,
  Receipt,
  Settings,
  ShoppingBag,
  SlidersHorizontal,
} from 'lucide-react';
import { api } from '../lib/api';
import { qk, useCart, useProfile } from '../lib/queries';
import type { OrderSummary } from '../lib/types';
import { STATUS_LABEL } from '../lib/format';
import { useAuth } from '../store/auth';
import { Logo } from '../brand/Logo';
import { DashboardShell, type Crumb, type NavGroup } from './DashboardShell';
import { useGSAP, gsap, MOTION, motionAllowed } from '../animations/gsap/presets';

export { Logo };

function customerBreadcrumbs(pathname: string): Crumb[] {
  const root: Crumb = { label: 'Twiggy Genie', to: '/dashboard' };
  if (pathname === '/dashboard') return [root, { label: 'Overview' }];
  if (pathname.startsWith('/genie')) return [root, { label: 'Genie ordering' }];
  if (/^\/restaurants\/[^/]+$/.test(pathname))
    return [root, { label: 'Discover restaurants', to: '/restaurants' }, { label: 'Menu' }];
  if (pathname.startsWith('/restaurants')) return [root, { label: 'Discover restaurants' }];
  if (/^\/orders\/[^/]+\/track$/.test(pathname))
    return [root, { label: 'Track order', to: '/track' }, { label: 'Live map' }];
  if (pathname === '/track') return [root, { label: 'Track order' }];
  if (pathname.startsWith('/dashboard/orders/') || pathname.startsWith('/orders/'))
    return [root, { label: 'My orders', to: '/orders' }, { label: 'Order details' }];
  if (pathname.startsWith('/orders') || pathname.startsWith('/dashboard/orders'))
    return [root, { label: 'My orders' }];
  if (pathname.startsWith('/cart') || pathname.startsWith('/dashboard/cart'))
    return [root, { label: 'My cart' }];
  if (pathname.startsWith('/checkout'))
    return [root, { label: 'My cart', to: '/cart' }, { label: 'Checkout' }];
  if (pathname.startsWith('/dashboard/addresses')) return [root, { label: 'Saved addresses' }];
  if (pathname.startsWith('/dashboard/preferences')) return [root, { label: 'Food preferences' }];
  if (pathname.startsWith('/favourites')) return [root, { label: 'Favourites' }];
  if (pathname.startsWith('/group-order')) return [root, { label: 'Group order' }];
  if (pathname.startsWith('/help')) return [root, { label: 'Help & support' }];
  if (pathname.startsWith('/profile') || pathname.startsWith('/dashboard/profile'))
    return [root, { label: 'Account settings' }];
  return [root, { label: 'Workspace' }];
}

/**
 * Fetch the live-map code once the browser is idle, so the tracking map (dashboard, order confirmed, track
 * order) opens without waiting for ~2 MB of maplibre and three.js. Skipped when the user asked to save data.
 */
let mapPrefetched = false;
function prefetchMap() {
  if (mapPrefetched) return;
  mapPrefetched = true;
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (conn?.saveData) return;
  const go = () => void import('./DeliveryMap').catch(() => (mapPrefetched = false));
  if ('requestIdleCallback' in window) window.requestIdleCallback(go, { timeout: 4000 });
  else setTimeout(go, 1500);
}

export function Layout() {
  const signedIn = Boolean(useAuth((s) => s.token));
  useEffect(() => {
    if (signedIn) prefetchMap();
  }, [signedIn]);
  const signOut = useAuth((s) => s.signOut);
  const qc = useQueryClient();
  const nav = useNavigate();
  const cart = useCart();
  const profile = useProfile();
  const loc = useLocation();
  const main = useRef<HTMLElement>(null);
  const count = cart.data?.item_count ?? 0;
  // Same cache as the dashboard. While an order is moving, refresh so the sidebar status stays current.
  const orders = useQuery({
    queryKey: qk.orders,
    queryFn: () => api<{ orders: OrderSummary[] }>('/api/orders?page_size=20'),
    enabled: signedIn,
    refetchInterval: (q) => (q.state.data?.orders.some((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED') ? 15_000 : false),
  });
  const activeOrder = orders.data?.orders.find((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED');

  useGSAP(
    () => {
      if (motionAllowed() && main.current) {
        gsap.fromTo(
          main.current,
          { autoAlpha: 0.45 },
          { autoAlpha: 1, duration: MOTION.fast, ease: MOTION.ease },
        );
      }
    },
    { dependencies: [loc.pathname.split('/')[1]] },
  );

  const logout = async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    signOut();
    qc.clear();
    nav('/', { replace: true });
  };

  if (!signedIn) {
    return (
      <div className="flex min-h-dvh flex-col bg-bg">
        <header className="sticky top-0 z-30 border-b border-line bg-surface">
          <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6">
            <Link to="/" aria-label="Twiggy Genie home">
              <Logo height={28} />
            </Link>
            <div className="flex items-center gap-2">
              <Link
                to="/login"
                state={{ from: loc.pathname + loc.search }}
                className="flex h-9 items-center rounded-[6px] px-3 text-sm font-medium text-ink-soft hover:bg-subtle hover:text-ink"
              >
                Sign in
              </Link>
              <Link
                to="/register"
                state={{ from: loc.pathname + loc.search }}
                className="flex h-9 items-center rounded-[6px] bg-brand px-3.5 text-sm font-medium text-surface hover:bg-brand-deep"
              >
                Create account
              </Link>
            </div>
          </div>
        </header>
        <main ref={main} className="flex-1">
          <Outlet />
        </main>
      </div>
    );
  }

  const navGroups: NavGroup[] = [
    {
      label: 'Workspace',
      items: [
        { to: '/dashboard', label: 'Overview', icon: LayoutDashboard, end: true },
        { to: '/restaurants', label: 'Discover restaurants', icon: Compass },
        { to: '/genie', label: 'Genie ordering', icon: MessagesSquare },
      ],
    },
    {
      label: 'Orders',
      items: [
        { to: '/orders', label: 'My orders', icon: Receipt },
        { to: '/track', label: 'Track order', icon: MapIcon, live: Boolean(activeOrder) },
        { to: '/cart', label: 'My cart', icon: ShoppingBag, badge: count > 0 ? count : undefined },
        { to: '/favourites', label: 'Favourites', icon: Heart },
        { to: '/group-order', label: 'Group order', icon: Users },
      ],
    },
    {
      label: 'Account',
      items: [
        { to: '/dashboard/addresses', label: 'Saved addresses', icon: MapPin },
        { to: '/dashboard/preferences', label: 'Food preferences', icon: SlidersHorizontal },
        { to: '/profile', label: 'Account settings', icon: Settings },
      ],
    },
    {
      label: 'Support',
      items: [{ to: '/help', label: 'Help & support', icon: LifeBuoy }],
    },
  ];

  // Live order card above the account card, like a food app's "order on the way" strip.
  const liveCard = activeOrder ? (
    <Link
      to={`/orders/${activeOrder.order_id}/track`}
      className="block rounded-[8px] border border-sage bg-surface p-3 shadow-sm transition-colors hover:bg-brand-soft"
    >
      <span className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.1em] text-success">
        <span className="relative flex size-2" aria-hidden="true">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60" />
          <span className="relative inline-flex size-2 rounded-full bg-success" />
        </span>
        Live order
      </span>
      <span className="mt-1 block truncate text-[13px] font-medium text-ink">{activeOrder.restaurant.name}</span>
      <span className="mt-0.5 flex items-center justify-between text-xs text-muted">
        <span>{STATUS_LABEL[activeOrder.status] ?? activeOrder.status}</span>
        <span className="font-medium text-brand">Track →</span>
      </span>
    </Link>
  ) : null;

  const p = profile.data;
  const displayName = p?.name?.trim() || p?.email?.split('@')[0] || 'Customer';
  const email = p?.email ?? 'Signed-in account';

  const headerRight = (
    <div className="flex items-center gap-2">
      {p?.city && (
        <span className="hidden items-center gap-1.5 rounded-[6px] border border-line bg-bg px-2.5 py-1.5 text-xs text-muted md:inline-flex">
          <MapPin className="size-3.5 text-brand" strokeWidth={1.75} aria-hidden="true" />
          <span className="font-medium text-ink">{p.city}</span>
        </span>
      )}
      <Link
        to="/cart"
        aria-label={`My cart, ${count} items`}
        className="relative flex h-9 items-center gap-1.5 rounded-[6px] border border-line bg-surface px-2.5 text-xs font-medium text-ink-soft transition-colors hover:bg-subtle hover:text-ink"
      >
        <ShoppingBag className="size-4" strokeWidth={1.75} aria-hidden="true" />
        <span className="hidden sm:inline">Cart</span>
        {count > 0 && (
          <span className="grid min-w-[18px] place-items-center rounded-full bg-brand px-1 text-[10px] font-semibold leading-[18px] text-surface tabular-nums">
            {count}
          </span>
        )}
      </Link>
    </div>
  );

  const demoBanner =
    p?.kind === 'demo' ? (
      <div
        className="border-b border-warning/25 bg-warning-soft px-4 py-2 text-center text-xs text-ink-soft"
        role="note"
      >
        <strong className="font-semibold text-ink">Demo account.</strong> Shared with other
        visitors: orders are simulated, nothing is charged or delivered, and the profile is reset
        regularly.
      </div>
    ) : null;

  return (
    <DashboardShell
      storageKey="twiggy-customer-sidebar-collapsed"
      brandHref="/dashboard"
      brandSubtitle="Customer"
      navGroups={navGroups}
      user={{
        name: displayName,
        subtitle: email,
        settingsTo: '/profile',
        settingsLabel: 'Account settings',
        onLogout: () => void logout(),
      }}
      breadcrumbs={customerBreadcrumbs(loc.pathname)}
      headerRight={headerRight}
      banner={demoBanner}
      sidebarExtra={liveCard}
      mainRef={main}
    >
      <Outlet />
    </DashboardShell>
  );
}
