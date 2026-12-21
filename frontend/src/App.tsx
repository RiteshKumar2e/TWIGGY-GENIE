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
import { PrivacyPage, TermsPage } from './pages/Legal';
import { RouteMeta } from './components/RouteMeta';

function RequireAuth({ children }: { children: ReactNode }) {
  const token = useAuth((s) => s.token);
  const loc = useLocation();
  return token ? <>{children}</> : <Navigate to="/login" replace state={{ from: loc.pathname }} />;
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
      <Route element={<RequireAuth><Layout /></RequireAuth>}>
        <Route path="/genie" element={<GeniePage />} />
        <Route path="/genie/:conversationId" element={<GeniePage />} />
        <Route path="/restaurants" element={<Discover />} />
        <Route path="/restaurants/:id" element={<RestaurantPage />} />
        <Route path="/cart" element={<CartPage />} />
        <Route path="/checkout" element={<CheckoutPage />} />
        <Route path="/orders" element={<OrdersPage />} />
        <Route path="/orders/:id" element={<OrderPage />} />
        <Route path="/profile" element={<ProfilePage />} />
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
    </>
  );
}
