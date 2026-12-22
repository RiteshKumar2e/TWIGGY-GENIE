import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import {
  ChevronDown,
  ChevronRight,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  X,
  type LucideIcon,
} from 'lucide-react';
import { Logo, LogoMark } from '../brand/Logo';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
  badge?: number;
  /** Shows a pulsing "live" dot, e.g. while an order is being delivered. */
  live?: boolean;
}

export interface NavGroup {
  label?: string;
  items: NavItem[];
}

export interface ShellUser {
  name: string;
  subtitle: string;
  roleLabel?: string;
  settingsTo?: string;
  settingsLabel?: string;
  onLogout: () => void;
}

export interface Crumb {
  label: string;
  to?: string;
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-col gap-4 border-b border-line pb-5 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {eyebrow && (
          <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-brand">
            {eyebrow}
          </p>
        )}
        <h1 className="text-[1.5rem] font-semibold leading-tight tracking-[-0.02em] text-ink sm:text-[1.75rem]">
          {title}
        </h1>
        {description && (
          <p className="mt-1 max-w-2xl text-sm leading-relaxed text-muted">{description}</p>
        )}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2.5">{actions}</div>}
    </div>
  );
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0];
  const last = parts[parts.length - 1];
  if (!first) return 'TG';
  if (parts.length === 1 || !last) return first.slice(0, 2).toUpperCase();
  return `${first[0] ?? ''}${last[0] ?? ''}`.toUpperCase();
}

export function DashboardShell({
  storageKey,
  brandHref,
  brandSubtitle,
  navGroups,
  user,
  breadcrumbs,
  headerRight,
  banner,
  sidebarExtra,
  mainRef,
  children,
}: {
  storageKey: string;
  brandHref: string;
  brandSubtitle?: string;
  navGroups: NavGroup[];
  user: ShellUser;
  breadcrumbs: Crumb[];
  headerRight?: ReactNode;
  banner?: ReactNode;
  /** Rendered above the account card in the expanded sidebar (e.g. a live order card). */
  sidebarExtra?: ReactNode;
  mainRef?: React.RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const loc = useLocation();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(storageKey) === '1';
    } catch {
      return false;
    }
  });
  const menuRef = useRef<HTMLDivElement>(null);

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(storageKey, next ? '1' : '0');
      } catch {
        /* ignore storage errors */
      }
      return next;
    });
  };

  // Close drawer on route change
  useEffect(() => {
    setDrawerOpen(false);
    setMenuOpen(false);
  }, [loc.pathname]);

  // Close dropdown on outside click or Escape
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        setDrawerOpen(false);
      }
    };
    const onClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, []);

  // Full-height pages (Genie) subtract the banner via --shell-banner so the composer stays on screen.
  const bannerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = bannerRef.current;
    const root = document.documentElement;
    if (!el) {
      root.style.removeProperty('--shell-banner');
      return;
    }
    const ro = new ResizeObserver(() => root.style.setProperty('--shell-banner', `${el.offsetHeight}px`));
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty('--shell-banner');
    };
  }, [Boolean(banner)]); // eslint-disable-line react-hooks/exhaustive-deps

  // The open mobile drawer owns the screen: stop the page behind it from scrolling.
  useEffect(() => {
    if (!drawerOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [drawerOpen]);

  const initials = getInitials(user.name || user.subtitle);

  const renderNav = (isCollapsed: boolean, onItemClick?: () => void) => (
    <nav className="flex-1 overflow-y-auto px-3 py-4" aria-label={brandSubtitle ? `${brandSubtitle} navigation` : 'Primary navigation'}>
      <div className="space-y-5">
        {navGroups.map((group, gi) => (
          <div key={group.label ?? gi}>
            {group.label && !isCollapsed && (
              <div className="mb-1.5 px-2.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-muted/85">
                {group.label}
              </div>
            )}
            {group.label && isCollapsed && gi > 0 && (
              <div className="mx-2 mb-2 border-t border-line" aria-hidden="true" />
            )}
            <ul className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                return (
                  <li key={item.to}>
                    <NavLink
                      to={item.to}
                      end={item.end}
                      onClick={onItemClick}
                      title={isCollapsed ? item.label : undefined}
                      className={({ isActive }) =>
                        `group relative flex items-center gap-3 rounded-[6px] px-2.5 py-2 text-[13.5px] max-lg:py-2.5 max-lg:text-[14.5px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-brand ${
                          isCollapsed ? 'justify-center px-0' : ''
                        } ${
                          isActive
                            ? 'bg-brand-soft font-medium text-brand-deep'
                            : 'text-ink-soft hover:bg-subtle hover:text-ink'
                        }`
                      }
                    >
                      {({ isActive }) => (
                        <>
                          {isActive && !isCollapsed && (
                            <span
                              aria-hidden="true"
                              className="absolute inset-y-1.5 left-0 w-[3px] rounded-r-full bg-brand"
                            />
                          )}
                          <Icon
                            className={`size-[17px] shrink-0 ${
                              isActive ? 'text-brand-deep' : 'text-muted group-hover:text-ink'
                            }`}
                            strokeWidth={isActive ? 2 : 1.75}
                            aria-hidden="true"
                          />
                          {!isCollapsed && (
                            <span className="flex-1 truncate">{item.label}</span>
                          )}
                          {item.live && (
                            <span className={`relative flex size-2 ${isCollapsed ? 'absolute right-2 top-1.5' : 'ml-auto'}`} aria-label="Live">
                              <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60" />
                              <span className="relative inline-flex size-2 rounded-full bg-success" />
                            </span>
                          )}
                          {!isCollapsed && item.badge != null && item.badge > 0 && (
                            <span className="ml-auto grid min-w-5 place-items-center rounded-full bg-brand px-1.5 text-[10.5px] font-semibold leading-5 text-surface tabular-nums">
                              {item.badge}
                            </span>
                          )}
                          {isCollapsed && item.badge != null && item.badge > 0 && (
                            <span
                              aria-label={`${item.badge} items`}
                              className="absolute right-2 top-1.5 size-2 rounded-full bg-brand ring-2 ring-bg"
                            />
                          )}
                        </>
                      )}
                    </NavLink>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </nav>
  );

  const renderFooter = (isCollapsed: boolean) => (
    <div className="shrink-0 border-t border-line bg-bg p-3">
      {!isCollapsed && sidebarExtra && <div className="mb-3">{sidebarExtra}</div>}
      {isCollapsed ? (
        <div className="flex flex-col items-center gap-2">
          <div
            title={`${user.name}${user.subtitle ? ` · ${user.subtitle}` : ''}`}
            className="grid size-8 place-items-center rounded-full border border-line bg-brand-soft text-[11px] font-semibold text-brand-deep"
          >
            {initials}
          </div>
          <button
            type="button"
            onClick={user.onLogout}
            title="Sign out"
            aria-label="Sign out"
            className="flex size-8 items-center justify-center rounded-[6px] text-muted transition-colors hover:bg-subtle hover:text-ink"
          >
            <LogOut className="size-4" strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center gap-2.5 rounded-[6px] px-1.5 py-1">
            <div className="grid size-8 shrink-0 place-items-center rounded-full border border-line bg-brand-soft text-[11px] font-semibold text-brand-deep">
              {initials}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-medium text-ink">{user.name}</div>
              <div className="truncate text-[11.5px] text-muted">
                {user.roleLabel ? `${user.roleLabel} · ` : ''}
                {user.subtitle}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1 pt-0.5">
            {user.settingsTo && (
              <Link
                to={user.settingsTo}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-[6px] border border-line bg-surface px-2 py-1.5 text-xs font-medium text-ink-soft transition-colors hover:bg-subtle hover:text-ink"
              >
                <Settings className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                {user.settingsLabel ?? 'Settings'}
              </Link>
            )}
            <button
              type="button"
              onClick={user.onLogout}
              className={`flex items-center justify-center gap-1.5 rounded-[6px] border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-ink-soft transition-colors hover:border-danger/30 hover:bg-danger-soft hover:text-danger ${
                user.settingsTo ? '' : 'w-full'
              }`}
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              {!user.settingsTo && <span>Sign out</span>}
            </button>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="flex min-h-dvh w-full bg-bg text-ink">
      {/* Desktop Sticky Sidebar */}
      <aside
        className={`hidden shrink-0 flex-col border-r border-line bg-bg transition-[width] duration-200 ease-out lg:sticky lg:top-0 lg:flex lg:h-dvh ${
          collapsed ? 'w-[72px]' : 'w-[252px]'
        }`}
      >
        <div
          className={`flex h-16 shrink-0 items-center border-b border-line ${
            collapsed ? 'justify-center px-2' : 'justify-between px-4'
          }`}
        >
          <Link
            to={brandHref}
            aria-label={brandSubtitle ? `Twiggy Genie ${brandSubtitle}` : 'Twiggy Genie home'}
            className="flex min-w-0 flex-col justify-center rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand"
          >
            {collapsed ? (
              <LogoMark size={26} tone="light" />
            ) : (
              <>
                <Logo height={24} tone="light" />
                {brandSubtitle && (
                  <span className="mt-0.5 pl-[1px] text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                    {brandSubtitle}
                  </span>
                )}
              </>
            )}
          </Link>
        </div>

        {renderNav(collapsed)}
        {renderFooter(collapsed)}
      </aside>

      {/* Mobile Drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation menu">
          <button
            type="button"
            className="fixed inset-0 bg-[#18221C]/35 backdrop-blur-[1px]"
            aria-label="Close navigation menu"
            onClick={() => setDrawerOpen(false)}
          />
          <aside className="sheet-left relative z-10 flex h-full w-[272px] max-w-[85vw] flex-col border-r border-line bg-bg pb-[env(safe-area-inset-bottom)] shadow-xl">
            <div className="flex h-16 shrink-0 items-center justify-between border-b border-line px-4">
              <Link to={brandHref} onClick={() => setDrawerOpen(false)} className="flex flex-col">
                <Logo height={24} tone="light" />
                {brandSubtitle && (
                  <span className="mt-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                    {brandSubtitle}
                  </span>
                )}
              </Link>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close menu"
                className="flex size-10 items-center justify-center rounded-[6px] text-muted transition-colors hover:bg-subtle hover:text-ink"
              >
                <X className="size-4" strokeWidth={1.9} aria-hidden="true" />
              </button>
            </div>
            {renderNav(false, () => setDrawerOpen(false))}
            {renderFooter(false)}
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Sticky Top Header */}
        <header className="sticky top-0 z-30 flex h-16 shrink-0 items-center justify-between gap-4 border-b border-line bg-surface/95 px-4 backdrop-blur-[2px] max-sm:gap-2 max-sm:px-3 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            {/* Mobile menu button */}
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open navigation menu"
              className="flex size-9 shrink-0 items-center justify-center rounded-[6px] border border-line bg-surface text-ink-soft transition-colors hover:bg-subtle hover:text-ink lg:hidden"
            >
              <Menu className="size-4" strokeWidth={1.8} aria-hidden="true" />
            </button>

            {/* Desktop collapse button */}
            <button
              type="button"
              onClick={toggleCollapsed}
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              className="hidden size-8 shrink-0 items-center justify-center rounded-[6px] text-muted transition-colors hover:bg-subtle hover:text-ink lg:flex"
            >
              {collapsed ? (
                <PanelLeftOpen className="size-4" strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <PanelLeftClose className="size-4" strokeWidth={1.75} aria-hidden="true" />
              )}
            </button>

            {/* Breadcrumbs */}
            <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-sm">
              {breadcrumbs.map((c, idx) => {
                const isLast = idx === breadcrumbs.length - 1;
                const hasMultiple = breadcrumbs.length > 1;
                // On mobile: hide the root crumb and the orphan chevron on the crumb after it
                const hideSpanOnMobile = idx === 0 && hasMultiple;
                const hideChevronOnMobile = idx === 1 && hasMultiple;
                return (
                  <span key={`${c.label}-${idx}`} className={`flex min-w-0 items-center gap-1.5 ${hideSpanOnMobile ? 'hidden sm:flex' : ''}`}>
                    {idx > 0 && (
                      <ChevronRight className={`size-3.5 shrink-0 text-muted/60 ${hideChevronOnMobile ? 'hidden sm:block' : ''}`} aria-hidden="true" />
                    )}
                    {c.to && !isLast ? (
                      <Link
                        to={c.to}
                        className="truncate text-muted transition-colors hover:text-ink"
                      >
                        {c.label}
                      </Link>
                    ) : (
                      <span
                        className={`truncate ${
                          isLast ? 'font-medium text-ink' : 'text-muted'
                        }`}
                      >
                        {c.label}
                      </span>
                    )}
                  </span>
                );
              })}
            </nav>
          </div>

          {/* Right Header Controls */}
          <div className="flex shrink-0 items-center gap-2.5">
            {headerRight}

            <div className="relative" ref={menuRef}>
              <button
                type="button"
                onClick={() => setMenuOpen((v) => !v)}
                aria-expanded={menuOpen}
                aria-haspopup="menu"
                className="flex items-center gap-2 rounded-[6px] border border-line bg-surface py-1 pl-1.5 pr-2 text-sm transition-colors hover:bg-subtle"
              >
                <span className="grid size-7 place-items-center rounded-full bg-brand-soft text-[11px] font-semibold text-brand-deep">
                  {initials}
                </span>
                <span className="hidden max-w-[140px] truncate text-[13px] font-medium text-ink sm:inline">
                  {user.name}
                </span>
                <ChevronDown className="size-3.5 text-muted" aria-hidden="true" />
              </button>

              {menuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 mt-1.5 w-60 rounded-[8px] border border-line bg-surface p-1.5 shadow-[0_8px_24px_rgb(38_52_43/0.09)]"
                >
                  <div className="border-b border-line px-2.5 pb-2 pt-1.5">
                    <div className="truncate text-sm font-medium text-ink">{user.name}</div>
                    <div className="truncate text-xs text-muted">{user.subtitle}</div>
                    {user.roleLabel && (
                      <span className="mt-1.5 inline-block rounded border border-brand/20 bg-brand-soft px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-brand-deep">
                        {user.roleLabel}
                      </span>
                    )}
                  </div>
                  <div className="pt-1">
                    {user.settingsTo && (
                      <Link
                        role="menuitem"
                        to={user.settingsTo}
                        onClick={() => setMenuOpen(false)}
                        className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-2 text-sm text-ink-soft transition-colors hover:bg-subtle hover:text-ink"
                      >
                        <Settings className="size-4 text-muted" strokeWidth={1.75} aria-hidden="true" />
                        {user.settingsLabel ?? 'Account settings'}
                      </Link>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        user.onLogout();
                      }}
                      className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-2 text-sm text-danger transition-colors hover:bg-danger-soft"
                    >
                      <LogOut className="size-4" strokeWidth={1.75} aria-hidden="true" />
                      Sign out
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        {banner && <div ref={bannerRef}>{banner}</div>}

        <main ref={mainRef} className="min-w-0 flex-1 bg-bg">
          {children}
        </main>
      </div>
    </div>
  );
}
