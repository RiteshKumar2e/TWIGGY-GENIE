import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Activity, LayoutDashboard, LogOut, Package, Receipt, Store, UsersRound, Menu as MenuIcon, X } from 'lucide-react';
import { adminApi, errorMessage } from '../lib/api';
import { useAdminAuth } from '../store/admin';
import { Logo } from '../brand/Logo';
import { AuthSplitLayout } from '../components/AuthSplitLayout';
import { PasswordInput } from '../components/PasswordInput';
import { Badge, Button, ErrorNote, Spinner } from '../components/ui';
import { inr, dateTime } from '../lib/format';

type Overview = {
  total_customers: number; total_restaurants: number; total_dishes: number; total_orders: number;
  orders_today: number; active_orders: number; delivered_orders: number; cancelled_orders: number;
  gross_order_value: number; average_order_value: number; generated_at: string;
};
type Analytics = { orders_over_time: Array<{ date: string; orders: number; value: number }>; order_status_distribution: Array<{ status: string; count: number }>; restaurant_order_distribution: Array<{ name: string; count: number }> };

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

const NAV = [
  { to: '/admin', end: true, label: 'Dashboard', icon: LayoutDashboard },
  { to: '/admin/orders', label: 'Orders', icon: Receipt },
  { to: '/admin/restaurants', label: 'Restaurants', icon: Store },
  { to: '/admin/dishes', label: 'Dishes', icon: Package },
  { to: '/admin/users', label: 'Users', icon: UsersRound },
  { to: '/admin/activity', label: 'Activity', icon: Activity },
];

export function RequireAdmin({ children }: { children: ReactNode }) {
  const token = useAdminAuth((s) => s.token);
  return token ? <>{children}</> : <Navigate to="/admin/login" replace />;
}

export function AdminLayout() {
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  const nav = useNavigate();
  const setToken = useAdminAuth((s) => s.setToken);
  const logout = async () => {
    await adminApi('/api/admin/auth/logout', { method: 'POST' }).catch(() => undefined);
    setToken(null);
    nav('/admin/login', { replace: true });
  };
  return (
    <div className="min-h-dvh bg-bg md:flex">
      {open && <button className="fixed inset-0 z-40 bg-ink/20 md:hidden" aria-label="Close menu" onClick={() => setOpen(false)} />}
      <aside className={`fixed inset-y-0 left-0 z-50 w-64 border-r border-line bg-surface transition-transform md:sticky md:top-0 md:h-dvh md:translate-x-0 ${open ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="flex h-16 items-center justify-between px-5">
          <Link to="/admin" aria-label="Administration home"><Logo height={28} /></Link>
          <button className="p-1 text-muted md:hidden" onClick={() => setOpen(false)}><X className="size-5" /></button>
        </div>
        <nav className="space-y-1 px-3 py-3" aria-label="Admin">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} onClick={() => setOpen(false)} className={({ isActive }) => `flex items-center gap-3 rounded-md px-3 py-2 text-sm ${isActive ? 'bg-brand-soft font-medium text-brand-deep' : 'text-muted hover:bg-subtle hover:text-ink'}`}>
              <n.icon className="size-4" />{n.label}
            </NavLink>
          ))}
        </nav>
        <div className="absolute bottom-0 left-0 right-0 border-t border-line p-3">
          <button onClick={() => void logout()} className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm text-muted hover:bg-subtle hover:text-ink"><LogOut className="size-4" />Sign out</button>
        </div>
      </aside>
      <main className="min-w-0 flex-1">
        <header className="sticky top-0 z-30 flex h-16 items-center border-b border-line bg-surface/95 px-4 md:px-7">
          <button className="mr-3 p-1 md:hidden" onClick={() => setOpen(true)} aria-label="Open menu"><MenuIcon className="size-5" /></button>
          <div className="text-sm text-muted">{loc.pathname === '/admin' ? 'Overview' : loc.pathname.split('/').filter(Boolean).at(-1)}</div>
        </header>
        <div className="mx-auto max-w-7xl p-4 md:p-7"><Outlet /></div>
      </main>
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return <div className="card p-5"><div className="text-sm text-muted">{label}</div><div className="mt-2 text-2xl font-semibold tabular-nums text-ink">{value}</div></div>;
}

export function AdminDashboard() {
  const overview = useQuery({ queryKey: ['admin-overview'], queryFn: () => adminApi<Overview>('/api/admin/dashboard/overview') });
  const analytics = useQuery({ queryKey: ['admin-analytics'], queryFn: () => adminApi<Analytics>('/api/admin/dashboard/analytics?days=30') });
  if (overview.isLoading) return <Spinner />;
  if (overview.error) return <ErrorNote>{errorMessage(overview.error)}</ErrorNote>;
  const o = overview.data!;
  const max = Math.max(1, ...(analytics.data?.orders_over_time.map((d) => d.orders) ?? [1]));
  return (
    <div>
      <div className="mb-6 flex items-end justify-between"><div><p className="eyebrow">Operations</p><h1 className="text-2xl">Dashboard</h1></div><span className="text-xs text-muted">Updated {dateTime(o.generated_at)}</span></div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <StatCard label="Customers" value={o.total_customers.toLocaleString()} /><StatCard label="Restaurants" value={o.total_restaurants.toLocaleString()} />
        <StatCard label="Dishes" value={o.total_dishes.toLocaleString()} /><StatCard label="Orders" value={o.total_orders.toLocaleString()} /><StatCard label="Orders today" value={o.orders_today.toLocaleString()} />
        <StatCard label="Active" value={o.active_orders.toLocaleString()} /><StatCard label="Delivered" value={o.delivered_orders.toLocaleString()} />
        <StatCard label="Cancelled" value={o.cancelled_orders.toLocaleString()} /><StatCard label="Gross value" value={inr(o.gross_order_value)} /><StatCard label="Average order" value={inr(o.average_order_value)} />
      </div>
      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <div className="card p-5">
          <h2 className="mb-5 text-lg">Orders over 30 days</h2>
          {analytics.isLoading ? <Spinner /> : analytics.data?.orders_over_time.length ? (
            <div className="flex h-48 items-end gap-1" aria-label="Daily order chart">{analytics.data.orders_over_time.map((d) => <div key={d.date} className="flex h-full flex-1 items-end" title={`${d.date}: ${d.orders} orders`}><div className="w-full rounded-t-sm bg-brand" style={{ height: `${Math.max(3, d.orders / max * 100)}%` }} /></div>)}</div>
          ) : <p className="py-12 text-center text-sm text-muted">No orders in this period.</p>}
        </div>
        <div className="card p-5">
          <h2 className="mb-5 text-lg">Order status</h2>
          {analytics.data?.order_status_distribution.map((d) => <div key={d.status} className="mb-3 flex items-center justify-between text-sm"><span className="text-muted">{d.status}</span><Badge tone={d.status === 'DELIVERED' ? 'success' : d.status === 'CANCELLED' ? 'danger' : 'warning'}>{d.count}</Badge></div>)}
        </div>
      </div>
    </div>
  );
}

export function AdminUsers() {
  const [search, setSearch] = useState('');
  const users = useQuery({ queryKey: ['admin-users', search], queryFn: () => adminApi<{ users: Array<{ id: string; email: string | null; name: string | null; status: string; diet: string; created_at: string }> }>(`/api/admin/users?search=${encodeURIComponent(search)}`) });
  return <AdminTable title="Users" error={users.error ? errorMessage(users.error) : ''} loading={users.isLoading} search={search} onSearch={setSearch}>
    {users.data?.users.map((u) => <tr key={u.id} className="border-t border-line"><td className="p-3 font-mono text-xs">{u.id.slice(-10)}</td><td className="p-3">{u.name || '—'}<div className="text-xs text-muted">{u.email}</div></td><td className="p-3">{u.diet}</td><td className="p-3"><Badge tone={u.status === 'active' ? 'success' : 'danger'}>{u.status}</Badge></td><td className="p-3 text-muted">{dateTime(u.created_at)}</td></tr>)}
  </AdminTable>;
}

function AdminTable({ title, loading, error, search, onSearch, children }: { title: string; loading: boolean; error: string; search: string; onSearch: (v: string) => void; children: ReactNode }) {
  return <div><div className="mb-5 flex flex-wrap items-end justify-between gap-3"><div><p className="eyebrow">Management</p><h1 className="text-2xl">{title}</h1></div><input className="input w-64" placeholder={`Search ${title.toLowerCase()}…`} value={search} onChange={(e) => onSearch(e.target.value)} /></div>{error ? <ErrorNote>{error}</ErrorNote> : loading ? <Spinner /> : <div className="card overflow-x-auto"><table className="w-full min-w-[700px] text-left text-sm"><tbody>{children}</tbody></table></div>}</div>;
}

export function AdminRestaurants() {
  const [search, setSearch] = useState('');
  const data = useQuery({ queryKey: ['admin-restaurants', search], queryFn: () => adminApi<{ restaurants: Array<{ id: string; name: string; city: string; cuisine: string; is_open: boolean; rating: number | null }> }>(`/api/admin/restaurants?search=${encodeURIComponent(search)}`) });
  return <AdminTable title="Restaurants" error={data.error ? errorMessage(data.error) : ''} loading={data.isLoading} search={search} onSearch={setSearch}>
    {data.data?.restaurants.map((r) => <tr key={r.id} className="border-t border-line"><td className="p-3 font-medium">{r.name}</td><td className="p-3 text-muted">{r.city} · {r.cuisine}</td><td className="p-3">{r.rating ?? '—'}</td><td className="p-3"><Badge tone={r.is_open ? 'success' : 'neutral'}>{r.is_open ? 'Open' : 'Closed'}</Badge></td></tr>)}
  </AdminTable>;
}

export function AdminDishes() {
  const [search, setSearch] = useState('');
  const data = useQuery({ queryKey: ['admin-dishes', search], queryFn: () => adminApi<{ dishes: Array<{ id: string; name: string; veg_type: string; price: number; jain_friendly: boolean }> }>(`/api/admin/dishes?search=${encodeURIComponent(search)}`) });
  return <AdminTable title="Dishes" error={data.error ? errorMessage(data.error) : ''} loading={data.isLoading} search={search} onSearch={setSearch}>
    {data.data?.dishes.map((d) => <tr key={d.id} className="border-t border-line"><td className="p-3 font-medium">{d.name}</td><td className="p-3 text-muted">{d.veg_type}{d.jain_friendly ? ' · Jain-friendly' : ''}</td><td className="p-3 tabular-nums">{inr(d.price)}</td><td className="p-3 font-mono text-xs text-muted">{d.id.slice(-10)}</td></tr>)}
  </AdminTable>;
}

export function AdminOrders() {
  const data = useQuery({ queryKey: ['admin-orders'], queryFn: () => adminApi<{ orders: Array<{ id: string; status: string; total: number; created_at: string; restaurant: string; customer_email: string | null }> }>('/api/admin/orders?page_size=50') });
  return <div><div className="mb-5"><p className="eyebrow">Operations</p><h1 className="text-2xl">Orders</h1></div>{data.isLoading ? <Spinner /> : data.error ? <ErrorNote>{errorMessage(data.error)}</ErrorNote> : <div className="card overflow-x-auto"><table className="w-full min-w-[760px] text-left text-sm"><tbody>{data.data?.orders.map((o) => <tr key={o.id} className="border-t border-line"><td className="p-3 font-mono text-xs">{o.id.slice(-10)}</td><td className="p-3"><div className="font-medium">{o.restaurant}</div><div className="text-xs text-muted">{o.customer_email ?? 'Evaluation customer'}</div></td><td className="p-3 tabular-nums">{inr(o.total)}</td><td className="p-3 text-muted">{dateTime(o.created_at)}</td><td className="p-3"><Badge tone={o.status === 'DELIVERED' ? 'success' : o.status === 'CANCELLED' ? 'danger' : 'warning'}>{o.status}</Badge></td></tr>)}</tbody></table></div>}</div>;
}

export function AdminActivity() {
  const data = useQuery({ queryKey: ['admin-activity'], queryFn: () => adminApi<{ activity: Array<{ id: string; action: string; target_type: string; target_id: string | null; reason: string | null; created_at: string }> }>('/api/admin/activity') });
  if (data.isLoading) return <Spinner />;
  if (data.error) return <ErrorNote>{errorMessage(data.error)}</ErrorNote>;
  return <div><div className="mb-5"><p className="eyebrow">System</p><h1 className="text-2xl">Activity log</h1></div><div className="card divide-y divide-line">{data.data?.activity.map((a) => <div key={a.id} className="flex items-start justify-between gap-4 p-4"><div><div className="text-sm font-medium text-ink">{a.action}</div><div className="text-xs text-muted">{a.target_type}{a.target_id ? ` · ${a.target_id.slice(-10)}` : ''}{a.reason ? ` · ${a.reason}` : ''}</div></div><time className="shrink-0 text-xs text-muted">{dateTime(a.created_at)}</time></div>)}</div></div>;
}
