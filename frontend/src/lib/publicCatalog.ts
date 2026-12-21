import { useQuery } from '@tanstack/react-query';
import { api } from './api';

/**
 * Catalogue search (GET /api/restaurants). Public: guests get the neutral catalogue, signed-in
 * customers get results filtered by their own diet and allergies.
 */
export interface PublicRestaurant {
  restaurant_id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: number | null;
  price_band: number | null;
  is_open: boolean;
  fastest_eta_minutes: number | null;
  eligible_dish_count: number;
  cheapest_eligible_price: number;
  top_matches: { dish_id: string; name: string; price: number; veg_type: string }[];
}
export interface PublicSearchResult {
  city: string | null;
  total_results: number;
  eta_basis: string;
  results: PublicRestaurant[];
}
export type PublicSearchParams = Partial<Record<'query' | 'city' | 'cuisine' | 'diet' | 'max_price' | 'max_spice' | 'min_rating' | 'sort_by' | 'page_size', string | number>>;

export function publicSearchPath(p: PublicSearchParams) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) if (v !== undefined && v !== '') qs.set(k, String(v));
  return `/api/restaurants?${qs}`;
}

export function usePublicSearch(p: PublicSearchParams | null) {
  return useQuery({
    queryKey: ['public-search', p],
    queryFn: () => api<PublicSearchResult>(publicSearchPath(p!)),
    enabled: p !== null,
    staleTime: 60_000,
  });
}
