import { Router, type Request, type Response, type NextFunction } from 'express';
import '../middleware/auth.js';
import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { authenticate } from '../services/user.service.js';
import { isAppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { buildMcpServer } from './server.js';
import { mcpLimiter } from '../middleware/rateLimit.js';

const jsonRpcError = (res: Response, status: number, code: number, message: string) =>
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
    req.auth = { token, clientId: user.id, scopes: ['twiggy:order'], extra: { userId: user.id, kind: user.kind } };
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
  r.get('/', notAllowed);
  r.delete('/', notAllowed);
  return r;
}
