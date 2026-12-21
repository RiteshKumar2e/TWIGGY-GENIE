import express, { type Express } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { env, forceHttps } from './config/env.js';
import { apiLimiter } from './middleware/rateLimit.js';
import { errorHandler, notFound, requestId } from './middleware/errors.js';
import { authRouter } from './routes/auth.routes.js';
import { commerceRouter } from './routes/commerce.routes.js';
import { genieRouter } from './routes/genie.routes.js';
import { healthRouter } from './routes/health.routes.js';
import { docsRouter } from './routes/docs.routes.js';
import { publicRouter } from './routes/public.routes.js';
import { mcpRouter } from './mcp/router.js';
import { adminRouter } from './routes/admin.routes.js';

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

  app.use(healthRouter());

  // MCP: any origin may call it (MCP Inspector, desktop clients); every call needs a bearer token.
  app.use(
    '/mcp',
    cors({ origin: true, exposedHeaders: ['Mcp-Session-Id', 'WWW-Authenticate'], allowedHeaders: ['Content-Type', 'Authorization', 'Mcp-Session-Id', 'Mcp-Protocol-Version', 'Last-Event-ID'] }),
    mcpRouter(),
  );

  app.use('/api', webCors, express.json({ limit: '32kb' }), apiLimiter);
  app.use('/api', docsRouter());
  app.use('/api', publicRouter());
  app.use('/api', authRouter());
  app.use('/api/admin', webCors, adminRouter());
  app.use('/api/genie', genieRouter());
  app.use('/api', commerceRouter());

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
