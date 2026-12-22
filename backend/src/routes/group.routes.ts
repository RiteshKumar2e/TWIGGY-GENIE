import { Router, type Request } from 'express';
import { z } from 'zod';
import { parse } from '../middleware/validate.js';
import { currentUser, optionalAuth, requireAuth } from '../middleware/auth.js';
import { genieLimiter } from '../middleware/rateLimit.js';
import { addGroupItem, checkoutGroup, createGroup, groupMenu, removeGroupItem, reopenGroup, viewGroup, type Participant } from '../services/group.service.js';

const Code = z.object({ code: z.string().regex(/^[A-Za-z0-9_-]{10,40}$/, 'Invalid group link') });
const ParticipantKey = z.string().regex(/^gpk_[A-Za-z0-9_-]{20,60}$/).optional();
const CreateBody = z.object({ restaurant_id: z.string().min(1).max(64) });
const AddBody = z.object({
  dish_id: z.string().min(1).max(64),
  quantity: z.number().int().min(1).max(20).default(1),
  name: z.string().max(60).optional(),
  participant_key: ParticipantKey,
});
const RemoveBody = z.object({ participant_key: ParticipantKey });

/** Signed-in callers are identified by their token; guests by the key they got on their first add. */
const who = (req: Request, key?: string): Participant => ({ userId: req.user?.id ?? null, key: key ?? null });

export function groupRouter(): Router {
  const r = Router();

  r.post('/', requireAuth, async (req, res) => {
    const b = parse(CreateBody, req.body);
    res.status(201).json(await createGroup(currentUser(req).id, b.restaurant_id));
  });

  // The view is a POST so a guest's participant key travels in the body, never in a URL or log line.
  r.post('/:code/view', optionalAuth, async (req, res) => {
    const { code } = parse(Code, req.params);
    const b = parse(RemoveBody, req.body ?? {});
    res.json(await viewGroup(code, who(req, b.participant_key)));
  });

  r.get('/:code/menu', async (req, res) => {
    const { code } = parse(Code, req.params);
    res.json(await groupMenu(code));
  });

  // Guests can write here, so this shares the tighter Genie limit.
  r.post('/:code/items', genieLimiter, optionalAuth, async (req, res) => {
    const { code } = parse(Code, req.params);
    const b = parse(AddBody, req.body);
    res.status(201).json(await addGroupItem(code, who(req, b.participant_key), { dishId: b.dish_id, quantity: b.quantity, name: b.name }));
  });

  r.post('/:code/items/:itemId/remove', optionalAuth, async (req, res) => {
    const { code } = parse(Code, req.params);
    const b = parse(RemoveBody, req.body ?? {});
    res.json(await removeGroupItem(code, who(req, b.participant_key), String(req.params.itemId)));
  });

  r.post('/:code/checkout', requireAuth, async (req, res) => {
    const { code } = parse(Code, req.params);
    res.json(await checkoutGroup(code, currentUser(req).id));
  });

  r.post('/:code/reopen', requireAuth, async (req, res) => {
    const { code } = parse(Code, req.params);
    res.json(await reopenGroup(code, currentUser(req).id));
  });

  return r;
}
