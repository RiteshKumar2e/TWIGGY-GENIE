import { NavLink, Outlet, Link, useLocation } from 'react-router-dom';
import { Compass, LayoutDashboard, MessagesSquare, Receipt, ShoppingBag, UserRound } from 'lucide-react';
import { useCart, useProfile } from '../lib/queries';
import { useAuth } from '../store/auth';
import { Logo } from '../brand/Logo';
import { useGSAP, gsap, MOTION, motionAllowed } from '../animations/gsap/presets';
import { useRef } from 'react';

export { Logo };

const NAV = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/genie', label: 'Genie', icon: MessagesSquare },
  { to: '/restaurants', label: 'Restaurants', icon: Compass },
  { to: '/orders', label: 'Orders', icon: Receipt },
];

export function Layout() {
  const signedIn = Boolean(useAuth((s) => s.token));
  const cart = useCart();
  const profile = useProfile();
  const count = cart.data?.item_count ?? 0;
  const loc = useLocation();
  const main = useRef<HTMLElement>(null);
  // Route change: a short fade so pages don't pop. Content is interactive immediately.
  useGSAP(() => {
    if (motionAllowed()) gsap.fromTo(main.current, { autoAlpha: 0.4 }, { autoAlpha: 1, duration: MOTION.fast, ease: MOTION.ease });
  }, { dependencies: [loc.pathname.split('/')[1]] });

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-30 border-b border-line bg-bg">
        <div className="mx-auto flex h-14 max-w-7xl items-center gap-8 px-4 md:px-6">
          <Link to={signedIn ? '/genie' : '/'} aria-label="Twiggy Genie home"><Logo height={30} /></Link>
          <nav className="hidden items-center gap-1 md:flex" aria-label="Primary">
            {(signedIn ? NAV : NAV.filter((n) => n.to === '/restaurants')).map((n) => (
              <NavLink key={n.to} to={n.to} className={({ isActive }) => `rounded-md px-3 py-1.5 text-sm transition-colors ${isActive ? 'bg-brand-soft font-medium text-brand-deep' : 'text-muted hover:text-ink'}`}>
                {n.label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-1">
            {profile.data?.city && <span className="mr-2 hidden text-sm text-muted sm:inline">Delivering to <span className="font-medium text-ink">{profile.data.city}</span></span>}
            {!signedIn && (
              <>
                <Link to="/login" state={{ from: loc.pathname + loc.search }} className="flex h-9 items-center rounded-md px-3 text-sm text-ink-soft hover:bg-subtle">Log in</Link>
                <Link to="/signup" state={{ from: loc.pathname + loc.search }} className="flex h-9 items-center rounded-md bg-brand px-3.5 text-sm font-medium text-surface hover:bg-brand-deep">Sign up</Link>
              </>
            )}
            {signedIn && <Link to="/cart" className="relative flex h-9 items-center gap-1.5 rounded-md px-2.5 text-sm text-ink-soft hover:bg-subtle" aria-label={`Cart, ${count} items`}>
              <ShoppingBag className="size-[18px]" />
              <span className="hidden sm:inline">Cart</span>
              {count > 0 && <span className="grid min-w-5 place-items-center rounded-full bg-brand px-1.5 text-[11px] font-semibold text-surface">{count}</span>}
            </Link>}
            {signedIn && <Link to="/profile" className="hidden h-9 items-center gap-1.5 rounded-md px-2.5 text-sm text-ink-soft hover:bg-subtle md:flex">
              <UserRound className="size-[18px]" /> Account
            </Link>}
          </div>
        </div>
      </header>
      {profile.data?.kind === 'demo' && (
        <div className="border-b border-warning/25 bg-warning-soft px-4 py-2 text-center text-xs text-ink-soft" role="note">
          <strong className="font-semibold text-ink">Demo account.</strong> Shared with other visitors: orders are simulated, nothing is charged or delivered, and the profile is reset regularly.
        </div>
      )}
      <main ref={main} className={`flex-1 ${signedIn ? 'pb-16 md:pb-0' : ''}`}>
        <Outlet />
      </main>
      {signedIn && <nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-surface md:hidden" aria-label="Primary">
        {[...NAV, { to: '/profile', label: 'Account', icon: UserRound }].map((n) => (
          <NavLink key={n.to} to={n.to} className={({ isActive }) => `flex flex-col items-center gap-0.5 py-2 text-[11px] ${isActive ? 'font-medium text-brand-deep' : 'text-muted'}`}>
            <n.icon className="size-5" strokeWidth={1.8} /> {n.label}
          </NavLink>
        ))}
      </nav>}
    </div>
  );
}
