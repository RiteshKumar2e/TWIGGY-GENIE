import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { useAuth } from '../store/auth';
import type { Cart, Profile } from './types';

export const qk = {
  profile: ['profile'] as const,
  cart: ['cart'] as const,
  orders: ['orders'] as const,
  order: (id: string) => ['order', id] as const,
  conversations: ['conversations'] as const,
  conversation: (id: string) => ['conversation', id] as const,
  insights: ['insights'] as const,
};

export function useProfile() {
  const token = useAuth((s) => s.token);
  return useQuery({ queryKey: qk.profile, queryFn: () => api<Profile>('/api/me'), enabled: Boolean(token), staleTime: 60_000 });
}

export function useCart() {
  const token = useAuth((s) => s.token);
  return useQuery({ queryKey: qk.cart, queryFn: () => api<Cart>('/api/cart'), enabled: Boolean(token) });
}

export interface AddToCartArgs {
  dish_id: string;
  quantity: number;
  mode?: 'add' | 'set';
  replace_cart?: boolean;
}

export function useAddToCart() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: AddToCartArgs) => api<{ cart: Cart }>('/api/cart/items', { method: 'POST', json: a }),
    onSuccess: (r) => qc.setQueryData(qk.cart, r.cart),
  });
}
