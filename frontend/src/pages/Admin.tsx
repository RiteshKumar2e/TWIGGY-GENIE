import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  BarChart3,
  LayoutDashboard,
  Package,
  Receipt,
  Search,
  Settings,
  ShieldCheck,
  Store,
  UsersRound,
} from 'lucide-react';
import { adminApi, errorMessage } from '../lib/api';
import { useAdminAuth } from '../store/admin';
import { AuthSplitLayout } from '../components/AuthSplitLayout';
import { DashboardShell, PageHeader, type Crumb, type NavGroup } from '../components/DashboardShell';
import { PasswordInput } from '../components/PasswordInput';
import { Badge, Button, EmptyState, ErrorNote, Spinner } from '../components/ui';
import { inr, dateTime, STATUS_LABEL } from '../lib/format';

type AdminMe = { admin: { id: string; email: string | null; role: string } | null };

type Overview = {
  total_customers: number;
  total_restaurants: number;
  total_dishes: number;
  total_orders: number;
  orders_today: number;
  active_orders: number;
  delivered_orders: number;
  cancelled_orders: number;
  gross_order_value: number;
  average_order_value: number;
  generated_at: string;
};

type Analytics = {
  orders_over_time: Array<{ date: string; orders: number; value: number }>;
  order_status_distribution: Array<{ status: string; count: number }>;
  restaurant_order_distribution: Array<{ name: string; count: number }>;
};

const statusTone = (status: string): 'success' | 'danger' | 'warning' =>
  status === 'DELIVERED' ? 'success' : status === 'CANCELLED' ? 'danger' : 'warning';

export function AdminLogin() {
  const token = useAdminAuth((s) => s.token);
  const setToken = useAdminAuth((s) => s.setToken);
  const nav = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  if (token) return <Navigate to="/admin" replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError('Please enter your administrator email and password.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const out = await adminApi<{ token: string }>('/api/admin/auth/login', {
        method: 'POST',
        json: { email: email.trim(), password },
      });
      setToken(out.token);
      nav('/admin', { replace: true });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthSplitLayout
      imageSrc="/images/auth-admin.jpg"
      imageAlt="Stoneware plates, whole spices, and brass utensils on a dark olive plaster counter"
      visualEyebrow="Restricted access"
      visualHeadline="Quiet precision behind every order."
      visualCopy="Authorized Twiggy Genie operations and platform administration."
      formEyebrow="Internal portal"
      title="Administration"
      subtitle="Sign in with your administrator credentials to continue."
      metaNote={<span>Authorized personnel only</span>}
    >
      <form onSubmit={submit} className="space-y-5" noValidate>
        <div className="space-y-1.5">
          <label htmlFor="admin-email" className="block text-[13px] font-medium text-ink-soft">
            Email address
            <span className="ml-0.5 text-brand" aria-hidden="true">
              *
            </span>
          </label>
          <input
            id="admin-email"
            name="email"
            className="input h-11"
            type="email"
            autoComplete="username"
            inputMode="email"
            placeholder="admin@twiggygenie.com"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              if (error) setError('');
            }}
            required
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor="admin-password" className="block text-[13px] font-medium text-ink-soft">
            Password
            <span className="ml-0.5 text-brand" aria-hidden="true">
              *
            </span>
          </label>
          <PasswordInput
            id="admin-password"
            name="password"
            className="h-11"
            autoComplete="current-password"
            placeholder="Enter your password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (error) setError('');
            }}
            required
          />
        </div>

        {error && <ErrorNote>{error}</ErrorNote>}

        <Button
          type="submit"
          loading={loading}
          className="mt-1 h-11 w-full rounded-[6px] text-[0.9375rem] font-medium tracking-[0.005em]"
        >
          Sign in to administration
        </Button>
      </form>
    </AuthSplitLayout>
  );
}

const ADMIN_NAV: NavGroup[] = [
  {
    label: 'Overview',
    items: [{ to: '/admin', end: true, label: 'Dashboard', icon: LayoutDashboard }],
  },
  {
    label: 'Commerce',
    items: [
      { to: '/admin/orders', label: 'Orders', icon: Receipt },
      { to: '/admin/restaurants', label: 'Restaurants', icon: Store },
      { to: '/admin/dishes', label: 'Dishes & menus', icon: Package },
    ],
  },
  {
    label: 'Customers',
    items: [{ to: '/admin/users', label: 'Users', icon: UsersRound }],
  },
  {
    label: 'Insights',
    items: [{ to: '/admin/analytics', label: 'Analytics', icon: BarChart3 }],
  },
  {
    label: 'System',
    items: [
      { to: '/admin/activity', label: 'Activity logs', icon: Activity },
      { to: '/admin/settings', label: 'Settings', icon: Settings },
    ],
  },
];

function adminBreadcrumbs(pathname: string): Crumb[] {
  const root: Crumb = { label: 'Administration', to: '/admin' };
  const map: Record<string, string> = {
    '/admin': 'Dashboard',
    '/admin/orders': 'Orders',
    '/admin/restaurants': 'Restaurants',
    '/admin/dishes': 'Dishes & menus',
    '/admin/users': 'Users',
    '/admin/analytics': 'Analytics',
    '/admin/activity': 'Activity logs',
    '/admin/settings': 'Settings',
  };
  const label = map[pathname];
  if (!label) return [root];
  return pathname === '/admin' ? [root, { label: 'Dashboard' }] : [root, { label }];
}

export function RequireAdmin({ children }: { children: ReactNode }) {
  const token = useAdminAuth((s) => s.token);
  return token ? <>{children}</> : <Navigate to="/admin/login" replace />;
}

export function AdminLayout() {
  const loc = useLocation();
  const nav = useNavigate();
  const setToken = useAdminAuth((s) => s.setToken);
  const me = useQuery({
    queryKey: ['admin-me'],
    queryFn: () => adminApi<AdminMe>('/api/admin/auth/me'),
    staleTime: 60_000,
  });

  const logout = async () => {
    await adminApi('/api/admin/auth/logout', { method: 'POST' }).catch(() => undefined);
    setToken(null);
    nav('/admin/login', { replace: true });
  };

  const admin = me.data?.admin;
  const email = admin?.email ?? 'Authenticated administrator';
  const roleLabel = admin?.role ? admin.role.toUpperCase() : 'ADMIN';
  const displayName = admin?.email?.split('@')[0] || 'Administrator';

  const headerRight = (
    <span className="hidden items-center gap-1.5 rounded-[6px] border border-brand/25 bg-brand-soft px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-brand-deep sm:inline-flex">
      <ShieldCheck className="size-3.5" strokeWidth={1.9} aria-hidden="true" />
      {roleLabel}
    </span>
  );

  return (
    <DashboardShell
      storageKey="twiggy-admin-sidebar-collapsed"
      brandHref="/admin"
      brandSubtitle="Administration"
      navGroups={ADMIN_NAV}
      user={{
        name: displayName,
        subtitle: email,
        roleLabel,
        settingsTo: '/admin/settings',
        settingsLabel: 'Settings',
        onLogout: () => void logout(),
      }}
      breadcrumbs={adminBreadcrumbs(loc.pathname)}
      headerRight={headerRight}
    >
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
        <Outlet />
      </div>
    </DashboardShell>
  );
}

function StatCard({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="card p-4 sm:p-5">
      <div className="text-xs font-medium text-muted">{label}</div>
      <div className="mt-2 text-2xl font-semibold tabular-nums text-ink">{value}</div>
      {hint && <div className="mt-1 text-[11.5px] text-muted">{hint}</div>}
    </div>
  );
}

function BarSeriesCard({
  title,
  subtitle,
  items,
  formatValue,
  emptyText,
}: {
  title: string;
  subtitle?: string;
  items: Array<{ label: string; value: number; title: string }>;
  formatValue: (v: number) => string;
  emptyText: string;
}) {
  const max = Math.max(1, ...items.map((i) => i.value));
  const peak = items.length ? Math.max(...items.map((i) => i.value)) : 0;
  return (
    <div className="card p-5">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-ink">{title}</h2>
          {subtitle && <p className="mt-0.5 text-xs text-muted">{subtitle}</p>}
        </div>
        {items.length > 0 && (
          <span className="text-xs font-medium tabular-nums text-muted">
            Peak: {formatValue(peak)}
          </span>
        )}
      </div>
      {items.length > 0 ? (
        <div className="flex h-44 items-end gap-1.5 pt-2" aria-label={title}>
          {items.map((d) => (
            <div key={d.label} className="group flex h-full flex-1 flex-col justify-end" title={d.title}>
              <div
                className="w-full rounded-t-[3px] bg-brand/85 transition-colors group-hover:bg-brand-deep"
                style={{ height: `${Math.max(4, (d.value / max) * 100)}%` }}
              />
            </div>
          ))}
        </div>
      ) : (
        <p className="py-12 text-center text-sm text-muted">{emptyText}</p>
      )}
    </div>
  );
}

export function AdminDashboard() {
  const overview = useQuery({
    queryKey: ['admin-overview'],
    queryFn: () => adminApi<Overview>('/api/admin/dashboard/overview'),
  });
  const analytics = useQuery({
    queryKey: ['admin-analytics', 30],
    queryFn: () => adminApi<Analytics>('/api/admin/dashboard/analytics?days=30'),
  });

  if (overview.isLoading) return <Spinner label="Loading operational overview…" />;
  if (overview.error) return <ErrorNote>{errorMessage(overview.error)}</ErrorNote>;

  const o = overview.data!;
  const totalStatus = Math.max(
    1,
    analytics.data?.order_status_distribution.reduce((acc, s) => acc + s.count, 0) ?? 1,
  );

  return (
    <div>
      <PageHeader
        eyebrow="Operations"
        title="Dashboard"
        description="Live database metrics across customers, catalogue, and order operations."
        actions={
          <span className="text-xs text-muted">Updated {dateTime(o.generated_at)}</span>
        }
      />

      {/* Primary KPIs */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Gross order value" value={inr(o.gross_order_value)} hint={`Avg order ${inr(o.average_order_value)}`} />
        <StatCard label="Total orders" value={o.total_orders.toLocaleString()} hint={`${o.orders_today.toLocaleString()} placed today`} />
        <StatCard label="Active orders" value={o.active_orders.toLocaleString()} hint={`${o.delivered_orders.toLocaleString()} delivered · ${o.cancelled_orders.toLocaleString()} cancelled`} />
        <StatCard label="Registered customers" value={o.total_customers.toLocaleString()} hint={`${o.total_restaurants.toLocaleString()} restaurants · ${o.total_dishes.toLocaleString()} dishes`} />
      </div>

      {/* Charts */}
      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        {analytics.isLoading ? (
          <div className="card p-6 lg:col-span-2">
            <Spinner />
          </div>
        ) : (
          <>
            <BarSeriesCard
              title="Order trends (30 days)"
              subtitle="Daily orders placed"
              items={(analytics.data?.orders_over_time ?? []).map((d) => ({
                label: d.date,
                value: d.orders,
                title: `${d.date}: ${d.orders} orders`,
              }))}
              formatValue={(v) => `${v} orders`}
              emptyText="No orders recorded in the last 30 days."
            />
            <BarSeriesCard
              title="Revenue trends (30 days)"
              subtitle="Daily gross order value"
              items={(analytics.data?.orders_over_time ?? []).map((d) => ({
                label: d.date,
                value: d.value,
                title: `${d.date}: ${inr(d.value)}`,
              }))}
              formatValue={(v) => inr(v)}
              emptyText="No revenue recorded in the last 30 days."
            />
          </>
        )}
      </div>

      {/* Status Distribution & Popular Restaurants */}
      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <section className="card p-5">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-base font-semibold text-ink">Order status distribution</h2>
            <Link to="/admin/orders" className="text-xs font-medium text-brand hover:underline">
              Manage orders
            </Link>
          </div>
          {analytics.data?.order_status_distribution.length ? (
            <div className="space-y-3">
              {analytics.data.order_status_distribution.map((s) => {
                const pct = Math.round((s.count / totalStatus) * 100);
                return (
                  <div key={s.status}>
                    <div className="mb-1 flex items-center justify-between text-xs">
                      <span className="font-medium text-ink-soft">
                        {STATUS_LABEL[s.status] ?? s.status}
                      </span>
                      <span className="tabular-nums text-muted">
                        {s.count} ({pct}%)
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-subtle">
                      <div
                        className="h-full rounded-full bg-brand"
                        style={{ width: `${Math.max(2, pct)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="py-8 text-center text-sm text-muted">No order status data yet.</p>
          )}
        </section>

        <section className="card overflow-hidden">
          <div className="flex items-center justify-between border-b border-line px-5 py-4">
            <h2 className="text-base font-semibold text-ink">Popular restaurants</h2>
            <Link to="/admin/restaurants" className="text-xs font-medium text-brand hover:underline">
              View catalogue
            </Link>
          </div>
          {analytics.data?.restaurant_order_distribution.length ? (
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line bg-bg text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">
                <tr>
                  <th className="px-5 py-2.5">Restaurant</th>
                  <th className="px-5 py-2.5 text-right">Orders</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {analytics.data.restaurant_order_distribution.slice(0, 6).map((r) => (
                  <tr key={r.name}>
                    <td className="px-5 py-2.5 font-medium text-ink">{r.name}</td>
                    <td className="px-5 py-2.5 text-right tabular-nums text-muted">{r.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="py-8 text-center text-sm text-muted">No restaurant orders yet.</p>
          )}
        </section>
      </div>
    </div>
  );
}

export function AdminAnalytics() {
  const [days, setDays] = useState(30);
  const analytics = useQuery({
    queryKey: ['admin-analytics', days],
    queryFn: () => adminApi<Analytics>(`/api/admin/dashboard/analytics?days=${days}`),
  });

  const totals = useMemo(() => {
    const rows = analytics.data?.orders_over_time ?? [];
    return {
      orders: rows.reduce((s, r) => s + r.orders, 0),
      value: rows.reduce((s, r) => s + r.value, 0),
    };
  }, [analytics.data?.orders_over_time]);

  return (
    <div>
      <PageHeader
        eyebrow="Insights"
        title="Analytics"
        description="Real order volume, gross value, and restaurant demand aggregated from the database."
        actions={
          <div className="flex items-center gap-1 rounded-[6px] border border-line bg-surface p-1">
            {[7, 30, 90, 365].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDays(d)}
                className={`rounded-[4px] px-2.5 py-1 text-xs font-medium transition-colors ${
                  days === d
                    ? 'bg-brand-soft text-brand-deep'
                    : 'text-muted hover:bg-subtle hover:text-ink'
                }`}
              >
                {d === 365 ? '1y' : `${d}d`}
              </button>
            ))}
          </div>
        }
      />

      {analytics.isLoading ? (
        <Spinner />
      ) : analytics.error ? (
        <ErrorNote>{errorMessage(analytics.error)}</ErrorNote>
      ) : (
        <div className="space-y-6">
          <div className="grid gap-3 sm:grid-cols-2">
            <StatCard label={`Orders (${days} days)`} value={totals.orders.toLocaleString()} />
            <StatCard label={`Gross order value (${days} days)`} value={inr(totals.value)} />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <BarSeriesCard
              title="Orders over time"
              items={(analytics.data?.orders_over_time ?? []).map((d) => ({
                label: d.date,
                value: d.orders,
                title: `${d.date}: ${d.orders} orders`,
              }))}
              formatValue={(v) => `${v} orders`}
              emptyText="No orders in this date range."
            />
            <BarSeriesCard
              title="Revenue over time"
              items={(analytics.data?.orders_over_time ?? []).map((d) => ({
                label: d.date,
                value: d.value,
                title: `${d.date}: ${inr(d.value)}`,
              }))}
              formatValue={(v) => inr(v)}
              emptyText="No revenue in this date range."
            />
          </div>

          <section className="card overflow-hidden">
            <div className="border-b border-line px-5 py-4">
              <h2 className="text-base font-semibold text-ink">Top restaurants by orders</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[420px] text-left text-sm">
                <thead className="border-b border-line bg-bg text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">
                  <tr>
                    <th className="px-5 py-2.5">Rank</th>
                    <th className="px-4 py-2.5">Restaurant</th>
                    <th className="px-5 py-2.5 text-right">Orders</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {(analytics.data?.restaurant_order_distribution ?? []).map((r, i) => (
                    <tr key={r.name}>
                      <td className="px-5 py-3 text-xs tabular-nums text-muted">#{i + 1}</td>
                      <td className="px-4 py-3 font-medium text-ink">{r.name}</td>
                      <td className="px-5 py-3 text-right tabular-nums text-ink">{r.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function AdminTableShell({
  eyebrow,
  title,
  description,
  loading,
  error,
  search,
  onSearch,
  searchPlaceholder,
  headers,
  empty,
  children,
}: {
  eyebrow: string;
  title: string;
  description: string;
  loading: boolean;
  error: string;
  search?: string;
  onSearch?: (v: string) => void;
  searchPlaceholder?: string;
  headers: string[];
  empty?: boolean;
  children: ReactNode;
}) {
  return (
    <div>
      <PageHeader
        eyebrow={eyebrow}
        title={title}
        description={description}
        actions={
          onSearch ? (
            <div className="relative w-full sm:w-64">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted"
                aria-hidden="true"
              />
              <input
                type="search"
                className="input h-9 pl-9 text-sm"
                placeholder={searchPlaceholder ?? `Search ${title.toLowerCase()}…`}
                value={search ?? ''}
                onChange={(e) => onSearch(e.target.value)}
                aria-label={`Search ${title.toLowerCase()}`}
              />
            </div>
          ) : undefined
        }
      />

      {error ? (
        <ErrorNote>{error}</ErrorNote>
      ) : loading ? (
        <Spinner />
      ) : empty ? (
        <div className="card">
          <EmptyState title={`No ${title.toLowerCase()} found`}>
            Try adjusting your search query.
          </EmptyState>
        </div>
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] text-left text-sm">
              <thead className="border-b border-line bg-bg text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">
                <tr>
                  {headers.map((h) => (
                    <th key={h} className="px-4 py-3 first:pl-5 last:pr-5">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">{children}</tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

export function AdminUsers() {
  const [search, setSearch] = useState('');
  const users = useQuery({
    queryKey: ['admin-users', search],
    queryFn: () =>
      adminApi<{
        users: Array<{
          id: string;
          email: string | null;
          name: string | null;
          status: string;
          diet: string;
          created_at: string;
        }>;
      }>(`/api/admin/users?search=${encodeURIComponent(search)}`),
  });

  const rows = users.data?.users ?? [];

  return (
    <AdminTableShell
      eyebrow="Customers"
      title="Users"
      description="Registered customer accounts, dietary profiles, and account status."
      loading={users.isLoading}
      error={users.error ? errorMessage(users.error) : ''}
      search={search}
      onSearch={setSearch}
      searchPlaceholder="Search email or ID…"
      headers={['Customer ID', 'Name & email', 'Diet', 'Status', 'Joined']}
      empty={rows.length === 0}
    >
      {rows.map((u) => (
        <tr key={u.id} className="transition-colors hover:bg-bg/70">
          <td className="px-5 py-3 font-mono text-xs text-muted">{u.id.slice(-10)}</td>
          <td className="px-4 py-3">
            <div className="font-medium text-ink">{u.name || '—'}</div>
            <div className="text-xs text-muted">{u.email ?? '—'}</div>
          </td>
          <td className="px-4 py-3 capitalize text-ink-soft">{u.diet}</td>
          <td className="px-4 py-3">
            <Badge tone={u.status === 'active' ? 'success' : 'danger'}>{u.status}</Badge>
          </td>
          <td className="px-5 py-3 text-xs text-muted">{dateTime(u.created_at)}</td>
        </tr>
      ))}
    </AdminTableShell>
  );
}

export function AdminRestaurants() {
  const [search, setSearch] = useState('');
  const data = useQuery({
    queryKey: ['admin-restaurants', search],
    queryFn: () =>
      adminApi<{
        restaurants: Array<{
          id: string;
          name: string;
          city: string;
          cuisine: string;
          is_open: boolean;
          rating: number | null;
        }>;
      }>(`/api/admin/restaurants?search=${encodeURIComponent(search)}`),
  });

  const rows = data.data?.restaurants ?? [];

  return (
    <AdminTableShell
      eyebrow="Commerce"
      title="Restaurants"
      description="Partner restaurants across supported cities, cuisines, and live availability."
      loading={data.isLoading}
      error={data.error ? errorMessage(data.error) : ''}
      search={search}
      onSearch={setSearch}
      headers={['Restaurant', 'City', 'Cuisine', 'Rating', 'Availability']}
      empty={rows.length === 0}
    >
      {rows.map((r) => (
        <tr key={r.id} className="transition-colors hover:bg-bg/70">
          <td className="px-5 py-3 font-medium text-ink">{r.name}</td>
          <td className="px-4 py-3 text-ink-soft">{r.city}</td>
          <td className="px-4 py-3 text-muted">{r.cuisine}</td>
          <td className="px-4 py-3 tabular-nums text-ink">{r.rating ?? '—'}</td>
          <td className="px-5 py-3">
            <Badge tone={r.is_open ? 'success' : 'neutral'}>
              {r.is_open ? 'Open' : 'Closed'}
            </Badge>
          </td>
        </tr>
      ))}
    </AdminTableShell>
  );
}

export function AdminDishes() {
  const [search, setSearch] = useState('');
  const data = useQuery({
    queryKey: ['admin-dishes', search],
    queryFn: () =>
      adminApi<{
        dishes: Array<{
          id: string;
          name: string;
          veg_type: string;
          price: number;
          jain_friendly: boolean;
          allergens: string[] | null;
        }>;
      }>(`/api/admin/dishes?search=${encodeURIComponent(search)}`),
  });

  const rows = data.data?.dishes ?? [];

  return (
    <AdminTableShell
      eyebrow="Commerce"
      title="Dishes & menus"
      description="Menu catalogue items with dietary classifications, allergens, and pricing."
      loading={data.isLoading}
      error={data.error ? errorMessage(data.error) : ''}
      search={search}
      onSearch={setSearch}
      headers={['Dish ID', 'Dish name', 'Diet', 'Allergens', 'Price']}
      empty={rows.length === 0}
    >
      {rows.map((d) => (
        <tr key={d.id} className="transition-colors hover:bg-bg/70">
          <td className="px-5 py-3 font-mono text-xs text-muted">{d.id.slice(-10)}</td>
          <td className="px-4 py-3 font-medium text-ink">{d.name}</td>
          <td className="px-4 py-3 text-xs text-ink-soft">
            <span className="capitalize">{d.veg_type}</span>
            {d.jain_friendly ? ' · Jain-friendly' : ''}
          </td>
          <td className="px-4 py-3 text-xs text-muted">
            {d.allergens && d.allergens.length > 0 ? d.allergens.join(', ') : 'None listed'}
          </td>
          <td className="px-5 py-3 font-medium tabular-nums text-ink">{inr(d.price)}</td>
        </tr>
      ))}
    </AdminTableShell>
  );
}

export function AdminOrders() {
  const [search, setSearch] = useState('');
  const data = useQuery({
    queryKey: ['admin-orders'],
    queryFn: () =>
      adminApi<{
        orders: Array<{
          id: string;
          status: string;
          total: number;
          created_at: string;
          restaurant: string;
          customer_email: string | null;
        }>;
      }>('/api/admin/orders?page_size=50'),
  });

  const filtered = useMemo(() => {
    const list = data.data?.orders ?? [];
    if (!search.trim()) return list;
    const q = search.trim().toLowerCase();
    return list.filter(
      (o) =>
        o.id.toLowerCase().includes(q) ||
        o.restaurant.toLowerCase().includes(q) ||
        (o.customer_email ?? '').toLowerCase().includes(q),
    );
  }, [data.data?.orders, search]);

  return (
    <AdminTableShell
      eyebrow="Commerce"
      title="Orders"
      description="Platform order stream across all restaurants and customer accounts."
      loading={data.isLoading}
      error={data.error ? errorMessage(data.error) : ''}
      search={search}
      onSearch={setSearch}
      searchPlaceholder="Search order, restaurant, email…"
      headers={['Order ID', 'Restaurant & customer', 'Placed', 'Total', 'Status']}
      empty={filtered.length === 0}
    >
      {filtered.map((o) => (
        <tr key={o.id} className="transition-colors hover:bg-bg/70">
          <td className="px-5 py-3 font-mono text-xs text-muted">{o.id.slice(-10)}</td>
          <td className="px-4 py-3">
            <div className="font-medium text-ink">{o.restaurant}</div>
            <div className="text-xs text-muted">{o.customer_email ?? 'Evaluation customer'}</div>
          </td>
          <td className="px-4 py-3 text-xs text-muted">{dateTime(o.created_at)}</td>
          <td className="px-4 py-3 font-medium tabular-nums text-ink">{inr(o.total)}</td>
          <td className="px-5 py-3">
            <Badge tone={statusTone(o.status)}>{STATUS_LABEL[o.status] ?? o.status}</Badge>
          </td>
        </tr>
      ))}
    </AdminTableShell>
  );
}

export function AdminActivity() {
  const data = useQuery({
    queryKey: ['admin-activity'],
    queryFn: () =>
      adminApi<{
        activity: Array<{
          id: string;
          admin_id: string;
          action: string;
          target_type: string;
          target_id: string | null;
          reason: string | null;
          created_at: string;
        }>;
      }>('/api/admin/activity'),
  });

  if (data.isLoading) return <Spinner />;
  if (data.error) return <ErrorNote>{errorMessage(data.error)}</ErrorNote>;

  const rows = data.data?.activity ?? [];

  return (
    <div>
      <PageHeader
        eyebrow="System"
        title="Activity logs"
        description="Auditable administrative actions recorded with actor ID, target, and timestamp."
      />
      {rows.length === 0 ? (
        <div className="card">
          <EmptyState title="No administrative actions yet">
            Audit entries appear here whenever administrators modify users, restaurants, dishes,
            or orders.
          </EmptyState>
        </div>
      ) : (
        <div className="card divide-y divide-line">
          {rows.map((a) => (
            <div key={a.id} className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
              <div className="min-w-0">
                <div className="text-sm font-medium text-ink">{a.action}</div>
                <div className="mt-0.5 text-xs text-muted">
                  Actor <span className="font-mono">{a.admin_id.slice(-8)}</span> · {a.target_type}
                  {a.target_id ? ` · ${a.target_id.slice(-10)}` : ''}
                  {a.reason ? ` · ${a.reason}` : ''}
                </div>
              </div>
              <time className="shrink-0 text-xs text-muted">{dateTime(a.created_at)}</time>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function AdminSettings() {
  const nav = useNavigate();
  const setToken = useAdminAuth((s) => s.setToken);
  const me = useQuery({
    queryKey: ['admin-me'],
    queryFn: () => adminApi<AdminMe>('/api/admin/auth/me'),
  });

  const logout = async () => {
    await adminApi('/api/admin/auth/logout', { method: 'POST' }).catch(() => undefined);
    setToken(null);
    nav('/admin/login', { replace: true });
  };

  return (
    <div>
      <PageHeader
        eyebrow="System"
        title="Settings"
        description="Current administrator session and platform access details."
      />

      <div className="grid max-w-3xl gap-6">
        <section className="card p-5 sm:p-6">
          <h2 className="text-base font-semibold text-ink">Administrator identity</h2>
          {me.isLoading ? (
            <Spinner />
          ) : me.error ? (
            <ErrorNote>{errorMessage(me.error)}</ErrorNote>
          ) : (
            <dl className="mt-4 divide-y divide-line text-sm">
              <div className="flex items-center justify-between gap-4 py-3">
                <dt className="text-muted">Email</dt>
                <dd className="font-medium text-ink">{me.data?.admin?.email ?? '—'}</dd>
              </div>
              <div className="flex items-center justify-between gap-4 py-3">
                <dt className="text-muted">Role</dt>
                <dd>
                  <Badge tone="brand">{me.data?.admin?.role ?? 'admin'}</Badge>
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4 py-3">
                <dt className="text-muted">Account ID</dt>
                <dd className="font-mono text-xs text-muted">{me.data?.admin?.id ?? '—'}</dd>
              </div>
            </dl>
          )}
          <div className="mt-5 border-t border-line pt-4">
            <Button variant="danger" size="sm" onClick={() => void logout()}>
              Sign out of all admin sessions
            </Button>
          </div>
        </section>

        <section className="card p-5 sm:p-6">
          <h2 className="text-base font-semibold text-ink">Platform configuration</h2>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            Commerce rules (delivery fee, platform fee, high-value confirmation threshold, ETA
            parameters, rate limits, and simulator intervals) are managed via validated backend
            environment variables to keep runtime behaviour reproducible and auditable.
          </p>
        </section>
      </div>
    </div>
  );
}
