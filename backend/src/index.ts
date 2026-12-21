import { env } from './config/env.js';
import { createApp } from './app.js';
import { logger } from './lib/logger.js';
import { advanceDueOrders } from './services/order.service.js';

const app = createApp();
const server = app.listen(env.PORT, () => {
  logger.info('server.started', { port: env.PORT, env: env.NODE_ENV, mcp: '/mcp' });
});
// Long Genie/SSE responses must not be cut by Node's default timeouts.
server.requestTimeout = 0;
server.headersTimeout = 65_000;
server.keepAliveTimeout = 61_000;

let simTimer: NodeJS.Timeout | null = null;
let ticking = false;
if (env.SIMULATOR_ENABLED) {
  simTimer = setInterval(() => {
    if (ticking) return;
    ticking = true;
    advanceDueOrders()
      .then((n) => n && logger.info('simulator.advanced', { orders: n }))
      .catch((e) => logger.warn('simulator.tick_failed', { error: String(e) }))
      .finally(() => (ticking = false));
  }, env.SIMULATOR_TICK_SECONDS * 1000);
}

const shutdown = (signal: string) => {
  logger.info('server.stopping', { signal });
  if (simTimer) clearInterval(simTimer);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
