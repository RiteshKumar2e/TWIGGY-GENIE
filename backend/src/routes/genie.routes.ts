import { Router } from 'express';
import { z } from 'zod';
import { parse } from '../middleware/validate.js';
import { requireAuth, currentUser } from '../middleware/auth.js';
import { genieLimiter } from '../middleware/rateLimit.js';
import { AppError, isAppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { createConversation, deleteConversation, listConversations, loadConversation, messageJson } from '../services/conversation.service.js';
import { getProfile } from '../services/user.service.js';
import { ambientFor, suggestionsFor } from '../services/ambient.service.js';
import { assertGenieConfigured, runGenieTurn, type GenieEvent } from '../agent/genie.js';

const MessageBody = z.object({ text: z.string().trim().min(1, 'Message is empty').max(1000) });
const TitleBody = z.object({ title: z.string().trim().min(1).max(80).optional() });

export function genieRouter(): Router {
  const r = Router();
  r.use(requireAuth);

  /** Starter prompts for the empty chat, shaped by the time of day and the weather in the user's city. */
  r.get('/suggestions', async (req, res) => {
    const profile = await getProfile(currentUser(req).id);
    const ambient = await ambientFor(profile.city);
    res.json({ ...ambient, suggestions: suggestionsFor(ambient) });
  });

  r.get('/conversations', async (req, res) => res.json({ conversations: await listConversations(currentUser(req).id) }));

  r.post('/conversations', async (req, res) => {
    const b = parse(TitleBody, req.body ?? {});
    res.status(201).json(await createConversation(currentUser(req).id, b.title));
  });

  r.get('/conversations/:id', async (req, res) => {
    const { conv, messages, state } = await loadConversation(currentUser(req).id, String(req.params.id));
    res.json({
      id: conv.id,
      title: conv.title,
      awaiting_confirmation: state.pending ? { total: state.pending.total, high_value: state.pending.highValue, expires_at: state.pending.expiresAt } : null,
      messages: messages.map(messageJson),
    });
  });

  r.delete('/conversations/:id', async (req, res) => {
    await deleteConversation(currentUser(req).id, String(req.params.id));
    res.status(204).end();
  });

  /** One user turn, streamed back as Server-Sent Events. */
  r.post('/conversations/:id/messages', genieLimiter, async (req, res) => {
    const user = currentUser(req);
    const b = parse(MessageBody, req.body);
    assertGenieConfigured();
    await loadConversation(user.id, String(req.params.id)); // 404 before opening the stream

    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders?.();
    const abort = new AbortController();
    let open = true;
    res.on('close', () => {
      open = false;
      abort.abort();
    });
    const emit = (e: GenieEvent) => {
      if (open) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    };
    const heartbeat = setInterval(() => open && res.write(': ping\n\n'), 15000);
    try {
      await runGenieTurn({ userId: user.id, accessToken: req.accessToken ?? '', conversationId: String(req.params.id), text: b.text, emit, signal: abort.signal });
    } catch (e) {
      const code = isAppError(e) ? e.code : 'INTERNAL';
      const message = isAppError(e) ? e.message : 'Genie ran into a problem. Please try again.';
      if (!isAppError(e)) logger.error('genie.turn_failed', { error: e instanceof Error ? e.message : String(e), stack: e instanceof Error ? e.stack : undefined });
      emit({ type: 'error', code, message });
    } finally {
      clearInterval(heartbeat);
      if (open) res.end();
    }
  });

  return r;
}

export { AppError };
