import express, { type Express, type RequestHandler } from 'express';
import cors from 'cors';
import helmetModule, { type HelmetOptions } from 'helmet';
import { env, forceHttps } from './config/env.js';
import { apiLimiter } from './middleware/rateLimit.js';
import { errorHandler, notFound, requestId } from './middleware/errors.js';
import { authRouter } from './routes/auth.routes.js';
import { commerceRouter } from './routes/commerce.routes.js';
import { genieRouter } from './routes/genie.routes.js';
import { healthRouter } from './routes/health.routes.js';
import { docsRouter } from './routes/docs.routes.js';
import { mcpRouter } from './mcp/router.js';
import { adminRouter } from './routes/admin.routes.js';
import { groupRouter } from './routes/group.routes.js';

// helmet ships ESM + CJS typings. Vercel's compiler resolves the CJS ones, where the default import is the
// module namespace rather than the function, so unwrap `.default` when present (the runtime value has both).
const helmet = ((helmetModule as unknown as { default?: unknown }).default ?? helmetModule) as (options?: Readonly<HelmetOptions>) => RequestHandler;

export function createApp(): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY);
  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(requestId);

  // HTTPS only in production. Health checks come from the platform over the private network, so they stay reachable.
  if (forceHttps) {
    app.use((req, res, next) => {
      if (req.secure || req.path.startsWith('/health')) return next();
      res.redirect(308, `https://${req.get('host')}${req.originalUrl}`);
    });
  }

  const allowed = env.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
  const webCors = cors({
    origin: (origin, cb) => cb(null, !origin || allowed.includes('*') || allowed.includes(origin)),
    credentials: false,
    exposedHeaders: ['X-Request-Id'],
  });

  // Root: a small service index so the bare backend URL does not 404.
  app.get('/', (_req, res) =>
    res.json({ service: 'twiggy-genie-backend', status: 'ok', health: '/health', docs: '/api/docs', openapi: '/api/openapi.json', mcp: '/mcp' }),
  );
  app.use(healthRouter());

  // MCP: any origin may call it (MCP Inspector, desktop clients); every call needs a bearer token.
  app.use(
    '/mcp',
    cors({ origin: true, exposedHeaders: ['Mcp-Session-Id', 'WWW-Authenticate'], allowedHeaders: ['Content-Type', 'Authorization', 'Mcp-Session-Id', 'Mcp-Protocol-Version', 'Last-Event-ID'] }),
    mcpRouter(),
  );

  app.use('/api', webCors, express.json({ limit: '32kb' }), apiLimiter);
  app.use('/api', docsRouter());
  app.use('/api', authRouter());
  app.use('/api/admin', webCors, adminRouter());
  app.use('/api/genie', genieRouter());
  // Before the commerce router, whose account guard covers everything mounted after it.
  app.use('/api/groups', groupRouter());
  app.use('/api', commerceRouter());

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
