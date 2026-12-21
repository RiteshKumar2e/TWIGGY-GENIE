import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ShoppingBag } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { qk, useAddToCart, useCart } from '../lib/queries';
import type { Cart } from '../lib/types';
import { CartSummary } from '../components/CartSummary';
import { Button, EmptyState, ErrorNote, Spinner } from '../components/ui';

export function CartPage() {
  const cart = useCart();
  const add = useAddToCart();
  const nav = useNavigate();
  const qc = useQueryClient();
  const clear = useMutation({ mutationFn: () => api<Cart>('/api/cart', { method: 'DELETE' }), onSuccess: (c) => qc.setQueryData(qk.cart, c) });

  if (cart.isLoading) return <Spinner label="Loading cart…" />;
  if (cart.error || !cart.data) return <div className="mx-auto max-w-2xl p-6"><ErrorNote>{errorMessage(cart.error)}</ErrorNote></div>;
  const c = cart.data;

  return (
    <div className="mx-auto max-w-2xl px-4 py-8 md:px-6">
      <p className="eyebrow">Your cart</p>
      <h1 className="mb-6 text-2xl text-ink">Cart</h1>
      {c.items.length === 0 ? (
        <div className="card">
          <EmptyState icon={<ShoppingBag className="size-8" />} title="Your cart is empty" action={<div className="flex gap-2"><Link to="/genie"><Button>Ask Genie</Button></Link><Link to="/restaurants"><Button variant="secondary">Browse restaurants</Button></Link></div>}>
            Ask Genie for something, or add dishes from a restaurant menu.
          </EmptyState>
        </div>
      ) : (
        <div className="card space-y-5 p-5 md:p-6">
          <CartSummary cart={c} editable busy={add.isPending} onQty={(dish_id, q) => add.mutate({ dish_id, quantity: q, mode: 'set' })} />
          {add.error && <ErrorNote>{errorMessage(add.error)}</ErrorNote>}
          <div className="flex flex-wrap gap-2 border-t border-line pt-4">
            <Button size="lg" className="flex-1" disabled={!c.valid} onClick={() => nav('/checkout')}>Review order</Button>
            <Button size="lg" variant="ghost" onClick={() => clear.mutate()} loading={clear.isPending}>Empty cart</Button>
          </div>
          {!c.valid && <p className="text-xs text-muted">Resolve the issues above before checking out.</p>}
        </div>
      )}
    </div>
  );
}
