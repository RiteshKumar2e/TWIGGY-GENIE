import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { TOOLS, addToCartInput, cancelOrderInput, placeOrderInput } from '../mcp/tools.js';

const js = (s: z.ZodType) => z.toJSONSchema(s, { target: 'openapi-3.0', unrepresentable: 'any' });

const err = { $ref: '#/components/schemas/Error' };
const errors = (...codes: number[]) =>
  Object.fromEntries(codes.map((c) => [String(c), { description: `Error (${c})`, content: { 'application/json': { schema: err } } }]));
const ok = (description: string) => ({ description, content: { 'application/json': { schema: { type: 'object' } } } });
const body = (schema: unknown) => ({ required: true, content: { 'application/json': { schema } } });
const auth = [{ bearer: [] }];

export function buildOpenApi() {
  return {
    openapi: '3.0.3',
    info: {
      title: 'Twiggy Genie API',
      version: '1.0.0',
      description:
        'REST API for Twiggy food commerce. The same commerce services back the MCP server at POST /mcp (Streamable HTTP, bearer auth). All errors share the Error schema with a stable `code`.',
    },
    // On Vercel the production domain is known even when PUBLIC_BASE_URL is not set.
    servers: [{ url: env.PUBLIC_BASE_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : `http://localhost:${env.PORT}`) }],
    components: {
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      schemas: {
        Error: {
          type: 'object',
          properties: {
            error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' }, details: {} }, required: ['code', 'message'] },
            request_id: { type: 'string' },
          },
        },
        Diet: { type: 'string', enum: ['veg', 'nonveg', 'jain', 'eggetarian'] },
      },
    },
    paths: {
      '/health': { get: { summary: 'Liveness', responses: { 200: ok('Process is up') } } },
      '/health/ready': { get: { summary: 'Readiness (database + dataset counts)', responses: { 200: ok('Ready'), 503: ok('Database unreachable') } } },
      '/api/eval/token': {
        post: {
          summary: 'Evaluator token: creates a fresh, isolated user with this profile',
          requestBody: body({
            type: 'object',
            required: ['diet', 'city'],
            properties: { diet: { $ref: '#/components/schemas/Diet' }, allergens: { type: 'array', items: { type: 'string' } }, city: { type: 'string' }, budget: { type: 'number' } },
            example: { diet: 'veg', allergens: ['peanuts'], city: 'Bengaluru', budget: 500 },
          }),
          responses: { 200: { description: 'Bearer token valid for /mcp and /api', content: { 'application/json': { schema: { type: 'object', properties: { token: { type: 'string' } } } } } }, ...errors(400, 429) },
        },
      },
      '/api/auth/signup': {
        post: {
          summary: 'Create an account',
          requestBody: body({ type: 'object', required: ['email', 'password'], properties: { email: { type: 'string' }, password: { type: 'string', minLength: 8 }, name: { type: 'string' }, city: { type: 'string' }, diet: { $ref: '#/components/schemas/Diet' }, allergens: { type: 'array', items: { type: 'string' } }, budget: { type: 'integer' }, delivery_address: { type: 'string' } } }),
          responses: { 201: ok('Token and profile'), ...errors(400, 409, 429) },
        },
      },
      '/api/auth/login': { post: { summary: 'Log in', requestBody: body({ type: 'object', properties: { email: { type: 'string' }, password: { type: 'string' } } }), responses: { 200: ok('Token and profile'), ...errors(400, 401, 429) } } },
      '/api/auth/logout': { post: { summary: 'Revoke all of the user\'s tokens', security: auth, responses: { 204: { description: 'Logged out' }, ...errors(401) } } },
      '/api/me': {
        get: { summary: 'Current profile', security: auth, responses: { 200: ok('Profile'), ...errors(401) } },
        patch: { summary: 'Update profile and preferences', security: auth, requestBody: body({ type: 'object' }), responses: { 200: ok('Profile'), ...errors(400, 401) } },
      },
      '/api/restaurants': { get: { summary: 'Search restaurants (same filters as the search_restaurants MCP tool, as query params)', security: auth, responses: { 200: ok('Results'), ...errors(400, 401) } } },
      '/api/restaurants/{id}/menu': { get: { summary: 'Menu with per-dish eligibility', security: auth, parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: ok('Menu'), ...errors(401, 404) } } },
      '/api/cart': {
        get: { summary: 'View cart', security: auth, responses: { 200: ok('Cart'), ...errors(401) } },
        delete: { summary: 'Empty cart', security: auth, responses: { 200: ok('Empty cart'), ...errors(401) } },
      },
      '/api/cart/items': { post: { summary: 'Add / set / remove a cart item', security: auth, requestBody: body(js(addToCartInput)), responses: { 200: ok('Updated cart'), ...errors(400, 401, 404, 409, 422) } } },
      '/api/orders/preview': { post: { summary: 'Validate cart and issue a single-use confirmation ID', security: auth, responses: { 200: ok('Preview'), ...errors(401, 422) } } },
      '/api/orders': {
        post: { summary: 'Place the previewed order', security: auth, requestBody: body(js(placeOrderInput)), responses: { 201: ok('Order'), ...errors(400, 401, 409, 422) } },
        get: { summary: 'Order history (paginated)', security: auth, responses: { 200: ok('Orders'), ...errors(401) } },
      },
      '/api/orders/{id}': { get: { summary: 'Order details and events', security: auth, parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: ok('Order'), ...errors(401, 404) } } },
      '/api/orders/{id}/cancel': { post: { summary: 'Cancel (PLACED or ACCEPTED only)', security: auth, parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], requestBody: { content: { 'application/json': { schema: js(cancelOrderInput.omit({ order_id: true })) } } }, responses: { 200: ok('Cancelled order'), ...errors(401, 404, 409) } } },
      '/api/orders/{id}/stream': { get: { summary: 'Live order status (text/event-stream: snapshot, status, end)', security: auth, parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'SSE stream' }, ...errors(401, 404) } } },
      '/api/preferences/insights': { get: { summary: 'Preference memory from past orders', security: auth, responses: { 200: ok('Insights'), ...errors(401) } } },
      '/api/genie/suggestions': { get: { summary: 'Starter prompts shaped by time of day (IST) and current weather in the user\'s city', security: auth, responses: { 200: ok('Suggestions'), ...errors(401) } } },
      '/api/groups': { post: { summary: 'Start a group order for a restaurant (host)', security: auth, requestBody: body({ type: 'object', required: ['restaurant_id'], properties: { restaurant_id: { type: 'string' } } }), responses: { 201: ok('Group order'), ...errors(401, 404, 422) } } },
      '/api/groups/{code}/view': { post: { summary: 'Group order basket. Guests pass their participant_key in the body to see which items are theirs', parameters: [{ name: 'code', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: ok('Group order'), ...errors(404) } } },
      '/api/groups/{code}/menu': { get: { summary: 'Dishes friends can pick: only those that fit the host\'s diet and allergens', parameters: [{ name: 'code', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: ok('Menu'), ...errors(404) } } },
      '/api/groups/{code}/items': { post: { summary: 'Add a dish to the group basket (guest needs a name; the first add returns a participant_key)', parameters: [{ name: 'code', in: 'path', required: true, schema: { type: 'string' } }], requestBody: body({ type: 'object', required: ['dish_id'], properties: { dish_id: { type: 'string' }, quantity: { type: 'integer', minimum: 1, maximum: 20 }, name: { type: 'string' }, participant_key: { type: 'string' } } }), responses: { 201: ok('Group order'), ...errors(400, 404, 409, 422, 429) } } },
      '/api/groups/{code}/items/{itemId}/remove': { post: { summary: 'Remove your own item (the host can remove any)', parameters: [{ name: 'code', in: 'path', required: true, schema: { type: 'string' } }, { name: 'itemId', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: ok('Group order'), ...errors(403, 404, 409) } } },
      '/api/groups/{code}/checkout': { post: { summary: 'Host only: lock the group and move its dishes into the host\'s cart (all cart guardrails re-run); then use /api/orders/preview', security: auth, parameters: [{ name: 'code', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: ok('Cart and group'), ...errors(401, 403, 409, 422) } } },
      '/api/groups/{code}/reopen': { post: { summary: 'Host only: reopen a locked group for changes', security: auth, parameters: [{ name: 'code', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: ok('Group order'), ...errors(401, 403, 409) } } },
      '/api/genie/conversations': {
        get: { summary: 'List conversations', security: auth, responses: { 200: ok('Conversations'), ...errors(401) } },
        post: { summary: 'Start a conversation', security: auth, responses: { 201: ok('Conversation'), ...errors(401) } },
      },
      '/api/genie/conversations/{id}': {
        get: { summary: 'Conversation with messages and tool traces', security: auth, parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: ok('Conversation'), ...errors(401, 404) } },
        delete: { summary: 'Delete conversation', security: auth, parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 204: { description: 'Deleted' }, ...errors(401, 404) } },
      },
      '/api/genie/conversations/{id}/messages': {
        post: {
          summary: 'Send a message; the reply streams as SSE events: meta, text, tool, preview, cart, order, done, error',
          security: auth,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: body({ type: 'object', required: ['text'], properties: { text: { type: 'string', maxLength: 1000 } } }),
          responses: { 200: { description: 'text/event-stream' }, ...errors(400, 401, 404, 429, 503) },
        },
      },
      '/mcp': {
        post: {
          summary: 'MCP Streamable HTTP endpoint (JSON-RPC). Tools: ' + TOOLS.map((t) => t.name).join(', '),
          security: auth,
          responses: { 200: { description: 'JSON-RPC response' }, 401: { description: 'Missing or invalid bearer token' } },
        },
      },
    },
    'x-mcp-tools': TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: js(t.input) })),
  };
}

export function docsRouter(): Router {
  const r = Router();
  let cached: unknown = null;
  r.get('/openapi.json', (_req, res) => {
    cached ??= buildOpenApi();
    res.json(cached);
  });
  r.get('/docs', (_req, res) => {
    res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><title>Twiggy Genie API</title></head>
<body><script id="api-reference" data-url="/api/openapi.json"></script>
<script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference"></script></body></html>`);
  });
  return r;
}
