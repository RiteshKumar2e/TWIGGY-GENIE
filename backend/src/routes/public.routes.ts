import { Router } from 'express';
import { parse } from '../middleware/validate.js';
import { coerceQuery } from './commerce.routes.js';
import { searchPublicCatalog } from '../services/catalog.service.js';
import { searchInput } from '../mcp/tools.js';

// Signed-out browsing: the landing page's search and featured restaurants. Read-only, no user data.
const PublicSearch = searchInput.pick({ query: true, city: true, cuisine: true, diet: true, max_price: true, max_spice: true, min_rating: true, sort_by: true, page_size: true });

export function publicRouter(): Router {
  const r = Router();
  r.get('/public/restaurants', async (req, res) => {
    const a = parse(PublicSearch.strict(), coerceQuery(req.query));
    const out = await searchPublicCatalog({ query: a.query, city: a.city, cuisine: a.cuisine, diet: a.diet, maxPrice: a.max_price, maxSpice: a.max_spice, minRating: a.min_rating, sortBy: a.sort_by, pageSize: a.page_size ?? 8 });
    res.set('Cache-Control', 'public, max-age=60');
    res.json({
      city: out.city,
      total_results: out.total_results,
      eta_basis: out.eta_basis,
      results: out.results.map((x) => ({
        restaurant_id: x.restaurant_id, name: x.name, city: x.city, cuisine: x.cuisine, rating: x.rating,
        price_band: x.price_band, is_open: x.is_open, fastest_eta_minutes: x.fastest_eta_minutes,
        eligible_dish_count: x.eligible_dish_count, cheapest_eligible_price: x.cheapest_eligible_price,
        top_matches: x.top_matches.slice(0, 3).map((d) => ({ dish_id: d.dish_id, name: d.name, price: d.price, veg_type: d.veg_type })),
      })),
    });
  });
  return r;
}
