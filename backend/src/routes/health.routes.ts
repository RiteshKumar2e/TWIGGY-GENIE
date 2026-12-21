import { Router } from 'express';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { env } from '../config/env.js';

export function healthRouter(): Router {
  const r = Router();
  r.get('/health', (_req, res) => res.json({ status: 'ok', service: 'twiggy-genie-backend', time: new Date().toISOString() }));
  r.get('/health/ready', async (_req, res) => {
    try {
      const row = await db.get<{ restaurants: number; dishes: number }>(
        sql`select (select count(*) from restaurants) as restaurants, (select count(*) from dishes) as dishes`,
      );
      res.json({
        status: 'ready',
        database: 'turso',
        dataset: row,
        genie: { provider: env.LLM_PROVIDER, configured: Boolean(env.LLM_PROVIDER === 'groq' ? env.GROQ_API_KEY : env.GOOGLE_GENERATIVE_AI_API_KEY) },
        simulator: { enabled: env.SIMULATOR_ENABLED, step_seconds: env.SIMULATOR_STEP_SECONDS },
      });
    } catch {
      res.status(503).json({ status: 'unavailable', database: 'unreachable' });
    }
  });
  return r;
}
