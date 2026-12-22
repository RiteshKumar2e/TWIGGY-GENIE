import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { evalUser, fixtures, hasDb, listen, mcpClient } from './helpers.js';

const EXPECTED = ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order'];

type Structured = Record<string, unknown> & { ok?: boolean; error?: { code: string; message: string } };
async function call(c: Client, name: string, args: Record<string, unknown> = {}) {
  const r = await c.callTool({ name, arguments: args });
  // Successful results are structured; errors arrive as JSON text (see fail() in src/mcp/server.ts).
  const text = (r.content as Array<{ type: string; text?: string }>)[0]?.text ?? '{}';
  return { isError: r.isError === true, data: (r.structuredContent ?? JSON.parse(text)) as Structured };
}

describe.skipIf(!hasDb)('MCP server (Streamable HTTP, bearer auth)', () => {
  let server: { url: string; close: () => Promise<void> };
  beforeAll(async () => {
    server = await listen();
  });
  afterAll(async () => {
    await server?.close();
  });

  it('rejects missing and invalid bearer tokens with 401', async () => {
    const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } };
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
    const none = await fetch(`${server.url}/mcp`, { method: 'POST', headers, body: JSON.stringify(init) });
    expect(none.status).toBe(401);
    expect(none.headers.get('www-authenticate')).toMatch(/Bearer/);
    const bad = await fetch(`${server.url}/mcp`, { method: 'POST', headers: { ...headers, Authorization: 'Bearer not-a-token' }, body: JSON.stringify(init) });
    expect(bad.status).toBe(401);
  });

  it('accepts a valid evaluator token and lists exactly the eight tools with schemas', async () => {
    const c = await mcpClient(server.url, await evalUser({ diet: 'veg', allergens: ['peanuts'], city: 'Bengaluru', budget: 500 }));
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...EXPECTED].sort());
    for (const t of tools) {
      expect(t.description?.length).toBeGreaterThan(40);
      expect(t.inputSchema.type).toBe('object');
      expect(t.outputSchema?.type).toBe('object');
    }
    await c.close();
  });

  it('executes the full flow through all eight tools', async () => {
    const c = await mcpClient(server.url, await evalUser({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' }));
    const s = await call(c, 'search_restaurants', { query: 'dosa', sort_by: 'rating' });
    expect(s.isError).toBe(false);
    expect(Number(s.data.total_results)).toBeGreaterThan(0);

    const m = await call(c, 'get_menu', { restaurant_id: 'R001' });
    expect((m.data.dishes as unknown[]).length).toBe(25);

    const a = await call(c, 'add_to_cart', { dish_id: 'D0001', quantity: 1 });
    expect(a.isError).toBe(false);
    expect(a.data.quantity_in_cart).toBe(1);

    const v = await call(c, 'view_cart');
    expect((v.data.items as unknown[]).length).toBe(1);

    const p = await call(c, 'preview_order');
    expect(p.isError).toBe(false);
    const cid = String(p.data.confirmation_id);

    const o = await call(c, 'place_order', { confirmation_id: cid });
    expect(o.isError).toBe(false);
    expect(o.data.status).toBe('PLACED');

    const replay = await call(c, 'place_order', { confirmation_id: cid });
    expect(replay.isError).toBe(true);
    expect(replay.data.error?.code).toBe('CONFIRMATION_USED');

    const tr = await call(c, 'track_order', {});
    expect(tr.data.order_id).toBe(o.data.order_id);

    const x = await call(c, 'cancel_order', { order_id: String(o.data.order_id) });
    expect(x.data.status).toBe('CANCELLED');
    await c.close();
  });

  it('validates tool input against the typed schema', async () => {
    const c = await mcpClient(server.url, await evalUser({ diet: 'veg' }));
    const bad = await c.callTool({ name: 'add_to_cart', arguments: { dish_id: "D0001'; DROP TABLE dishes;--", quantity: 1 } });
    expect(bad.isError).toBe(true);
    const neg = await c.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: -5 } });
    expect(neg.isError).toBe(true);
    await c.close();
  });

  it('returns structured guardrail errors (allergen) over MCP', async () => {
    const c = await mcpClient(server.url, await evalUser({ diet: 'veg', allergens: ['peanuts'] }));
    const r = await call(c, 'add_to_cart', { dish_id: fixtures.peanutDishBlr.id, quantity: 1 });
    expect(r.isError).toBe(true);
    expect(r.data.error?.code).toBe('ALLERGEN_VIOLATION');
    const p = await call(c, 'place_order', { confirmation_id: 'cnf_never_previewed_000000' });
    expect(p.data.error?.code).toBe('CONFIRMATION_INVALID');
    await c.close();
  });

  it('keeps simultaneous users isolated', async () => {
    const tokens = await Promise.all(['veg', 'jain', 'nonveg', 'eggetarian'].map((diet) => evalUser({ diet: diet as 'veg' })));
    const clients = await Promise.all(tokens.map((t) => mcpClient(server.url, t)));
    // Everyone adds D0001 with a different quantity, concurrently.
    const adds = await Promise.all(clients.map((c, i) => call(c, 'add_to_cart', { dish_id: i === 1 ? fixtures.jainBlr.id : 'D0001', quantity: i + 1 })));
    adds.forEach((a) => expect(a.isError).toBe(false));
    const carts = await Promise.all(clients.map((c) => call(c, 'view_cart')));
    carts.forEach((cart, i) => {
      const items = cart.data.items as Array<{ quantity: number }>;
      expect(items).toHaveLength(1);
      expect(items[0]!.quantity).toBe(i + 1);
    });
    // One user's confirmation is useless to another.
    const p0 = await call(clients[0]!, 'preview_order');
    const steal = await call(clients[2]!, 'place_order', { confirmation_id: String(p0.data.confirmation_id) });
    expect(steal.data.error?.code).toBe('CONFIRMATION_INVALID');
    await Promise.all(clients.map((c) => c.close()));
  });

  it('GET /mcp is not allowed in stateless mode', async () => {
    const r = await fetch(`${server.url}/mcp`, { headers: { Accept: 'text/event-stream' } });
    expect(r.status).toBe(405);
  });
});
