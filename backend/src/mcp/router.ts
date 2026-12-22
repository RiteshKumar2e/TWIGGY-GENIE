import { Router, type Request, type Response, type NextFunction } from 'express';
import '../middleware/auth.js';
import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { authenticate } from '../services/user.service.js';
import { isAppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { buildMcpServer } from './server.js';
import { mcpLimiter } from '../middleware/rateLimit.js';

const MCP_INFO_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Twiggy MCP server</title>
<style>body{font:16px/1.55 system-ui,sans-serif;max-width:680px;margin:40px auto;padding:0 20px;color:#26342b;background:#fbfaf6}
h1{font-size:24px;margin:0 0 4px}code,pre{font:14px ui-monospace,Consolas,monospace;background:#eef1ea;border-radius:6px}
code{padding:1px 5px}pre{padding:12px 14px;overflow-x:auto}.ok{display:inline-block;color:#3f6b4a;font-weight:600;margin-bottom:16px}
a{color:#3f6b4a}</style></head><body>
<h1>Twiggy MCP server</h1>
<div class="ok">● Running · Streamable HTTP · 8 tools</div>
<p>This endpoint is for MCP clients (MCP Inspector, Claude Desktop, Cursor), not for browsers. Clients talk to it with <code>POST</code> and a bearer token.</p>
<p><b>1. Get a test token</b></p>
<pre>curl -X POST https://twiggy-backend.vercel.app/api/eval/token \\
  -H "Content-Type: application/json" \\
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'</pre>
<p><b>2. Connect</b>: in MCP Inspector choose <i>Streamable HTTP</i>, URL <code>https://twiggy-backend.vercel.app/mcp</code>, and header <code>Authorization: Bearer &lt;token&gt;</code>.</p>
<p><b>Tools</b>: <code>search_restaurants</code>, <code>get_menu</code>, <code>add_to_cart</code>, <code>view_cart</code>, <code>preview_order</code>, <code>place_order</code>, <code>track_order</code>, <code>cancel_order</code>.</p>
<p>API reference: <a href="/api/docs">/api/docs</a></p>
</body></html>`;

const jsonRpcError =(res: Response, status: number, code: number, message: string) =>
  res.status(status).json({ jsonrpc: '2.0', error: { code, message }, id: null });

/** Bearer authentication for MCP. Attaches the verified identity as MCP AuthInfo. */
async function mcpAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match?.[1]) {
    res.setHeader('WWW-Authenticate', 'Bearer realm="twiggy-mcp", error="invalid_request", error_description="Missing bearer token"');
    return jsonRpcError(res, 401, -32001, 'Missing bearer token.');
  }
  try {
    const token = match[1].trim();
    const user = await authenticate(token);
    // X-Twiggy-Client only labels the admin guardrail monitor (Genie vs. other MCP clients); it grants nothing.
    const client = req.get('x-twiggy-client') === 'genie' ? 'genie' : 'mcp';
    req.auth = { token, clientId: user.id, scopes: ['twiggy:order'], extra: { userId: user.id, kind: user.kind, client } };
    next();
  } catch (e) {
    const msg = isAppError(e) ? e.message : 'Invalid token.';
    res.setHeader('WWW-Authenticate', `Bearer realm="twiggy-mcp", error="invalid_token", error_description="${msg.replace(/"/g, '')}"`);
    return jsonRpcError(res, 401, -32001, msg);
  }
}

export function mcpRouter(): Router {
  const r = Router();
  r.use(express.json({ limit: '64kb' }));

  r.post('/', mcpLimiter, mcpAuth, async (req: Request, res: Response) => {
    const server = buildMcpServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close().catch((error: unknown) => {
        logger.warn('mcp.transport_close_failed', { error: error instanceof Error ? error.message : String(error) });
      });
      void server.close().catch((error: unknown) => {
        logger.warn('mcp.server_close_failed', { error: error instanceof Error ? error.message : String(error) });
      });
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      logger.error('mcp.request_failed', { error: e instanceof Error ? e.message : String(e) });
      if (!res.headersSent) jsonRpcError(res, 500, -32603, 'Internal server error.');
    }
  });

  // Stateless server: no standalone SSE stream and no sessions to delete.
  const notAllowed = (_req: Request, res: Response) => {
    res.setHeader('Allow', 'POST');
    jsonRpcError(res, 405, -32000, 'Method not allowed. This MCP server is stateless; use POST.');
  };
  // A person opening /mcp in a browser gets a short guide; MCP clients (which ask for an SSE
  // stream or JSON) still get the spec's 405, because this stateless server has no GET stream.
  r.get('/', (req, res) => {
    const accept = req.headers.accept ?? '';
    if (accept.includes('text/html') && !accept.includes('text/event-stream')) {
      res.type('html').send(MCP_INFO_PAGE);
      return;
    }
    notAllowed(req, res);
  });
  r.delete('/', notAllowed);
  return r;
}
