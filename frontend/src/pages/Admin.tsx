import { lazy, Suspense, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  BarChart3,
  Wallet,
  Bike,
  FileWarning,
  ClipboardCheck,
  LayoutDashboard,
  Package,
  Plus,
  Receipt,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Store,
  Tags,
  UsersRound,
  X,
} from 'lucide-react';
import { adminApi, errorMessage } from '../lib/api';
import { useAuth } from '../store/auth';
import { useAdminAuth } from '../store/admin';
import { AuthSplitLayout } from '../components/AuthSplitLayout';
import { DashboardShell, PageHeader, type Crumb, type NavGroup } from '../components/DashboardShell';
import { ResponsiveTable } from '../components/ResponsiveTable';
import { PasswordInput } from '../components/PasswordInput';
import { Badge, Button, EmptyState, ErrorNote, Spinner } from '../components/ui';
import { ALL_ALLERGENS, allergenLabel, CITIES, CUISINES, dateTime, inr, STATUS_LABEL } from '../lib/format';
import type { Diet, OrderStatus, PaymentMethod, PaymentStatus, Tracking } from '../lib/types';
import { TrackingStatusChip } from '../components/TrackingStatusChip';

// The full-control delivery map (maplibre + 3D street view) loads only when an admin opens an order.
const DeliveryMap = lazy(() => import('../components/DeliveryMap').then((m) => ({ default: m.DeliveryMap })));
import { METHOD_LABEL, PAYMENT_STATUS_LABEL, PAYMENT_STATUS_TONE } from '../lib/payments';

type AdminMe = { admin: { id: string; email: string | null; role: string } | null };

type OverviewData = {
  total_users: number;
  active_users: number;
  total_restaurants: number;
  active_restaurants: number;
  open_restaurants: number;
  closed_restaurants: number;
  total_dishes: number;
  active_dishes: number;
  total_orders: number;
  orders_today: number;
  active_orders: number;
  gross_order_value: number;
  average_order_value: number;
  order_status_distribution: Array<{ status: string; count: number }>;
  recent_activity: Array<{ id: string; admin_id: string; action: string; target_type: string; target_id: string | null; created_at: string }>;
  generated_at: string;
};

type AnalyticsData = {
  orders_over_time: Array<{ date: string; orders: number; value: number }>;
  order_status_distribution: Array<{ status: string; count: number }>;
  orders_by_city: Array<{ city: string; orders: number; value: number }>;
  restaurant_performance: Array<{ id: string; name: string; city: string; orders: number; value: number }>;
  popular_dishes: Array<{ id: string; name: string; quantity: number; value: number }>;
  average_order_value: number | null;
  days: number;
};

type AdminUser = {
  id: string;
  email: string | null;
  name: string | null;
  city: string | null;
  role: string;
  status: 'active' | 'suspended';
  diet: Diet;
  allergens: string[];
  budget: number | null;
  created_at: string;
};

type AdminRestaurant = {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  address: string | null;
  lat: number | null;
  lng: number | null;
  is_open: boolean;
  is_active: boolean;
  rating: number | null;
  open_hours: string | null;
  prep_minutes: number | null;
  price_band: number | null;
};

type AdminDish = {
  id: string;
  restaurant_id: string;
  restaurant: string;
  city: string;
  name: string;
  description: string;
  category: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number | null;
  allergens: string[] | null;
  price: number;
  is_active: boolean;
  prep_minutes: number | null;
  rating: number | null;
};

type AdminOrderSummary = {
  payment?: { method: PaymentMethod; status: PaymentStatus; simulated: boolean } | null;
  id: string;
  status: OrderStatus;
  total: number;
  created_at: string;
  city: string;
  restaurant_id: string;
  restaurant: string;
  customer_email: string | null;
  customer_name: string | null;
};

type AdminOrderDetail = {
  order: {
    id: string;
    status: OrderStatus;
    subtotal: number;
    delivery_fee: number;
    platform_fee: number;
    total: number;
    eta_minutes: number | null;
    city: string;
    delivery_address: string | null;
    created_at: string;
    updated_at: string;
    restaurant: { id: string; name: string; city: string; cuisine: string };
    customer: { id: string; name: string | null; email: string | null };
    items: Array<{ dish_id: string; name: string; quantity: number; unit_price: number; line_total: number; veg_type: string; allergens: string[] | null }>;
    events: Array<{ status: string; actor: string; note: string | null; at: string }>;
  };
};

const NEXT_ORDER_STATUS: Record<OrderStatus, OrderStatus[]> = {
  PLACED: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['PREPARING', 'CANCELLED'],
  PREPARING: ['OUT_FOR_DELIVERY'],
  OUT_FOR_DELIVERY: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
};

const statusTone = (status: string): 'success' | 'danger' | 'warning' =>
  status === 'DELIVERED' ? 'success' : status === 'CANCELLED' ? 'danger' : 'warning';

async function loadAdminRestaurants(): Promise<AdminRestaurant[]> {
  const pageSize = 100;
  const first = await adminApi<{ restaurants: AdminRestaurant[]; total_pages: number }>(`/api/admin/restaurants?page=1&page_size=${pageSize}`);
  const remaining = await Promise.all(
    Array.from({ length: Math.max(0, first.total_pages - 1) }, (_, index) =>
      adminApi<{ restaurants: AdminRestaurant[] }>(`/api/admin/restaurants?page=${index + 2}&page_size=${pageSize}`),
    ),
  );
  return [first, ...remaining].flatMap((page) => page.restaurants);
}

export function AdminLogin() {
  const token = useAdminAuth((s) => s.token);
  const setAdminToken = useAdminAuth((s) => s.setToken);
  const setCustomerToken = useAuth((s) => s.setToken);
  const qc = useQueryClient();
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
      const out = await adminApi<{ token: string; admin: { id: string; role: string } }>('/api/admin/auth/login', {
        method: 'POST',
        json: { email: email.trim(), password },
      });
      // Always clear any customer session before storing the administrator session.
      qc.clear();
      setCustomerToken(null);
      setAdminToken(out.token);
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
            Email address <span className="text-brand">*</span>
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
            Password <span className="text-brand">*</span>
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
        <Button type="submit" loading={loading} className="mt-1 h-11 w-full rounded-[6px] text-[0.9375rem]">
          Sign in to administration
        </Button>
      </form>
    </AuthSplitLayout>
  );
}

const ADMIN_NAV: NavGroup[] = [
  {
    label: 'Overview',
    items: [{ to: '/admin', end: true, label: 'Overview', icon: LayoutDashboard }],
  },
  {
    label: 'Management',
    items: [
      { to: '/admin/users', label: 'Users', icon: UsersRound },
      { to: '/admin/restaurants', label: 'Restaurants', icon: Store },
      { to: '/admin/dishes', label: 'Dishes & Menus', icon: Package },
      { to: '/admin/orders', label: 'Orders', icon: Receipt },
      { to: '/admin/payments', label: 'Payments (demo)', icon: Wallet },
      { to: '/admin/categories', label: 'Categories & Cuisines', icon: Tags },
    ],
  },
  {
    label: 'Monitoring',
    items: [
      { to: '/admin/live', label: 'Live deliveries', icon: Bike },
      { to: '/admin/guardrails', label: 'Guardrails', icon: ShieldAlert },
      { to: '/admin/flagged', label: 'Flagged descriptions', icon: FileWarning },
    ],
  },
  {
    label: 'Insights',
    items: [
      { to: '/admin/analytics', label: 'Analytics', icon: BarChart3 },
      { to: '/admin/evaluations', label: 'Evaluations', icon: ClipboardCheck },
    ],
  },
  {
    label: 'System',
    items: [
      { to: '/admin/activity', label: 'Activity Logs', icon: Activity },
      { to: '/admin/settings', label: 'Settings', icon: Settings },
    ],
  },
];

function adminBreadcrumbs(pathname: string): Crumb[] {
  const root: Crumb = { label: 'Administration', to: '/admin' };
  const map: Record<string, string> = {
    '/admin': 'Overview',
    '/admin/users': 'Users',
    '/admin/restaurants': 'Restaurants',
    '/admin/dishes': 'Dishes & Menus',
    '/admin/orders': 'Orders',
    '/admin/payments': 'Payments (demo)',
    '/admin/categories': 'Categories & Cuisines',
    '/admin/analytics': 'Analytics',
    '/admin/evaluations': 'Evaluations',
    '/admin/activity': 'Activity Logs',
    '/admin/live': 'Live deliveries',
    '/admin/guardrails': 'Guardrails',
    '/admin/flagged': 'Flagged descriptions',
    '/admin/settings': 'Settings',
  };
  const label = map[pathname];
  if (!label) return [root];
  return pathname === '/admin' ? [root, { label: 'Overview' }] : [root, { label }];
}

export function AdminLayout() {
  const loc = useLocation();
  const nav = useNavigate();
  const qc = useQueryClient();
  const setAdminToken = useAdminAuth((s) => s.setToken);
  const me = useQuery({
    queryKey: ['admin-me'],
    queryFn: () => adminApi<AdminMe>('/api/admin/auth/me'),
    staleTime: 60_000,
  });

  const logout = async () => {
    await adminApi('/api/admin/auth/logout', { method: 'POST' }).catch(() => undefined);
    setAdminToken(null);
    qc.clear();
    nav('/', { replace: true });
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

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#18221C]/40 p-4 backdrop-blur-[1px] max-sm:items-end max-sm:p-0" role="dialog" aria-modal="true" aria-label={title}>
      <div className="max-h-[90dvh] w-full max-w-xl overflow-y-auto overscroll-contain rounded-[8px] border border-line bg-surface p-5 shadow-xl max-sm:sheet-up max-sm:max-h-[92dvh] max-sm:rounded-b-none max-sm:rounded-t-2xl max-sm:pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:p-6">
        <div className="mb-4 flex items-center justify-between border-b border-line pb-3">
          <h2 className="text-base font-semibold text-ink">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-muted hover:bg-subtle hover:text-ink">
            <X className="size-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function StatCard({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="card p-4 sm:p-5">
      <div className="text-xs font-medium text-muted">{label}</div>
      <div className="mt-2 text-2xl font-semibold tabular-nums text-ink">{value}</div>
      {hint && <div className="mt-1 text-[11.5px] text-muted">{hint}</div>}
    </div>
  );
}

export function BarSeriesCard({ title, subtitle, items, formatValue, emptyText }: { title: string; subtitle?: string; items: Array<{ label: string; value: number; title: string }>; formatValue: (v: number) => string; emptyText: string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  const peak = items.length ? Math.max(...items.map((i) => i.value)) : 0;
  const chartHeight = 160;
  return (
    <div className="card p-5">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-ink">{title}</h2>
          {subtitle && <p className="mt-0.5 text-xs text-muted">{subtitle}</p>}
        </div>
        {items.length > 0 && <span className="text-xs font-medium tabular-nums text-muted">Peak: {formatValue(peak)}</span>}
      </div>
      {items.length > 0 ? (
        <div className="flex h-44 items-end gap-1.5 overflow-hidden border-b border-line pt-2" role="img" aria-label={title}>
          {items.map((d) => (
            <div key={d.label} className="group flex h-full min-w-0 flex-1 items-end" title={d.title} aria-label={d.title}>
              <div className="w-full rounded-t-[3px] bg-brand/85 transition-colors group-hover:bg-brand-deep" style={{ height: `${d.value > 0 ? Math.max(4, (d.value / max) * chartHeight) : 0}px` }} />
            </div>
          ))}
        </div>
      ) : (
        <p className="py-12 text-center text-sm text-muted">{emptyText}</p>
      )}
    </div>
  );
}

export function Pager({ page, totalPages, onPage }: { page: number; totalPages: number; onPage: (p: number) => void }) {
  if (totalPages <= 1) return null;
  return (
    <div className="mt-4 flex items-center justify-between text-xs text-muted">
      <span>Page {page} of {totalPages}</span>
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</Button>
        <Button size="sm" variant="secondary" disabled={page >= totalPages} onClick={() => onPage(page + 1)}>Next</Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 1. Overview
// ---------------------------------------------------------------------------

export function AdminDashboard() {
  const overview = useQuery({ queryKey: ['admin-overview'], queryFn: () => adminApi<OverviewData>('/api/admin/dashboard/overview') });
  const analytics = useQuery({ queryKey: ['admin-analytics', 30], queryFn: () => adminApi<AnalyticsData>('/api/admin/dashboard/analytics?days=30') });

  if (overview.isLoading) return <Spinner label="Loading platform overview…" />;
  if (overview.error) return <ErrorNote>{errorMessage(overview.error)}</ErrorNote>;
  const o = overview.data!;
  const totalStatus = Math.max(1, o.order_status_distribution.reduce((s, r) => s + r.count, 0));

  return (
    <div>
      <PageHeader
        eyebrow="Overview"
        title="Platform operations"
        description="Real-time metrics across customers, partner restaurants, menus, and orders from Turso."
        actions={<span className="text-xs text-muted">Updated {dateTime(o.generated_at)}</span>}
      />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Gross order value" value={inr(o.gross_order_value)} hint={`Order value, not revenue: all payments are demos (₹0 collected) · avg ${inr(o.average_order_value)}`} />
        <StatCard label="Total orders" value={o.total_orders.toLocaleString()} hint={`${o.orders_today.toLocaleString()} today · ${o.active_orders.toLocaleString()} active`} />
        <StatCard label="Customers" value={o.total_users.toLocaleString()} hint={`${o.active_users.toLocaleString()} active accounts`} />
        <StatCard label="Catalogue" value={`${o.total_restaurants.toLocaleString()} restaurants`} hint={`${o.active_restaurants} active · ${o.closed_restaurants} closed · ${o.open_restaurants} open · ${o.total_dishes.toLocaleString()} dishes (${o.active_dishes} active)`} />
      </div>

      {analytics.error && <div className="mt-4"><ErrorNote>{errorMessage(analytics.error)}</ErrorNote></div>}
      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <BarSeriesCard
          title="Order trends (30 days)"
          items={(analytics.data?.orders_over_time ?? []).map((d) => ({ label: d.date, value: d.orders, title: `${d.date}: ${d.orders} orders` }))}
          formatValue={(v) => `${v} orders`}
          emptyText="No orders in the last 30 days."
        />
        <BarSeriesCard
          title="Revenue trends (30 days)"
          items={(analytics.data?.orders_over_time ?? []).map((d) => ({ label: d.date, value: d.value, title: `${d.date}: ${inr(d.value)}` }))}
          formatValue={(v) => inr(v)}
          emptyText="No revenue in the last 30 days."
        />
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <section className="card p-5">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-base font-semibold text-ink">Order status distribution</h2>
            <Link to="/admin/orders" className="text-xs font-medium text-brand hover:underline">Manage orders</Link>
          </div>
          {o.order_status_distribution.length ? (
            <div className="space-y-3">
              {o.order_status_distribution.map((s) => {
                const pct = Math.round((s.count / totalStatus) * 100);
                return (
                  <div key={s.status}>
                    <div className="mb-1 flex items-center justify-between text-xs">
                      <span className="font-medium text-ink-soft">{STATUS_LABEL[s.status] ?? s.status}</span>
                      <span className="tabular-nums text-muted">{s.count} ({pct}%)</span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-subtle">
                      <div className="h-full rounded-full bg-brand" style={{ width: `${Math.max(2, pct)}%` }} />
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
            <h2 className="text-base font-semibold text-ink">Recent admin activity</h2>
            <Link to="/admin/activity" className="text-xs font-medium text-brand hover:underline">View all</Link>
          </div>
          {o.recent_activity.length ? (
            <div className="divide-y divide-line">
              {o.recent_activity.slice(0, 6).map((a) => (
                <div key={a.id} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm">
                  <div className="min-w-0 truncate">
                    <span className="font-medium text-ink">{a.action}</span>
                    <span className="ml-1.5 text-xs text-muted">{a.target_type}{a.target_id ? ` · ${a.target_id.slice(-8)}` : ''}</span>
                  </div>
                  <time className="shrink-0 text-xs text-muted">{dateTime(a.created_at)}</time>
                </div>
              ))}
            </div>
          ) : (
            <p className="py-8 text-center text-sm text-muted">No activity recorded yet.</p>
          )}
        </section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 2. Users (search, view details & order history, create, activate/deactivate)
// ---------------------------------------------------------------------------

export function AdminUsers() {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [dietFilter, setDietFilter] = useState('');
  const [page, setPage] = useState(1);
  const [showCreate, setShowCreate] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [form, setForm] = useState({ name: '', email: '', password: '', city: 'Bengaluru', diet: 'veg' as Diet, allergens: [] as string[], budget: '' });
  const [formErr, setFormErr] = useState('');
  const [editingUser, setEditingUser] = useState<AdminUser | null>(null);
  const [editErr, setEditErr] = useState('');

  const users = useQuery({
    queryKey: ['admin-users', search, statusFilter, dietFilter, page],
    queryFn: () => adminApi<{ users: AdminUser[]; total_pages: number; total: number }>(`/api/admin/users?page=${page}&page_size=25&search=${encodeURIComponent(search)}${statusFilter ? `&status=${statusFilter}` : ''}${dietFilter ? `&diet=${dietFilter}` : ''}`),
  });

  const detail = useQuery({
    queryKey: ['admin-user-detail', selectedId],
    queryFn: () => adminApi<{ user: AdminUser; orders: Array<{ id: string; status: string; total: number; restaurant: string; created_at: string }> }>(`/api/admin/users/${selectedId}`),
    enabled: Boolean(selectedId),
  });

  const create = useMutation({
    mutationFn: () => adminApi('/api/admin/users', {
      method: 'POST',
      json: { name: form.name.trim(), email: form.email.trim(), password: form.password, city: form.city, diet: form.diet, allergens: form.allergens, budget: form.budget ? Number(form.budget) : null },
    }),
    onSuccess: () => {
      setShowCreate(false);
      setForm({ name: '', email: '', password: '', city: 'Bengaluru', diet: 'veg', allergens: [], budget: '' });
      setFormErr('');
      void qc.invalidateQueries({ queryKey: ['admin-users'] });
      void qc.invalidateQueries({ queryKey: ['admin-overview'] });
    },
    onError: (e) => setFormErr(errorMessage(e)),
  });

  const updateUser = useMutation({
    mutationFn: (user: AdminUser) => adminApi(`/api/admin/users/${user.id}`, {
      method: 'PATCH',
      json: {
        name: user.name,
        city: user.city,
        diet: user.diet,
        allergens: user.allergens,
        budget: user.budget,
      },
    }),
    onSuccess: () => {
      setEditingUser(null);
      setEditErr('');
      void qc.invalidateQueries({ queryKey: ['admin-users'] });
      void qc.invalidateQueries({ queryKey: ['admin-user-detail', selectedId] });
    },
    onError: (e) => setEditErr(errorMessage(e)),
  });

  const toggleStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'active' | 'suspended' }) =>
      adminApi(`/api/admin/users/${id}/status`, { method: 'PATCH', json: { status, reason: status === 'suspended' ? 'Suspended by administrator' : 'Reactivated by administrator' } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin-users'] });
      void qc.invalidateQueries({ queryKey: ['admin-user-detail'] });
      void qc.invalidateQueries({ queryKey: ['admin-overview'] });
    },
  });

  const rows = users.data?.users ?? [];

  return (
    <div>
      <PageHeader
        eyebrow="Management"
        title="Users"
        description={`${users.data?.total ?? 0} registered customer accounts.`}
        actions={
          <Button size="sm" onClick={() => setShowCreate(true)}>
            <Plus className="size-4" /> Add user
          </Button>
        }
      />

      <div className="filter-bar mb-4 flex flex-wrap gap-2">
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
          <input className="input h-9 pl-9 text-sm" placeholder="Search name, email, ID…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        </div>
        <select className="input h-9 w-auto text-sm" value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}>
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="suspended">Suspended</option>
        </select>
        <select className="input h-9 w-auto text-sm" value={dietFilter} onChange={(e) => { setDietFilter(e.target.value); setPage(1); }} aria-label="Filter users by diet">
          <option value="">All diets</option>
          <option value="veg">Vegetarian</option>
          <option value="nonveg">Non-vegetarian</option>
          <option value="jain">Jain</option>
          <option value="eggetarian">Eggetarian</option>
        </select>
      </div>

      {users.isLoading ? <Spinner /> : users.error ? <ErrorNote>{errorMessage(users.error)}</ErrorNote> : rows.length === 0 ? (
        <div className="card"><EmptyState title="No users found" /></div>
      ) : (
        <>
          <ResponsiveTable>
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="border-b border-line bg-bg text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">
                <tr>
                  <th className="px-5 py-3">User</th>
                  <th className="px-4 py-3">City</th>
                  <th className="px-4 py-3">Diet</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Joined</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((u) => (
                  <tr key={u.id} className="hover:bg-bg/70">
                    <td className="px-5 py-3">
                      <div className="font-medium text-ink">{u.name || '—'}</div>
                      <div className="text-xs text-muted">{u.email ?? '—'}</div>
                    </td>
                    <td className="px-4 py-3 text-ink-soft">{u.city ?? '—'}</td>
                    <td className="px-4 py-3 capitalize text-ink-soft">{u.diet}</td>
                    <td className="px-4 py-3"><Badge tone={u.status === 'active' ? 'success' : 'danger'}>{u.status}</Badge></td>
                    <td className="px-4 py-3 text-xs text-muted">{dateTime(u.created_at)}</td>
                    <td className="px-5 py-3 text-right space-x-2">
                      <Button size="sm" variant="ghost" onClick={() => { setSelectedId(u.id); setEditingUser(null); }}>Details</Button>
                      <Button
                        size="sm"
                        variant={u.status === 'active' ? 'danger' : 'secondary'}
                        onClick={() => toggleStatus.mutate({ id: u.id, status: u.status === 'active' ? 'suspended' : 'active' })}
                      >
                        {u.status === 'active' ? 'Suspend' : 'Activate'}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ResponsiveTable>
          <Pager page={page} totalPages={users.data?.total_pages ?? 1} onPage={setPage} />
        </>
      )}

      {showCreate && (
        <Modal title="Add customer account" onClose={() => { setShowCreate(false); setFormErr(''); }}>
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
            <input className="input" required placeholder="Full name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <input className="input" type="email" required placeholder="Email address" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            <PasswordInput required minLength={8} placeholder="Password (min 8 chars)" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            <div className="grid grid-cols-2 gap-2 max-sm:grid-cols-1">
              <select className="input" aria-label="City" value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })}>
                {CITIES.map((c) => <option key={c}>{c}</option>)}
              </select>
              <select className="input" aria-label="Diet" value={form.diet} onChange={(e) => setForm({ ...form, diet: e.target.value as Diet })}>
                <option value="veg">Veg</option><option value="nonveg">Non-veg</option><option value="jain">Jain</option><option value="eggetarian">Eggetarian</option>
              </select>
            </div>
            <div>
              <div className="mb-1.5 text-xs font-medium text-muted">Allergens to avoid</div>
              <div className="flex flex-wrap gap-1.5">
                {ALL_ALLERGENS.map((a) => {
                  const selected = form.allergens.includes(a);
                  return <button type="button" key={a} aria-pressed={selected} onClick={() => setForm({ ...form, allergens: selected ? form.allergens.filter((x) => x !== a) : [...form.allergens, a] })} className={`rounded-full border px-2.5 py-1 text-xs max-sm:px-3 max-sm:py-2 ${selected ? 'border-danger bg-danger-soft text-danger' : 'border-line bg-surface text-ink-soft'}`}>{allergenLabel(a)}</button>;
                })}
              </div>
            </div>
            <input className="input" type="number" step={1} min={1} placeholder="Default budget ₹ (optional)" value={form.budget} onChange={(e) => setForm({ ...form, budget: e.target.value })} />
            {formErr && <ErrorNote>{formErr}</ErrorNote>}
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" onClick={() => setShowCreate(false)}>Cancel</Button>
              <Button type="submit" loading={create.isPending}>Create user</Button>
            </div>
          </form>
        </Modal>
      )}

      {selectedId && (
        <Modal title="Customer details" onClose={() => setSelectedId(null)}>
          {detail.isLoading ? <Spinner /> : detail.error ? <ErrorNote>{errorMessage(detail.error)}</ErrorNote> : (
            <div className="space-y-4 text-sm">
              {editingUser ? (
                <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); updateUser.mutate(editingUser); }}>
                  <input className="input" aria-label="Customer name" value={editingUser.name ?? ''} onChange={(e) => setEditingUser({ ...editingUser, name: e.target.value })} />
                  <div className="grid grid-cols-2 gap-2 max-sm:grid-cols-1">
                    <select className="input" aria-label="Customer city" value={editingUser.city ?? ''} onChange={(e) => setEditingUser({ ...editingUser, city: e.target.value || null })}>
                      <option value="">No city</option>
                      {CITIES.map((c) => <option key={c}>{c}</option>)}
                    </select>
                    <select className="input" aria-label="Customer diet" value={editingUser.diet} onChange={(e) => setEditingUser({ ...editingUser, diet: e.target.value as Diet })}>
                      <option value="veg">Vegetarian</option><option value="nonveg">Non-vegetarian</option><option value="jain">Jain</option><option value="eggetarian">Eggetarian</option>
                    </select>
                  </div>
                  <input className="input" type="number" step={1} min={1} aria-label="Per-order budget in rupees" placeholder="Budget (₹, optional)" value={editingUser.budget ?? ''} onChange={(e) => setEditingUser({ ...editingUser, budget: e.target.value ? Number(e.target.value) : null })} />
                  <div>
                    <div className="mb-1.5 text-xs font-medium text-muted">Allergens to avoid</div>
                    <div className="flex flex-wrap gap-1.5">
                      {ALL_ALLERGENS.map((a) => {
                        const selected = editingUser.allergens.includes(a);
                        return <button type="button" key={a} aria-pressed={selected} onClick={() => setEditingUser({ ...editingUser, allergens: selected ? editingUser.allergens.filter((x) => x !== a) : [...editingUser.allergens, a] })} className={`rounded-full border px-2.5 py-1 text-xs max-sm:px-3 max-sm:py-2 ${selected ? 'border-danger bg-danger-soft text-danger' : 'border-line bg-surface text-ink-soft'}`}>{allergenLabel(a)}</button>;
                      })}
                    </div>
                  </div>
                  {editErr && <ErrorNote>{editErr}</ErrorNote>}
                  <div className="flex justify-end gap-2">
                    <Button type="button" variant="secondary" onClick={() => { setEditingUser(null); setEditErr(''); }}>Cancel</Button>
                    <Button type="submit" loading={updateUser.isPending}>Save profile</Button>
                  </div>
                </form>
              ) : (
                <>
                  <dl className="divide-y divide-line">
                    <div className="flex justify-between py-2 max-sm:gap-4 max-sm:[&>dd]:min-w-0 max-sm:[&>dd]:text-right max-sm:[&>dd]:[overflow-wrap:anywhere]"><dt className="text-muted">Name</dt><dd className="font-medium">{detail.data?.user.name || '—'}</dd></div>
                    <div className="flex justify-between py-2 max-sm:gap-4 max-sm:[&>dd]:min-w-0 max-sm:[&>dd]:text-right max-sm:[&>dd]:[overflow-wrap:anywhere]"><dt className="text-muted">Email</dt><dd>{detail.data?.user.email || '—'}</dd></div>
                    <div className="flex justify-between py-2 max-sm:gap-4 max-sm:[&>dd]:min-w-0 max-sm:[&>dd]:text-right max-sm:[&>dd]:[overflow-wrap:anywhere]"><dt className="text-muted">City / Diet</dt><dd className="capitalize">{detail.data?.user.city || '—'} · {detail.data?.user.diet}</dd></div>
                    <div className="flex justify-between py-2 max-sm:gap-4 max-sm:[&>dd]:min-w-0 max-sm:[&>dd]:text-right max-sm:[&>dd]:[overflow-wrap:anywhere]"><dt className="text-muted">Budget</dt><dd>{detail.data?.user.budget == null ? 'No limit' : inr(detail.data.user.budget)}</dd></div>
                    <div className="flex justify-between py-2 max-sm:gap-4 max-sm:[&>dd]:min-w-0 max-sm:[&>dd]:text-right max-sm:[&>dd]:[overflow-wrap:anywhere]"><dt className="text-muted">Allergens</dt><dd>{detail.data?.user.allergens.length ? detail.data.user.allergens.join(', ') : 'None'}</dd></div>
                  </dl>
                  <Button size="sm" variant="secondary" onClick={() => { setEditingUser(detail.data!.user); setEditErr(''); }}>Edit permitted details</Button>
                </>
              )}
              <div>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">Order history ({detail.data?.orders.length ?? 0})</h3>
                {detail.data?.orders.length ? (
                  <div className="divide-y divide-line rounded-[6px] border border-line">
                    {detail.data.orders.map((o) => (
                      <div key={o.id} className="flex items-center justify-between px-3 py-2 text-xs max-sm:flex-wrap max-sm:gap-x-3 max-sm:gap-y-0.5">
                        <span>{o.restaurant} · <span className="font-mono text-muted">{o.id.slice(-8)}</span></span>
                        <span className="tabular-nums">{inr(o.total)} · {STATUS_LABEL[o.status] ?? o.status}</span>
                      </div>
                    ))}
                  </div>
                ) : <p className="text-xs text-muted">No orders yet.</p>}
              </div>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 3. Restaurants (filter, add, edit, open/close, active/inactive)
// ---------------------------------------------------------------------------

export function AdminRestaurants() {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [city, setCity] = useState('');
  const [cuisine, setCuisine] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Partial<AdminRestaurant> | null>(null);
  const [err, setErr] = useState('');

  const data = useQuery({
    queryKey: ['admin-restaurants', search, city, cuisine, status, page],
    queryFn: () => adminApi<{ restaurants: AdminRestaurant[]; total: number; total_pages: number }>(`/api/admin/restaurants?page=${page}&page_size=25&search=${encodeURIComponent(search)}${city ? `&city=${encodeURIComponent(city)}` : ''}${cuisine ? `&cuisine=${encodeURIComponent(cuisine)}` : ''}${status ? `&status=${status}` : ''}`),
  });

  const save = useMutation({
    mutationFn: (r: Partial<AdminRestaurant>) => {
      const payload = {
        name: (r.name ?? '').trim(),
        city: r.city ?? 'Bengaluru',
        cuisine: r.cuisine ?? 'South Indian',
        description: r.description ?? '',
        address: r.address ?? null,
        lat: r.lat ?? null,
        lng: r.lng ?? null,
        prep_minutes: r.prep_minutes ?? null,
        rating: r.rating ?? null,
        open_hours: r.open_hours || null,
        is_open: r.is_open ?? true,
        is_active: r.is_active ?? true,
        price_band: r.price_band ?? 2,
      };
      return r.id
        ? adminApi(`/api/admin/restaurants/${r.id}`, { method: 'PATCH', json: payload })
        : adminApi('/api/admin/restaurants', { method: 'POST', json: payload });
    },
    onSuccess: () => {
      setEditing(null);
      setErr('');
      void qc.invalidateQueries({ queryKey: ['admin-restaurants'] });
      void qc.invalidateQueries({ queryKey: ['admin-overview'] });
    },
    onError: (e) => setErr(errorMessage(e)),
  });

  const quickPatch = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Record<string, unknown> }) => adminApi(`/api/admin/restaurants/${id}`, { method: 'PATCH', json: patch }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin-restaurants'] });
      void qc.invalidateQueries({ queryKey: ['admin-overview'] });
    },
  });

  const rows = data.data?.restaurants ?? [];

  return (
    <div>
      <PageHeader
        eyebrow="Management"
        title="Restaurants"
        description={`${data.data?.total ?? 0} restaurants persisted in Turso.`}
        actions={
          <Button size="sm" onClick={() => { setErr(''); setEditing({ city: 'Bengaluru', cuisine: 'South Indian', open_hours: '10:00-23:00', is_open: true, is_active: true, price_band: 2, description: '' }); }}>
            <Plus className="size-4" /> Add restaurant
          </Button>
        }
      />

      <div className="filter-bar mb-4 flex flex-wrap gap-2">
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
          <input className="input h-9 pl-9 text-sm" placeholder="Search restaurants…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        </div>
        <select className="input h-9 w-auto text-sm" value={city} onChange={(e) => { setCity(e.target.value); setPage(1); }}>
          <option value="">All cities</option>
          {CITIES.map((c) => <option key={c}>{c}</option>)}
        </select>
        <select className="input h-9 w-auto text-sm" value={cuisine} onChange={(e) => { setCuisine(e.target.value); setPage(1); }}>
          <option value="">All cuisines</option>
          {CUISINES.map((c) => <option key={c}>{c}</option>)}
        </select>
        <select className="input h-9 w-auto text-sm" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="Filter restaurants by status">
          <option value="">All statuses</option>
          <option value="active">Active</option><option value="inactive">Inactive</option>
          <option value="open">Open</option><option value="closed">Closed</option>
        </select>
      </div>

      {data.isLoading ? <Spinner /> : data.error ? <ErrorNote>{errorMessage(data.error)}</ErrorNote> : rows.length === 0 ? (
        <div className="card"><EmptyState title="No restaurants found" /></div>
      ) : (
        <>
          <ResponsiveTable>
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="border-b border-line bg-bg text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">
                <tr>
                  <th className="px-5 py-3">Restaurant</th>
                  <th className="px-4 py-3">City / Cuisine</th>
                  <th className="px-4 py-3">Hours</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((r) => (
                  <tr key={r.id} className="hover:bg-bg/70">
                    <td className="px-5 py-3 font-medium text-ink">{r.name}</td>
                    <td className="px-4 py-3 text-muted">{r.city} · {r.cuisine}</td>
                    <td className="px-4 py-3 text-xs text-muted">{r.open_hours ?? '—'}</td>
                    <td className="px-4 py-3 space-x-1.5">
                      <Badge tone={r.is_open ? 'success' : 'neutral'}>{r.is_open ? 'Open' : 'Closed'}</Badge>
                      {!r.is_active && <Badge tone="danger">Inactive</Badge>}
                    </td>
                    <td className="px-5 py-3 text-right space-x-2">
                      <Button size="sm" variant="ghost" onClick={() => { setErr(''); setEditing(r); }}>Edit</Button>
                      <Button size="sm" variant="secondary" onClick={() => quickPatch.mutate({ id: r.id, patch: { is_open: !r.is_open } })}>
                        {r.is_open ? 'Close' : 'Open'}
                      </Button>
                      <Button size="sm" variant={r.is_active ? 'danger' : 'secondary'} onClick={() => quickPatch.mutate({ id: r.id, patch: { is_active: !r.is_active } })}>
                        {r.is_active ? 'Deactivate' : 'Activate'}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ResponsiveTable>
          <Pager page={page} totalPages={data.data?.total_pages ?? 1} onPage={setPage} />
        </>
      )}

      {editing && (
        <Modal title={editing.id ? 'Edit restaurant' : 'Add restaurant'} onClose={() => setEditing(null)}>
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(editing); }}>
            <input className="input" required placeholder="Restaurant name" value={editing.name ?? ''} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
            <div className="grid grid-cols-2 gap-2 max-sm:grid-cols-1">
              <select className="input" value={editing.city ?? 'Bengaluru'} onChange={(e) => setEditing({ ...editing, city: e.target.value })}>
                {CITIES.map((c) => <option key={c}>{c}</option>)}
              </select>
              <select className="input" value={editing.cuisine ?? 'South Indian'} onChange={(e) => setEditing({ ...editing, cuisine: e.target.value })}>
                {CUISINES.map((c) => <option key={c}>{c}</option>)}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2 max-sm:grid-cols-1">
              <input className="input" pattern="([01][0-9]|2[0-3]):[0-5][0-9]-([01][0-9]|2[0-3]):[0-5][0-9]" placeholder="Hours (e.g. 10:00-23:00)" aria-label="Operating hours" value={editing.open_hours ?? ''} onChange={(e) => setEditing({ ...editing, open_hours: e.target.value })} />
              <select className="input" value={editing.price_band ?? 2} onChange={(e) => setEditing({ ...editing, price_band: Number(e.target.value) })}>
                <option value={1}>Band 1 (Budget)</option><option value={2}>Band 2 (Mid)</option><option value={3}>Band 3 (Premium)</option><option value={4}>Band 4 (Fine)</option>
              </select>
            </div>
            <input className="input" placeholder="Street address" aria-label="Restaurant address" value={editing.address ?? ''} onChange={(e) => setEditing({ ...editing, address: e.target.value || null })} />
            <div className="grid grid-cols-2 gap-2 max-sm:grid-cols-1">
              <input className="input" type="number" step="any" min={-90} max={90} placeholder="Latitude" aria-label="Restaurant latitude" value={editing.lat ?? ''} onChange={(e) => setEditing({ ...editing, lat: e.target.value ? Number(e.target.value) : null })} />
              <input className="input" type="number" step="any" min={-180} max={180} placeholder="Longitude" aria-label="Restaurant longitude" value={editing.lng ?? ''} onChange={(e) => setEditing({ ...editing, lng: e.target.value ? Number(e.target.value) : null })} />
            </div>
            <div className="grid grid-cols-2 gap-2 max-sm:grid-cols-1">
              <input className="input" type="number" min={1} max={300} placeholder="Prep time (minutes)" aria-label="Preparation time in minutes" value={editing.prep_minutes ?? ''} onChange={(e) => setEditing({ ...editing, prep_minutes: e.target.value ? Number(e.target.value) : null })} />
              <input className="input" type="number" step="0.1" min={0} max={5} placeholder="Rating (optional)" aria-label="Restaurant rating" value={editing.rating ?? ''} onChange={(e) => setEditing({ ...editing, rating: e.target.value ? Number(e.target.value) : null })} />
            </div>
            <textarea className="input" rows={3} placeholder="Description" value={editing.description ?? ''} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
            <div className="flex gap-4 text-sm">
              <label className="flex items-center gap-2"><input type="checkbox" checked={editing.is_open ?? true} onChange={(e) => setEditing({ ...editing, is_open: e.target.checked })} /> Open now</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={editing.is_active ?? true} onChange={(e) => setEditing({ ...editing, is_active: e.target.checked })} /> Active</label>
            </div>
            {err && <ErrorNote>{err}</ErrorNote>}
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" onClick={() => setEditing(null)}>Cancel</Button>
              <Button type="submit" loading={save.isPending}>Save restaurant</Button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 4. Dishes & Menus (filter, add, edit, allergens, availability)
// ---------------------------------------------------------------------------

export function AdminDishes() {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [vegType, setVegType] = useState('');
  const [restaurantFilter, setRestaurantFilter] = useState('');
  const [cityFilter, setCityFilter] = useState('');
  const [dishStatus, setDishStatus] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Partial<AdminDish> | null>(null);
  const [err, setErr] = useState('');

  const restaurants = useQuery({
    queryKey: ['admin-restaurants-lookup'],
    queryFn: loadAdminRestaurants,
    staleTime: 60_000,
  });

  const data = useQuery({
    queryKey: ['admin-dishes', search, vegType, restaurantFilter, cityFilter, dishStatus, page],
    queryFn: () => adminApi<{ dishes: AdminDish[]; total: number; total_pages: number }>(`/api/admin/dishes?page=${page}&page_size=25&search=${encodeURIComponent(search)}${vegType ? `&veg_type=${vegType}` : ''}${restaurantFilter ? `&restaurant_id=${encodeURIComponent(restaurantFilter)}` : ''}${cityFilter ? `&city=${encodeURIComponent(cityFilter)}` : ''}${dishStatus ? `&status=${dishStatus}` : ''}`),
  });

  const save = useMutation({
    mutationFn: (d: Partial<AdminDish>) => {
      const payload = {
        restaurant_id: d.restaurant_id ?? restaurants.data?.[0]?.id ?? '',
        name: (d.name ?? '').trim(),
        description: d.description ?? '',
        category: d.category || 'Main Course',
        veg_type: d.veg_type ?? 'veg',
        jain_friendly: d.jain_friendly ?? false,
        spice_level: d.spice_level ?? null,
        allergens: d.allergens === undefined ? null : d.allergens,
        prep_minutes: d.prep_minutes ?? null,
        price: Number(d.price ?? 100),
        is_active: d.is_active ?? true,
      };
      return d.id
        ? adminApi(`/api/admin/dishes/${d.id}`, { method: 'PATCH', json: payload })
        : adminApi('/api/admin/dishes', { method: 'POST', json: payload });
    },
    onSuccess: () => {
      setEditing(null);
      setErr('');
      void qc.invalidateQueries({ queryKey: ['admin-dishes'] });
      void qc.invalidateQueries({ queryKey: ['admin-overview'] });
    },
    onError: (e) => setErr(errorMessage(e)),
  });

  const toggleActive = useMutation({
    mutationFn: ({ id, is_active }: { id: string; is_active: boolean }) => adminApi(`/api/admin/dishes/${id}`, { method: 'PATCH', json: { is_active } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['admin-dishes'] }),
  });

  const rows = data.data?.dishes ?? [];

  return (
    <div>
      <PageHeader
        eyebrow="Management"
        title="Dishes & Menus"
        description={`${data.data?.total ?? 0} menu items persisted in Turso.`}
        actions={
          <Button size="sm" disabled={restaurants.isLoading || !restaurants.data?.length} onClick={() => { setErr(''); setEditing({ restaurant_id: restaurants.data?.[0]?.id ?? '', category: 'Main Course', veg_type: 'veg', jain_friendly: false, spice_level: 2, allergens: null, price: 180, is_active: true }); }}>
            <Plus className="size-4" /> Add dish
          </Button>
        }
      />

      <div className="filter-bar mb-4 flex flex-wrap gap-2">
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
          <input className="input h-9 pl-9 text-sm" placeholder="Search dish or restaurant…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        </div>
        <select className="input h-9 w-auto text-sm" value={vegType} onChange={(e) => { setVegType(e.target.value); setPage(1); }}>
          <option value="">All diet types</option>
          <option value="veg">Veg</option><option value="egg">Egg</option><option value="nonveg">Non-veg</option>
        </select>
        <select className="input h-9 w-auto text-sm" value={cityFilter} onChange={(e) => { setCityFilter(e.target.value); setPage(1); }} aria-label="Filter dishes by city">
          <option value="">All cities</option>
          {CITIES.map((c) => <option key={c}>{c}</option>)}
        </select>
        <select className="input h-9 w-auto text-sm" value={restaurantFilter} onChange={(e) => { setRestaurantFilter(e.target.value); setPage(1); }} aria-label="Filter dishes by restaurant">
          <option value="">All restaurants</option>
          {restaurants.data?.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
        <select className="input h-9 w-auto text-sm" value={dishStatus} onChange={(e) => { setDishStatus(e.target.value); setPage(1); }} aria-label="Filter dishes by status">
          <option value="">All statuses</option><option value="active">Active</option><option value="inactive">Inactive</option>
        </select>
      </div>

      {data.isLoading ? <Spinner /> : data.error ? <ErrorNote>{errorMessage(data.error)}</ErrorNote> : rows.length === 0 ? (
        <div className="card"><EmptyState title="No dishes found" /></div>
      ) : (
        <>
          <ResponsiveTable>
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="border-b border-line bg-bg text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">
                <tr>
                  <th className="px-5 py-3">Dish & Restaurant</th>
                  <th className="px-4 py-3">Diet</th>
                  <th className="px-4 py-3">Allergens</th>
                  <th className="px-4 py-3">Price</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((d) => (
                  <tr key={d.id} className="hover:bg-bg/70">
                    <td className="px-5 py-3">
                      <div className="font-medium text-ink">{d.name}</div>
                      <div className="text-xs text-muted">{d.restaurant} · {d.category}</div>
                    </td>
                    <td className="px-4 py-3 text-xs capitalize text-ink-soft">{d.veg_type}{d.jain_friendly ? ' · Jain' : ''}</td>
                    <td className="px-4 py-3 text-xs text-muted">{d.allergens === null ? 'Unknown' : d.allergens.length ? d.allergens.join(', ') : 'None'}</td>
                    <td className="px-4 py-3 font-medium tabular-nums text-ink">{inr(d.price)}</td>
                    <td className="px-4 py-3"><Badge tone={d.is_active ? 'success' : 'neutral'}>{d.is_active ? 'Active' : 'Inactive'}</Badge></td>
                    <td className="px-5 py-3 text-right space-x-2">
                      <Button size="sm" variant="ghost" onClick={() => { setErr(''); setEditing(d); }}>Edit</Button>
                      <Button size="sm" variant="secondary" onClick={() => toggleActive.mutate({ id: d.id, is_active: !d.is_active })}>
                        {d.is_active ? 'Disable' : 'Enable'}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ResponsiveTable>
          <Pager page={page} totalPages={data.data?.total_pages ?? 1} onPage={setPage} />
        </>
      )}

      {editing && (
        <Modal title={editing.id ? 'Edit dish' : 'Add dish'} onClose={() => setEditing(null)}>
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(editing); }}>
            <select className="input" required value={editing.restaurant_id ?? ''} onChange={(e) => setEditing({ ...editing, restaurant_id: e.target.value })}>
              {restaurants.data?.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.city})</option>)}
            </select>
            <input className="input" required placeholder="Dish name" value={editing.name ?? ''} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
            <textarea className="input" rows={3} placeholder="Description (optional)" aria-label="Dish description" value={editing.description ?? ''} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
            <div className="grid grid-cols-2 gap-2 max-sm:grid-cols-1">
              <input className="input" type="number" min={1} required placeholder="Price (₹)" value={editing.price ?? ''} onChange={(e) => setEditing({ ...editing, price: Number(e.target.value) })} />
              <select className="input" value={editing.veg_type ?? 'veg'} onChange={(e) => { const veg_type = e.target.value as AdminDish['veg_type']; setEditing({ ...editing, veg_type, jain_friendly: veg_type === 'veg' && (editing.jain_friendly ?? false) }); }}>
                <option value="veg">Veg</option><option value="egg">Egg</option><option value="nonveg">Non-veg</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2 max-sm:grid-cols-1">
              <input className="input" placeholder="Category (e.g. Main Course)" value={editing.category ?? ''} onChange={(e) => setEditing({ ...editing, category: e.target.value })} />
              <input className="input" type="number" min={0} max={5} placeholder="Spice (0–5)" aria-label="Spice level" value={editing.spice_level ?? ''} onChange={(e) => setEditing({ ...editing, spice_level: e.target.value ? Number(e.target.value) : null })} />
            </div>
            <div>
              <div className="mb-1.5 text-xs font-medium text-muted">Allergens</div>
              <label className="mb-2 flex items-center gap-2 text-xs text-muted">
                <input type="checkbox" checked={editing.allergens === null} onChange={(e) => setEditing({ ...editing, allergens: e.target.checked ? null : [] })} />
                Allergen information is unknown
              </label>
              <div className="flex flex-wrap gap-1.5">
                {ALL_ALLERGENS.map((a) => {
                  const active = editing.allergens?.includes(a) ?? false;
                  return (
                    <button
                      type="button"
                      key={a}
                      disabled={editing.allergens === null}
                      onClick={() => setEditing({ ...editing, allergens: active ? (editing.allergens ?? []).filter((x) => x !== a) : [...(editing.allergens ?? []), a] })}
                      className={`rounded-full border px-2.5 py-1 text-xs disabled:cursor-not-allowed disabled:opacity-40 ${active ? 'border-danger bg-danger-soft text-danger' : 'border-line bg-surface text-ink-soft'}`}
                    >
                      {allergenLabel(a)}
                    </button>
                  );
                })}
              </div>
              <input className="input" type="number" min={1} max={300} placeholder="Preparation time (minutes)" aria-label="Preparation time in minutes" value={editing.prep_minutes ?? ''} onChange={(e) => setEditing({ ...editing, prep_minutes: e.target.value ? Number(e.target.value) : null })} />
            </div>
            <div className="flex gap-4 text-sm">
              <label className="flex items-center gap-2"><input type="checkbox" disabled={editing.veg_type !== 'veg'} checked={editing.jain_friendly ?? false} onChange={(e) => setEditing({ ...editing, jain_friendly: e.target.checked })} /> Jain-friendly</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={editing.is_active ?? true} onChange={(e) => setEditing({ ...editing, is_active: e.target.checked })} /> Active</label>
            </div>
            {err && <ErrorNote>{err}</ErrorNote>}
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" onClick={() => setEditing(null)}>Cancel</Button>
              <Button type="submit" loading={save.isPending}>Save dish</Button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 5. Orders (filter, detail modal, valid status transitions)
// ---------------------------------------------------------------------------

export function AdminOrders() {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [city, setCity] = useState('');
  const [restaurantId, setRestaurantId] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [payMethod, setPayMethod] = useState('');
  const [payStatus, setPayStatus] = useState('');
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');

  const restaurants = useQuery({
    queryKey: ['admin-restaurants-lookup'],
    queryFn: loadAdminRestaurants,
    staleTime: 60_000,
  });

  const data = useQuery({
    queryKey: ['admin-orders', search, status, city, restaurantId, dateFrom, dateTo, payMethod, payStatus, page],
    queryFn: () => adminApi<{ orders: AdminOrderSummary[]; total: number; total_pages: number }>(`/api/admin/orders?page=${page}&page_size=25&search=${encodeURIComponent(search)}${status ? `&status=${status}` : ''}${city ? `&city=${encodeURIComponent(city)}` : ''}${restaurantId ? `&restaurant_id=${encodeURIComponent(restaurantId)}` : ''}${dateFrom ? `&date_from=${dateFrom}` : ''}${dateTo ? `&date_to=${dateTo}` : ''}${payMethod ? `&payment_method=${payMethod}` : ''}${payStatus ? `&payment_status=${payStatus}` : ''}`),
    enabled: !dateFrom || !dateTo || dateFrom <= dateTo,
  });

  const detail = useQuery({
    queryKey: ['admin-order-detail', selectedId],
    queryFn: () => adminApi<AdminOrderDetail>(`/api/admin/orders/${selectedId}`),
    enabled: Boolean(selectedId),
  });

  const transition = useMutation({
    mutationFn: ({ id, nextStatus }: { id: string; nextStatus: OrderStatus }) =>
      adminApi(`/api/admin/orders/${id}/status`, { method: 'PATCH', json: { status: nextStatus, reason: nextStatus === 'CANCELLED' ? reason.trim() : undefined } }),
    onSuccess: () => {
      setErr('');
      setReason('');
      void qc.invalidateQueries({ queryKey: ['admin-orders'] });
      void qc.invalidateQueries({ queryKey: ['admin-order-detail'] });
      void qc.invalidateQueries({ queryKey: ['admin-overview'] });
    },
    onError: (e) => setErr(errorMessage(e)),
  });

  const rows = data.data?.orders ?? [];

  return (
    <div>
      <PageHeader eyebrow="Management" title="Orders" description={`${data.data?.total ?? 0} total platform orders.`} />

      <div className="filter-bar mb-4 flex flex-wrap gap-2">
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
          <input className="input h-9 pl-9 text-sm" placeholder="Search order, restaurant, email…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        </div>
        <select className="input h-9 w-auto text-sm" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All statuses</option>
          {(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'] as OrderStatus[]).map((s) => (
            <option key={s} value={s}>{STATUS_LABEL[s] ?? s}</option>
          ))}
        </select>
        <select className="input h-9 w-auto text-sm" value={city} onChange={(e) => { setCity(e.target.value); setPage(1); }} aria-label="Filter orders by city">
          <option value="">All cities</option>
          {CITIES.map((c) => <option key={c}>{c}</option>)}
        </select>
        <select className="input h-9 max-w-56 text-sm" value={restaurantId} onChange={(e) => { setRestaurantId(e.target.value); setPage(1); }} aria-label="Filter orders by restaurant">
          <option value="">All restaurants</option>
          {restaurants.data?.map((r) => <option key={r.id} value={r.id}>{r.name} · {r.city}</option>)}
        </select>
        <select className="input h-9 w-auto text-sm" value={payMethod} onChange={(e) => { setPayMethod(e.target.value); setPage(1); }} aria-label="Filter orders by payment method">
          <option value="">All payment methods</option>
          {(Object.keys(METHOD_LABEL) as PaymentMethod[]).map((m) => <option key={m} value={m}>{METHOD_LABEL[m]}</option>)}
        </select>
        <select className="input h-9 w-auto text-sm" value={payStatus} onChange={(e) => { setPayStatus(e.target.value); setPage(1); }} aria-label="Filter orders by payment status">
          <option value="">All payment statuses</option>
          {(Object.keys(PAYMENT_STATUS_LABEL) as PaymentStatus[]).map((s) => <option key={s} value={s}>{PAYMENT_STATUS_LABEL[s]}</option>)}
        </select>
        <label className="flex items-center gap-2 text-xs text-muted">From <input className="input h-9 text-sm" type="date" value={dateFrom} onChange={(e) => { setDateFrom(e.target.value); setPage(1); }} /></label>
        <label className="flex items-center gap-2 text-xs text-muted">To <input className="input h-9 text-sm" type="date" value={dateTo} onChange={(e) => { setDateTo(e.target.value); setPage(1); }} /></label>
      </div>

      {dateFrom && dateTo && dateFrom > dateTo ? <ErrorNote>The start date must be on or before the end date.</ErrorNote> : null}
      {data.isLoading ? <Spinner /> : data.error ? <ErrorNote>{errorMessage(data.error)}</ErrorNote> : rows.length === 0 ? (
        <div className="card"><EmptyState title="No orders found" /></div>
      ) : (
        <>
          <ResponsiveTable>
            <table className="w-full min-w-[740px] text-left text-sm">
              <thead className="border-b border-line bg-bg text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">
                <tr>
                  <th className="px-5 py-3">Order ID</th>
                  <th className="px-4 py-3">Restaurant & Customer</th>
                  <th className="px-4 py-3">Placed</th>
                  <th className="px-4 py-3 text-right">Total</th>
                  <th className="px-4 py-3">Payment (demo)</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-5 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((o) => (
                  <tr key={o.id} className="hover:bg-bg/70">
                    <td className="px-5 py-3 font-mono text-xs text-muted">{o.id.slice(-10)}</td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-ink">{o.restaurant}</div>
                      <div className="text-xs text-muted">{o.customer_email ?? '—'} · {o.city}</div>
                    </td>
                    <td className="px-4 py-3 text-xs text-muted">{dateTime(o.created_at)}</td>
                    <td className="px-4 py-3 text-right font-medium tabular-nums text-ink">{inr(o.total)}</td>
                    <td className="px-4 py-3 text-xs">
                      {o.payment ? (
                        <div className="space-y-1">
                          <div className="text-ink-soft">{METHOD_LABEL[o.payment.method]}</div>
                          <Badge tone={PAYMENT_STATUS_TONE[o.payment.status]}>{PAYMENT_STATUS_LABEL[o.payment.status]}</Badge>
                        </div>
                      ) : <span className="text-muted">None recorded</span>}
                    </td>
                    <td className="px-4 py-3"><Badge tone={statusTone(o.status)}>{STATUS_LABEL[o.status] ?? o.status}</Badge></td>
                    <td className="px-5 py-3 text-right">
                      <Button size="sm" variant="ghost" onClick={() => { setErr(''); setSelectedId(o.id); }}>Manage</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ResponsiveTable>
          <Pager page={page} totalPages={data.data?.total_pages ?? 1} onPage={setPage} />
        </>
      )}

      {selectedId && (
        <Modal title="Order details & status" onClose={() => setSelectedId(null)}>
          {detail.isLoading ? <Spinner /> : detail.error ? <ErrorNote>{errorMessage(detail.error)}</ErrorNote> : detail.data && (
            <div className="space-y-4 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-ink">{detail.data.order.restaurant.name}</div>
                  <div className="text-xs text-muted">{detail.data.order.customer.email ?? '—'} · {detail.data.order.city}</div>
                </div>
                <Badge tone={statusTone(detail.data.order.status)}>{STATUS_LABEL[detail.data.order.status]}</Badge>
              </div>
              <div className="grid gap-2 rounded-[6px] border border-line bg-bg p-3 text-xs sm:grid-cols-2">
                <div><span className="text-muted">Order ID </span><span className="font-mono">{detail.data.order.id}</span></div>
                <div><span className="text-muted">Placed </span>{dateTime(detail.data.order.created_at)}</div>
                <div><span className="text-muted">Delivery address </span>{detail.data.order.delivery_address ?? '—'}</div>
                <div><span className="text-muted">ETA at order </span>{detail.data.order.eta_minutes == null ? '—' : `${detail.data.order.eta_minutes} minutes`}</div>
              </div>
              {['ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'].includes(detail.data.order.status) && <AdminOrderMap orderId={detail.data.order.id} />}
              <div className="divide-y divide-line rounded-[6px] border border-line">
                {detail.data.order.items.map((i) => (
                  <div key={i.dish_id} className="flex justify-between px-3 py-2 text-xs">
                    <span>{i.quantity} × {i.name}</span>
                    <span className="tabular-nums font-medium">{inr(i.line_total)}</span>
                  </div>
                ))}
                <div className="space-y-1 bg-bg px-3 py-2 text-xs">
                  <div className="flex justify-between"><span>Subtotal</span><span className="tabular-nums">{inr(detail.data.order.subtotal)}</span></div>
                  <div className="flex justify-between"><span>Delivery fee</span><span className="tabular-nums">{inr(detail.data.order.delivery_fee)}</span></div>
                  <div className="flex justify-between"><span>Platform fee</span><span className="tabular-nums">{inr(detail.data.order.platform_fee)}</span></div>
                  <div className="flex justify-between border-t border-line pt-1 font-semibold"><span>Total</span><span className="tabular-nums">{inr(detail.data.order.total)}</span></div>
                </div>
              </div>
              {NEXT_ORDER_STATUS[detail.data.order.status].length > 0 && (
                <div className="space-y-2 border-t border-line pt-3">
                  <div className="text-xs font-semibold uppercase tracking-wider text-muted">Update status</div>
                  {NEXT_ORDER_STATUS[detail.data.order.status].includes('CANCELLED') && <input className="input h-9 text-xs" required minLength={3} maxLength={300} placeholder="Cancellation reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} />}
                  <div className="flex flex-wrap gap-2">
                    {NEXT_ORDER_STATUS[detail.data.order.status].map((next) => (
                      <Button key={next} size="sm" variant={next === 'CANCELLED' ? 'danger' : 'primary'} loading={transition.isPending} disabled={next === 'CANCELLED' && reason.trim().length < 3} onClick={() => transition.mutate({ id: detail.data!.order.id, nextStatus: next })}>
                        Mark {STATUS_LABEL[next] ?? next}
                      </Button>
                    ))}
                  </div>
                </div>
              )}
              {err && <ErrorNote>{err}</ErrorNote>}
              <div className="border-t border-line pt-3">
                <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">Timeline</div>
                <ul className="space-y-1.5 text-xs text-muted">
                  {detail.data.order.events.map((ev, idx) => (
                    <li key={idx} className="flex justify-between gap-2">
                      <span><strong className="text-ink-soft">{ev.status}</strong> ({ev.actor}){ev.note ? ` — ${ev.note}` : ''}</span>
                      <span className="shrink-0">{dateTime(ev.at)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 6. Categories & Cuisines
// ---------------------------------------------------------------------------

export function AdminCategories() {
  const data = useQuery({
    queryKey: ['admin-categories'],
    queryFn: () => adminApi<{ cuisines: Array<{ name: string; count: number }>; dish_categories: Array<{ name: string; count: number }>; dietary_categories: Array<{ name: string; count: number }> }>('/api/admin/categories'),
  });

  if (data.isLoading) return <Spinner />;
  if (data.error) return <ErrorNote>{errorMessage(data.error)}</ErrorNote>;

  const Section = ({ title, items }: { title: string; items: Array<{ name: string; count: number }> }) => (
    <section className="card overflow-hidden">
      <div className="border-b border-line px-5 py-3.5"><h2 className="text-sm font-semibold text-ink">{title}</h2></div>
      <table className="w-full text-left text-sm">
        <tbody className="divide-y divide-line">
          {items.map((x) => (
            <tr key={x.name}>
              <td className="px-5 py-2.5 capitalize text-ink">{x.name}</td>
              <td className="px-5 py-2.5 text-right tabular-nums text-muted">{x.count.toLocaleString()}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );

  return (
    <div>
      <PageHeader eyebrow="Management" title="Categories & Cuisines" description="Live catalogue breakdown by cuisine, dish category, and dietary classification." />
      <div className="grid gap-4 md:grid-cols-3">
        <Section title="Cuisines (restaurants)" items={data.data?.cuisines ?? []} />
        <Section title="Dish categories" items={data.data?.dish_categories ?? []} />
        <Section title="Dietary types (dishes)" items={data.data?.dietary_categories ?? []} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 7. Analytics
// ---------------------------------------------------------------------------

export function AdminAnalytics() {
  const [days, setDays] = useState(30);
  const analytics = useQuery({ queryKey: ['admin-analytics', days], queryFn: () => adminApi<AnalyticsData>(`/api/admin/dashboard/analytics?days=${days}`) });

  return (
    <div>
      <PageHeader
        eyebrow="Insights"
        title="Analytics"
        description="Real order volume, revenue, city distribution, and top performers from Turso."
        actions={
          <div className="flex gap-1 rounded-[6px] border border-line bg-surface p-1">
            {[7, 30, 90, 365].map((d) => (
              <button key={d} type="button" onClick={() => setDays(d)} className={`rounded-[4px] px-2.5 py-1 text-xs font-medium ${days === d ? 'bg-brand-soft text-brand-deep' : 'text-muted hover:bg-subtle'}`}>
                {d === 365 ? '1y' : `${d}d`}
              </button>
            ))}
          </div>
        }
      />

      {analytics.isLoading ? <Spinner /> : analytics.error ? <ErrorNote>{errorMessage(analytics.error)}</ErrorNote> : (
        <div className="space-y-6">
          <StatCard label="Average order value" value={analytics.data?.average_order_value == null ? '—' : inr(analytics.data.average_order_value)} hint={analytics.data?.average_order_value == null ? 'No non-cancelled orders in this range.' : `Non-cancelled orders · last ${days} days`} />
          <div className="grid gap-4 lg:grid-cols-2">
            <BarSeriesCard title="Orders over time" items={(analytics.data?.orders_over_time ?? []).map((d) => ({ label: d.date, value: d.orders, title: `${d.date}: ${d.orders} orders` }))} formatValue={(v) => `${v} orders`} emptyText="No orders in this range." />
            <BarSeriesCard title="Revenue over time" items={(analytics.data?.orders_over_time ?? []).map((d) => ({ label: d.date, value: d.value, title: `${d.date}: ${inr(d.value)}` }))} formatValue={(v) => inr(v)} emptyText="No revenue in this range." />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <BarSeriesCard title="Order status distribution" items={(analytics.data?.order_status_distribution ?? []).map((d) => ({ label: STATUS_LABEL[d.status] ?? d.status, value: d.count, title: `${STATUS_LABEL[d.status] ?? d.status}: ${d.count} orders` }))} formatValue={(v) => `${v} orders`} emptyText="No orders in this range." />
            <BarSeriesCard title="Orders by city" items={(analytics.data?.orders_by_city ?? []).map((d) => ({ label: d.city, value: d.orders, title: `${d.city}: ${d.orders} orders · ${inr(d.value)}` }))} formatValue={(v) => `${v} orders`} emptyText="No city-level order data in this range." />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <section className="card overflow-hidden">
              <div className="border-b border-line px-5 py-3.5"><h2 className="text-sm font-semibold text-ink">Top restaurants</h2></div>
              <table className="w-full text-left text-sm">
                <tbody className="divide-y divide-line">
                  {(analytics.data?.restaurant_performance ?? []).map((r) => (
                    <tr key={r.id}><td className="px-5 py-2.5 font-medium text-ink">{r.name} <span className="text-xs font-normal text-muted">· {r.city}</span></td><td className="px-5 py-2.5 text-right tabular-nums text-muted">{r.orders} · {inr(r.value)}</td></tr>
                  ))}
                  {!analytics.data?.restaurant_performance.length && <tr><td className="px-5 py-5 text-sm text-muted" colSpan={2}>No restaurant activity in this range.</td></tr>}
                </tbody>
              </table>
            </section>
            <section className="card overflow-hidden">
              <div className="border-b border-line px-5 py-3.5"><h2 className="text-sm font-semibold text-ink">Popular dishes</h2></div>
              <table className="w-full text-left text-sm">
                <tbody className="divide-y divide-line">
                  {(analytics.data?.popular_dishes ?? []).map((d) => (
                    <tr key={d.id}><td className="px-5 py-2.5 font-medium text-ink">{d.name}</td><td className="px-5 py-2.5 text-right tabular-nums text-muted">×{d.quantity} · {inr(d.value)}</td></tr>
                  ))}
                  {!analytics.data?.popular_dishes.length && <tr><td className="px-5 py-5 text-sm text-muted" colSpan={2}>No dish orders in this range.</td></tr>}
                </tbody>
              </table>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 8. Evaluations (reads real backend/eval-results/report.json)
// ---------------------------------------------------------------------------

export function AdminEvaluations() {
  const data = useQuery({
    queryKey: ['admin-evaluations'],
    queryFn: () => adminApi<{ source: string; report: { generated_at: string; model: string | null; metrics: Record<string, unknown> } }>('/api/admin/evaluations'),
  });

  if (data.isLoading) return <Spinner />;
  if (data.error) return <ErrorNote>{errorMessage(data.error)}</ErrorNote>;
  const m = data.data!.report.metrics as {
    executed?: number; passed?: number; task_success_rate?: number; constraint_violations?: number;
    avg_tool_calls_per_intent?: number; avg_latency_ms_per_turn?: number; input_tokens?: number; output_tokens?: number;
    estimated_cost_usd?: number | null; failed_intents?: Array<{ id: number; reasons: string[] }>;
  };

  return (
    <div>
      <PageHeader eyebrow="Insights" title="Evaluations" description={`Source: ${data.data!.source} · Model: ${data.data!.report.model ?? 'unknown'} · ${dateTime(data.data!.report.generated_at)}`} />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Task success rate" value={m.task_success_rate == null ? '—' : `${m.task_success_rate}%`} hint={m.passed == null || m.executed == null ? 'Pass totals unavailable' : `${m.passed} of ${m.executed} passed`} />
        <StatCard label="Constraint violations" value={m.constraint_violations == null ? '—' : String(m.constraint_violations)} hint="Allergen, diet, budget, confirmation" />
        <StatCard label="Avg tool calls / intent" value={m.avg_tool_calls_per_intent == null ? '—' : String(m.avg_tool_calls_per_intent)} hint={`Avg latency ${m.avg_latency_ms_per_turn == null ? '—' : `${m.avg_latency_ms_per_turn} ms`}`} />
        <StatCard label="Tokens (in / out)" value={`${m.input_tokens == null ? '—' : m.input_tokens.toLocaleString()} / ${m.output_tokens == null ? '—' : m.output_tokens.toLocaleString()}`} hint={m.estimated_cost_usd != null ? `Est. $${m.estimated_cost_usd}` : 'Cost unavailable'} />
      </div>
      <section className="card mt-6 overflow-hidden">
        <div className="border-b border-line px-5 py-3.5"><h2 className="text-sm font-semibold text-ink">Failed intents ({m.failed_intents?.length ?? '—'})</h2></div>
        {m.failed_intents?.length ? (
          <div className="divide-y divide-line">
            {m.failed_intents.map((f) => (
              <div key={f.id} className="px-5 py-3 text-sm"><span className="font-mono font-medium text-ink">#{f.id}</span> <span className="ml-2 text-muted">{f.reasons.join('; ')}</span></div>
            ))}
          </div>
        ) : <p className="p-6 text-sm text-muted">{m.failed_intents ? 'No failed intents in the latest report.' : 'Failure details are unavailable in this report.'}</p>}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 9. Activity Logs
// ---------------------------------------------------------------------------

export function AdminActivity() {
  const [page, setPage] = useState(1);
  const data = useQuery({
    queryKey: ['admin-activity', page],
    queryFn: () => adminApi<{ activity: Array<{ id: string; admin_id: string; action: string; target_type: string; target_id: string | null; reason: string | null; created_at: string }>; total_pages: number }>(`/api/admin/activity?page=${page}&page_size=25`),
  });

  if (data.isLoading) return <Spinner />;
  if (data.error) return <ErrorNote>{errorMessage(data.error)}</ErrorNote>;
  const rows = data.data?.activity ?? [];

  return (
    <div>
      <PageHeader eyebrow="System" title="Activity Logs" description="Auditable administrative actions recorded with actor ID, target, and timestamp." />
      {rows.length === 0 ? <div className="card"><EmptyState title="No activity logs yet" /></div> : (
        <>
          <div className="card divide-y divide-line">
            {rows.map((a) => (
              <div key={a.id} className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
                <div>
                  <div className="text-sm font-medium text-ink">{a.action}</div>
                  <div className="mt-0.5 text-xs text-muted">Actor <span className="font-mono">{a.admin_id.slice(-8)}</span> · {a.target_type}{a.target_id ? ` · ${a.target_id.slice(-10)}` : ''}{a.reason ? ` · ${a.reason}` : ''}</div>
                </div>
                <time className="text-xs text-muted">{dateTime(a.created_at)}</time>
              </div>
            ))}
          </div>
          <Pager page={page} totalPages={data.data?.total_pages ?? 1} onPage={setPage} />
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 10. Settings
// ---------------------------------------------------------------------------

export function AdminSettings() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const setAdminToken = useAdminAuth((s) => s.setToken);
  const me = useQuery({ queryKey: ['admin-me'], queryFn: () => adminApi<AdminMe>('/api/admin/auth/me') });

  const logout = async () => {
    await adminApi('/api/admin/auth/logout', { method: 'POST' }).catch(() => undefined);
    setAdminToken(null);
    qc.clear();
    nav('/', { replace: true });
  };

  return (
    <div>
      <PageHeader eyebrow="System" title="Settings" description="Current administrator session and role access details." />
      <section className="card max-w-2xl p-6">
        <h2 className="text-base font-semibold text-ink">Administrator account</h2>
        {me.isLoading ? <Spinner /> : me.error ? <ErrorNote>{errorMessage(me.error)}</ErrorNote> : (
          <dl className="mt-4 divide-y divide-line text-sm">
            <div className="flex justify-between py-3 max-sm:gap-4 max-sm:[&>dd]:min-w-0 max-sm:[&>dd]:text-right max-sm:[&>dd]:[overflow-wrap:anywhere]"><dt className="text-muted">Email</dt><dd className="font-medium text-ink">{me.data?.admin?.email ?? '—'}</dd></div>
            <div className="flex justify-between py-3 max-sm:gap-4 max-sm:[&>dd]:min-w-0 max-sm:[&>dd]:text-right max-sm:[&>dd]:[overflow-wrap:anywhere]"><dt className="text-muted">Role</dt><dd><Badge tone="brand">{me.data?.admin?.role ?? 'admin'}</Badge></dd></div>
            <div className="flex justify-between py-3 max-sm:gap-4 max-sm:[&>dd]:min-w-0 max-sm:[&>dd]:text-right max-sm:[&>dd]:[overflow-wrap:anywhere]"><dt className="text-muted">Account ID</dt><dd className="font-mono text-xs text-muted">{me.data?.admin?.id ?? '—'}</dd></div>
          </dl>
        )}
        <div className="mt-5 border-t border-line pt-4">
          <Button variant="danger" size="sm" onClick={() => void logout()}>Sign out of all admin sessions</Button>
        </div>
      </section>
    </div>
  );
}

/** The order's delivery map with every control (customers see only Follow rider, Free camera, Recenter). */
function AdminOrderMap({ orderId }: { orderId: string }) {
  const q = useQuery({
    queryKey: ['admin-order-tracking', orderId],
    queryFn: () => adminApi<{ tracking: Tracking }>(`/api/admin/orders/${orderId}/tracking`).then((r) => r.tracking),
    refetchInterval: (query) => (query.state.data && ['DELIVERED', 'CANCELLED'].includes(query.state.data.status) ? false : 3_000),
  });
  const t = q.data;
  return (
    <div className="relative h-80 overflow-hidden rounded-[6px] border border-line">
      {q.isLoading ? <Spinner /> : q.error ? <div className="p-3"><ErrorNote>{errorMessage(q.error)}</ErrorNote></div> : t && (t.route || t.destination) ? (
        <>
          <Suspense fallback={<Spinner />}><DeliveryMap tracking={t} admin /></Suspense>
          <TrackingStatusChip t={t} />
        </>
      ) : (
        <p className="grid h-full place-items-center p-4 text-center text-xs text-muted">{t?.notice ?? 'No map for this order.'}</p>
      )}
    </div>
  );
}
