import { lazy, Suspense, type ReactNode } from 'react';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
import { useAuth } from './store/auth';
import { useAdminAuth } from './store/admin';
import { Layout } from './components/Layout';
import { Landing } from './pages/Landing';
import { Login, Signup } from './pages/Auth';
import { Discover } from './pages/Discover';
import { RestaurantPage } from './pages/Restaurant';
import { GeniePage } from './pages/Genie';
import { CartPage } from './pages/Cart';
import { CheckoutPage } from './pages/Checkout';
import { OrderPage } from './pages/Order';
import { OrderConfirmedPage } from './pages/OrderConfirmed';
import { TrackOrderPage } from './pages/TrackOrder';
import { TrackHubPage } from './pages/TrackHub';
import { FavouritesPage } from './pages/Favourites';
import { GroupHubPage } from './pages/GroupHub';
import { HelpPage } from './pages/Help';
import { OrdersPage } from './pages/Orders';
import { ProfilePage } from './pages/Profile';
import { NotFound } from './pages/NotFound';
import { DashboardPage } from './pages/Dashboard';
import { GroupOrderPage } from './pages/GroupOrder';
import {
  AdminLogin,
  AdminLayout,
  AdminDashboard,
  AdminAnalytics,
  AdminCategories,
  AdminEvaluations,
  AdminUsers,
  AdminRestaurants,
  AdminDishes,
  AdminOrders,
  AdminActivity,
  AdminSettings,
} from './pages/Admin';
import { PrivacyPage, TermsPage } from './pages/Legal';
import { RouteMeta } from './components/RouteMeta';
import { Button } from './components/ui';

// The admin monitor draws a live map, so its page brings maplibre (and the map module) with it. Loading it
// on demand keeps those out of the bundle every other page downloads first.
const adminMonitor = () => import('./pages/AdminMonitor');
const LazyAdminPayments = lazy(() => adminMonitor().then((m) => ({ default: m.AdminPayments })));
const LazyAdminLive = lazy(() => adminMonitor().then((m) => ({ default: m.AdminLiveDeliveries })));
const LazyAdminGuardrails = lazy(() => adminMonitor().then((m) => ({ default: m.AdminGuardrails })));
const LazyAdminFlagged = lazy(() => adminMonitor().then((m) => ({ default: m.AdminFlaggedDescriptions })));
const later = (page: ReactNode) => <Suspense fallback={<div className="p-8 text-sm opacity-60">Loading…</div>}>{page}</Suspense>;

function RequireAuth({ children }: { children: ReactNode }) {
  const token = useAuth((s) => s.token);
  const adminToken = useAdminAuth((s) => s.token);
  const signedOut = useAuth((s) => s.signedOut);
  const loc = useLocation();
  // An administrator session always wins: admins are never shown the customer dashboard.
  if (adminToken) return <Navigate to="/admin" replace />;
  if (token) return <>{children}</>;
  // A deliberate sign-out lands on the home page; an expired session or a deep link goes to login.
  return signedOut ? <Navigate to="/" replace /> : <Navigate to="/login" replace state={{ from: loc.pathname + loc.search }} />;
}

function RequireAdmin({ children }: { children: ReactNode }) {
  const adminToken = useAdminAuth((s) => s.token);
  const customerToken = useAuth((s) => s.token);
  if (adminToken) return <>{children}</>;
  if (customerToken) {
    return (
      <main className="grid min-h-dvh place-items-center bg-bg px-4 py-12">
        <div className="w-full max-w-md rounded-[8px] border border-line bg-surface p-8 text-center">
          <div className="mx-auto mb-4 flex size-11 items-center justify-center rounded-full bg-danger-soft text-danger">
            <ShieldAlert className="size-5" strokeWidth={1.8} aria-hidden="true" />
          </div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-danger">
            Access denied
          </p>
          <h1 className="mt-1.5 text-xl font-semibold text-ink">Administrator access required</h1>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            You are currently signed in with a customer account. This portal is restricted to
            authorized Twiggy Genie administrators.
          </p>
          <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-center">
            <Link to="/dashboard">
              <Button className="w-full sm:w-auto">Go to customer dashboard</Button>
            </Link>
            <Link to="/admin/login">
              <Button variant="secondary" className="w-full sm:w-auto">
                Admin sign in
              </Button>
            </Link>
          </div>
        </div>
      </main>
    );
  }
  return <Navigate to="/admin/login" replace />;
}

export function App() {
  const token = useAuth((s) => s.token);
  const adminToken = useAdminAuth((s) => s.token);
  const home = adminToken ? <Navigate to="/admin" replace /> : token ? <Navigate to="/dashboard" replace /> : <Landing />;

  return (
    <>
      <RouteMeta />
      <Routes>
        <Route path="/" element={home} />
        <Route path="/welcome" element={<Landing />} />
        <Route path="/login" element={<Login />} />
        <Route path="/signup" element={<Signup />} />
        <Route path="/register" element={<Signup />} />
        <Route path="/privacy" element={<PrivacyPage />} />
        <Route path="/terms" element={<TermsPage />} />
        <Route element={<Layout />}>
          <Route path="/restaurants" element={<Discover />} />
          <Route path="/restaurants/:id" element={<RestaurantPage />} />
          {/* Shared link: friends join without an account. */}
          <Route path="/group/:code" element={<GroupOrderPage />} />
        </Route>
        <Route element={<RequireAuth><Layout /></RequireAuth>}>
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/dashboard/orders" element={<OrdersPage />} />
          <Route path="/dashboard/orders/:id" element={<OrderPage />} />
          <Route path="/dashboard/cart" element={<CartPage />} />
          <Route path="/dashboard/addresses" element={<ProfilePage />} />
          <Route path="/dashboard/preferences" element={<ProfilePage />} />
          <Route path="/dashboard/profile" element={<ProfilePage />} />
          <Route path="/genie" element={<GeniePage />} />
          <Route path="/genie/:conversationId" element={<GeniePage />} />
          <Route path="/cart" element={<CartPage />} />
          <Route path="/checkout" element={<CheckoutPage />} />
          <Route path="/orders" element={<OrdersPage />} />
          <Route path="/orders/:id" element={<OrderPage />} />
          <Route path="/orders/:id/track" element={<TrackOrderPage />} />
          <Route path="/orders/:id/confirmed" element={<OrderConfirmedPage />} />
          <Route path="/track" element={<TrackHubPage />} />
          <Route path="/favourites" element={<FavouritesPage />} />
          <Route path="/group-order" element={<GroupHubPage />} />
          <Route path="/help" element={<HelpPage />} />
          <Route path="/profile" element={<ProfilePage />} />
        </Route>
        <Route path="/admin/login" element={<AdminLogin />} />
        <Route path="/admin" element={<RequireAdmin><AdminLayout /></RequireAdmin>}>
          <Route index element={<AdminDashboard />} />
          <Route path="users" element={<AdminUsers />} />
          <Route path="restaurants" element={<AdminRestaurants />} />
          <Route path="dishes" element={<AdminDishes />} />
          <Route path="orders" element={<AdminOrders />} />
          <Route path="payments" element={later(<LazyAdminPayments />)} />
          <Route path="categories" element={<AdminCategories />} />
          <Route path="analytics" element={<AdminAnalytics />} />
          <Route path="evaluations" element={<AdminEvaluations />} />
          <Route path="activity" element={<AdminActivity />} />
          <Route path="live" element={later(<LazyAdminLive />)} />
          <Route path="guardrails" element={later(<LazyAdminGuardrails />)} />
          <Route path="flagged" element={later(<LazyAdminFlagged />)} />
          <Route path="settings" element={<AdminSettings />} />
        </Route>
        <Route path="*" element={<NotFound />} />
      </Routes>
    </>
  );
}
