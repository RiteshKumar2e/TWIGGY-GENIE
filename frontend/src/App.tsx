import type { ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './store/auth';
import { Layout } from './components/Layout';
import { Landing } from './pages/Landing';
import { Login, Signup } from './pages/Auth';
import { Discover } from './pages/Discover';
import { RestaurantPage } from './pages/Restaurant';
import { GeniePage } from './pages/Genie';
import { CartPage } from './pages/Cart';
import { CheckoutPage } from './pages/Checkout';
import { OrderPage } from './pages/Order';
import { OrdersPage } from './pages/Orders';
import { ProfilePage } from './pages/Profile';
import { NotFound } from './pages/NotFound';
import { DashboardPage } from './pages/Dashboard';
import { AdminLogin, AdminLayout, RequireAdmin, AdminDashboard, AdminAnalytics, AdminUsers, AdminRestaurants, AdminDishes, AdminOrders, AdminActivity, AdminSettings } from './pages/Admin';
import { PrivacyPage, TermsPage } from './pages/Legal';
import { RouteMeta } from './components/RouteMeta';

function RequireAuth({ children }: { children: ReactNode }) {
  const token = useAuth((s) => s.token);
  const loc = useLocation();
  return token ? <>{children}</> : <Navigate to="/login" replace state={{ from: loc.pathname + loc.search }} />;
}

export function App() {
  const token = useAuth((s) => s.token);
  return (
    <>
    <RouteMeta />
    <Routes>
      <Route path="/" element={token ? <Navigate to="/genie" replace /> : <Landing />} />
      <Route path="/welcome" element={<Landing />} />
      <Route path="/login" element={<Login />} />
      <Route path="/signup" element={<Signup />} />
      <Route path="/register" element={<Signup />} />
      <Route path="/privacy" element={<PrivacyPage />} />
      <Route path="/terms" element={<TermsPage />} />
      {/* Public catalogue: browse restaurants and menus without an account. */}
      <Route element={<Layout />}>
        <Route path="/restaurants" element={<Discover />} />
        <Route path="/restaurants/:id" element={<RestaurantPage />} />
      </Route>
      {/* Cart, Genie, checkout, orders and profile: account required (and enforced again by the API). */}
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
        <Route path="/profile" element={<ProfilePage />} />
      </Route>
      <Route path="/admin/login" element={<AdminLogin />} />
      <Route path="/admin" element={<RequireAdmin><AdminLayout /></RequireAdmin>}>
        <Route index element={<AdminDashboard />} />
        <Route path="users" element={<AdminUsers />} />
        <Route path="restaurants" element={<AdminRestaurants />} />
        <Route path="dishes" element={<AdminDishes />} />
        <Route path="orders" element={<AdminOrders />} />
        <Route path="activity" element={<AdminActivity />} />
        <Route path="analytics" element={<AdminAnalytics />} />
        <Route path="settings" element={<AdminSettings />} />
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
    </>
  );
}
