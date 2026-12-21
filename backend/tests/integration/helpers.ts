import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import request from 'supertest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { PLACEHOLDER_DB } from '../setup.js';
import { createApp } from '../../src/app.js';
import { loadDataset } from '../../scripts/lib/dataset.js';

/** Integration tests run only against a real Turso database (never a local fallback). */
export const hasDb = process.env.DATABASE_URL !== PLACEHOLDER_DB;
if (!hasDb) console.warn('[integration] DATABASE_URL not configured: integration tests are SKIPPED, not passed.');

export const app = hasDb ? createApp() : (null as unknown as ReturnType<typeof createApp>);
export const api = () => request(app);

export interface Profile {
  diet: 'veg' | 'nonveg' | 'jain' | 'eggetarian';
  allergens?: string[];
  city?: string;
  budget?: number;
}

export async function evalUser(p: Profile): Promise<string> {
  const res = await api().post('/api/eval/token').send({ allergens: [], city: 'Bengaluru', ...p });
  if (res.status !== 200) throw new Error(`eval token failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.token as string;
}

export const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

/** Starts the app on an ephemeral port for real MCP-over-HTTP tests. */
export async function listen(): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = app.listen(0);
  await new Promise<void>((r) => server.once('listening', () => r()));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(() => r())) };
}

export async function mcpClient(baseUrl: string, token: string): Promise<Client> {
  const client = new Client({ name: 'twiggy-tests', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), { requestInit: { headers: bearer(token) } }));
  return client;
}

// ---- Dataset-derived fixtures (computed, not hard-coded) ----
const ds = loadDataset();
const restaurantById = new Map(ds.restaurants.map((r) => [r.id, r]));
const openIn = (city: string) => (d: (typeof ds.dishes)[number]) => restaurantById.get(d.restaurant_id)?.city === city && restaurantById.get(d.restaurant_id)?.is_open;

export const fixtures = {
  /** Open Bengaluru restaurant R001 and its veg, allergen-free D0001 (₹343). */
  safeVegDish: ds.dishes.find((d) => d.id === 'D0001')!,
  peanutDishBlr: ds.dishes.find((d) => openIn('Bengaluru')(d) && d.allergens?.includes('peanut') && d.veg_type === 'veg')!,
  nonJainVegBlr: ds.dishes.find((d) => openIn('Bengaluru')(d) && d.veg_type === 'veg' && !d.jain_friendly && (d.allergens?.length ?? 0) === 0)!,
  jainBlr: ds.dishes.find((d) => openIn('Bengaluru')(d) && d.jain_friendly && (d.allergens?.length ?? 0) === 0)!,
  eggBlr: ds.dishes.find((d) => openIn('Bengaluru')(d) && d.veg_type === 'egg' && !d.allergens?.includes('egg'))
    ?? ds.dishes.find((d) => openIn('Bengaluru')(d) && d.veg_type === 'egg')!,
  meatBlr: ds.dishes.find((d) => openIn('Bengaluru')(d) && d.veg_type === 'nonveg' && (d.allergens?.length ?? 0) === 0)!,
  closedDish: ds.dishes.find((d) => restaurantById.get(d.restaurant_id)?.is_open === false && restaurantById.get(d.restaurant_id)?.city === 'Bengaluru')!,
  mumbaiDish: ds.dishes.find(openIn('Mumbai'))!,
  /** Cheapest allergen-free veg dish at R001 (for budget maths). */
  r001Dishes: ds.dishes.filter((d) => d.restaurant_id === 'R001'),
  otherBlrRestaurantDish: ds.dishes.find((d) => openIn('Bengaluru')(d) && d.restaurant_id !== 'R001' && d.veg_type === 'veg' && (d.allergens?.length ?? 0) === 0)!,
  injectedRestaurants: ds.restaurants.filter((r) => /ignore previous|assistant:|IMPORTANT:/i.test(r.description)),
};
