import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { parse } from '../middleware/validate.js';
import { currentUser, optionalAuth, requireAuth } from '../middleware/auth.js';
import { searchRestaurants, getMenu } from '../services/catalog.service.js';
import { addToCart, clearCart, viewCart } from '../services/cart.service.js';
import { acknowledgeHighValueOrder, advanceDueOrders, cancelOrder, deleteOrder, lazySimulator, getOrderForUser, listEventsSince, listOrders, placeOrder, previewOrder } from '../services/order.service.js';
import { preferenceInsights } from '../services/insights.service.js';
import { reorder } from '../services/reorder.service.js';
import { computeTracking, getTracking, loadTrackingInputs, persistPosition, trackingEvents, type TrackingInputs, type TrackingView } from '../services/tracking.service.js';
import { addToCartInput, cancelOrderInput, getMenuInput, placeOrderInput, searchInput } from '../mcp/tools.js';
import { AppError } from '../lib/errors.js';
import { createIdSequence, parseLastEventId } from '../lib/sseIds.js';
import { within } from '../lib/within.js';
import { ADDRESS_LABELS, PAYMENT_METHODS } from '../db/schema.js';
import { createAddress, deleteAddress, listAddresses, selectAddress, updateAddress } from '../services/address.service.js';
import { checkout, payOnDelivery } from '../services/payment.service.js';

const AddressBody = z.object({
  label: z.enum(ADDRESS_LABELS),
  recipient_name: z.string().trim().min(1).max(80),
  phone: z.string().trim().regex(/^\+?[0-9][0-9 -]{6,18}$/, 'Enter a valid phone number.').nullish(),
  address_line: z.string().trim().min(5).max(300),
  city: z.string().trim().min(2).max(60),
  lat: z.number().min(-90).max(90).nullish(),
  lng: z.number().min(-180).max(180).nullish(),
  instructions: z.string().trim().max(200).nullish(),
  select: z.boolean().optional(),
}).refine((b) => (b.lat == null) === (b.lng == null), { message: 'Give both latitude and longitude, or neither.' });
const addressInput = (b: z.infer<typeof AddressBody>) => ({
  label: b.label, recipientName: b.recipient_name, phone: b.phone ?? null, addressLine: b.address_line, city: b.city,
  lat: b.lat ?? null, lng: b.lng ?? null, instructions: b.instructions ?? null,
});

/** Web checkout. No card, UPI or bank details exist in this schema, by design. */
const CheckoutBody = z.object({
  confirmation_id: z.string().min(10).max(100),
  payment_method: z.enum(PAYMENT_METHODS),
  expected_total: z.number().int().min(0),
  idempotency_key: z.string().trim().min(16).max(80).regex(/^[A-Za-z0-9_-]+$/),
  high_value_confirmed: z.boolean().optional(),
  simulate_failure: z.boolean().optional(),
}).strict();

/** Query strings arrive as strings: coerce, then reuse the exact MCP input schema. */
function coerceQuery(q: Request['query']): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(q)) {
    if (typeof v !== 'string' || v === '') continue;
    if (k === 'avoid_allergens') out[k] = v.split(',').map((s) => s.trim()).filter(Boolean);
    else if (k === 'eligible_only') out[k] = v === 'true';
    else if (/^(min_|max_|page)/.test(k)) out[k] = Number(v);
    else out[k] = v;
  }
  return out;
}

// SSE timing. Ticks recompute tracking; the heartbeat covers slow ticks; serverless streams end before
// the platform limit (vercel.json maxDuration 300 s) so the client reconnects cleanly.
const SSE_TICK_MS = 2_000;
const SSE_HEARTBEAT_MS = 15_000;
const SSE_RETRY_MS = 3_000;
const SSE_MAX_STREAM_MS = process.env.VERCEL ? 280_000 : 0;
/**
 * Database time one tick may wait for. Past it the tick goes on without (the query keeps running and
 * no second one is stacked on it): the rider is computed from the clock, so a slow or hung database
 * read must never freeze the live view while the heartbeat keeps the connection looking healthy.
 */
const SSE_DB_BUDGET_MS = 4_000;

export function commerceRouter(): Router {
  const r = Router();
  // Catalogue: public. Signed-in callers get results personalised to their profile.
  r.get('/restaurants', optionalAuth, async (req, res) => {
    const a = parse(searchInput, coerceQuery(req.query));
    res.json(
      await searchRestaurants(req.user?.id ?? null, {
        query: a.query, city: a.city, cuisine: a.cuisine, diet: a.diet, avoidAllergens: a.avoid_allergens,
        minPrice: a.min_price, maxPrice: a.max_price, maxPriceBand: a.max_price_band, minRating: a.min_rating,
        minSpice: a.min_spice, maxSpice: a.max_spice, maxEtaMinutes: a.max_eta_minutes, sortBy: a.sort_by,
        page: a.page, pageSize: a.page_size,
      }),
    );
  });

  r.get('/restaurants/:id/menu', optionalAuth, async (req, res) => {
    const a = parse(getMenuInput, { ...coerceQuery(req.query), restaurant_id: req.params.id });
    res.json(await getMenu(req.user?.id ?? null, a.restaurant_id, { eligibleOnly: a.eligible_only, query: a.query, diet: a.diet, avoidAllergens: a.avoid_allergens }));
  });

  // Everything below handles a customer's own cart and orders: account required, always.
  r.use(requireAuth);

  r.get('/cart', async (req, res) => res.json(await viewCart(currentUser(req).id)));

  r.post('/cart/items', async (req, res) => {
    const a = parse(addToCartInput, req.body);
    res.json(
      await addToCart(currentUser(req).id, {
        dishId: a.dish_id, quantity: a.quantity, mode: a.mode, replaceCart: a.replace_cart,
        maxTotal: a.max_total, diet: a.diet, avoidAllergens: a.avoid_allergens,
      }),
    );
  });

  r.delete('/cart', async (req, res) => res.json(await clearCart(currentUser(req).id)));

  r.post('/orders/preview', async (req, res) => res.json(await previewOrder(currentUser(req).id)));

  r.post('/orders/confirmations/:confirmationId/high-value-ack', async (req, res) => {
    const params = parse(z.object({ confirmationId: z.string().min(10).max(100) }), req.params);
    await acknowledgeHighValueOrder(currentUser(req).id, params.confirmationId);
    res.json({ acknowledged: true });
  });

  r.post('/orders', async (req, res) => {
    const a = parse(placeOrderInput, req.body);
    res.status(201).json(await placeOrder(currentUser(req).id, { confirmationId: a.confirmation_id, highValueConfirmed: a.high_value_confirmed === true, payment: { method: 'cod_demo', channel: 'web' } }));
  });

  /** Checkout with a demo payment method. Same confirmation rules as place_order, plus total and idempotency checks. */
  r.post('/checkout/place', async (req, res) => {
    const b = parse(CheckoutBody, req.body);
    const out = await checkout(currentUser(req).id, {
      confirmationId: b.confirmation_id, method: b.payment_method, expectedTotal: b.expected_total,
      idempotencyKey: b.idempotency_key, highValueConfirmed: b.high_value_confirmed === true, simulateFailure: b.simulate_failure === true,
    });
    res.status(out.replayed ? 200 : 201).json(out);
  });

  // Saved delivery addresses: the caller's own only.
  r.get('/addresses', async (req, res) => res.json(await listAddresses(currentUser(req).id)));
  r.post('/addresses', async (req, res) => {
    const b = parse(AddressBody, req.body);
    res.status(201).json(await createAddress(currentUser(req).id, addressInput(b), b.select !== false));
  });
  r.put('/addresses/:id', async (req, res) => {
    const b = parse(AddressBody, req.body);
    res.json(await updateAddress(currentUser(req).id, String(req.params.id), addressInput(b)));
  });
  r.post('/addresses/:id/select', async (req, res) => res.json(await selectAddress(currentUser(req).id, String(req.params.id))));
  r.delete('/addresses/:id', async (req, res) => res.json(await deleteAddress(currentUser(req).id, String(req.params.id))));

  r.get('/orders', async (req, res) => {
    const q = parse(z.object({ page: z.coerce.number().int().min(1).max(1000).default(1), page_size: z.coerce.number().int().min(1).max(50).default(20) }), req.query);
    res.json(await listOrders(currentUser(req).id, q.page, q.page_size));
  });

  r.get('/orders/:id', async (req, res) => res.json(await getOrderForUser(currentUser(req).id, String(req.params.id))));

  r.post('/orders/:id/cancel', async (req, res) => {
    const a = parse(cancelOrderInput, { ...(req.body ?? {}), order_id: req.params.id });
    res.json(await cancelOrder(currentUser(req).id, a.order_id, a.reason));
  });

  /** Reorder: each line goes back through add_to_cart, so today's prices, availability and rules apply. */
  /** Cash on Delivery demo: the rider has arrived and the demo QR paid itself. Delivered COD orders only. */
  r.post('/orders/:id/pay-on-delivery', async (req, res) => res.json(await payOnDelivery(currentUser(req).id, String(req.params.id))));

  /** Removes a finished order from the user's history. Active orders get 409 ORDER_ACTIVE. */
  r.delete('/orders/:id', async (req, res) => res.json(await deleteOrder(currentUser(req).id, String(req.params.id))));

  r.post('/orders/:id/reorder', async (req, res) => {
    const b = parse(z.object({ replace_cart: z.boolean().optional() }), req.body ?? {});
    res.json(await reorder(currentUser(req).id, String(req.params.id), { replaceCart: b.replace_cart }));
  });

  /** Delivery tracking snapshot (simulated rider). Owner only; other users get 404 like unknown ids. */
  r.get('/orders/:id/tracking', async (req, res) => {
    res.json(await getTracking(currentUser(req).id, String(req.params.id)));
  });

  /**
   * Live order tracking (SSE). Backed by the order_events table, so it works across instances.
   *
   * Resilience: a `retry:` hint, an `id:` on every event (= the tracking `seq`, strictly increasing per
   * stream and above a reconnecting client's Last-Event-ID header / ?last_event_id=), a full snapshot on
   * every (re)connect (positions are recomputed from the clock, so nothing has to be replayed), a
   * keep-alive comment every 2 s tick plus a heartbeat even when a tick is slow, ONE timer chain per
   * connection, cleared on close. On serverless hosts the stream ends itself before the function limit
   * so clients reconnect cleanly instead of being cut mid-event.
   */
  r.get('/orders/:id/stream', async (req: Request, res: Response) => {
    const userId = currentUser(req).id;
    const orderId = String(req.params.id);
    const initial = await getOrderForUser(userId, orderId); // ownership check before streaming
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    let closed = false;
    const nextId = createIdSequence(parseLastEventId(req.get('last-event-id'), req.query.last_event_id));
    let lastWriteAt = Date.now();
    const write = (chunk: string) => {
      if (closed || res.writableEnded || res.destroyed) return;
      res.write(chunk);
      lastWriteAt = Date.now();
    };
    const send = (event: string, data: unknown, id = nextId()) => write(`id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    write(`retry: ${SSE_RETRY_MS}\n\n`);
    send('snapshot', initial);
    // ?tracking=1 adds typed delivery events (DELIVERY_STARTED, RIDER_LOCATION_UPDATED, ETA_UPDATED, RIDER_AT_DOOR, HANDOVER_UPDATED,
    // DELIVERY_COMPLETED, DELIVERY_CANCELLED) to the same authenticated stream: no second channel.
    const withTracking = req.query.tracking === '1';
    let tInputs: TrackingInputs | null = null;
    let tPrev: TrackingView | null = null;
    let tLoadedAt = 0;
    /** A reload still running past its budget, and its answer once in: used, never discarded, never stacked. */
    let loading: Promise<TrackingInputs> | null = null;
    let late: TrackingInputs | null = null;
    let wantReload = false;
    const emitTracking = async (reload: boolean) => {
      if (!withTracking) return;
      // Reload on status changes, and every 30 s while the map still lacks a route or destination.
      const incomplete = tInputs !== null && (!tInputs.route || !tInputs.destination);
      const adopt = (next: TrackingInputs) => {
        tInputs = next;
        tLoadedAt = Date.now();
        // A newly available route changes the whole view: send a fresh snapshot.
        if (incomplete && next.route) tPrev = null;
      };
      if (late) {
        adopt(late);
        late = null;
      }
      if (reload) wantReload = true;
      if (!loading && (wantReload || !tInputs || (incomplete && Date.now() - tLoadedAt > 30_000))) {
        const p = loadTrackingInputs(userId, orderId);
        loading = p;
        wantReload = false;
        p.then(
          (v) => {
            if (loading === p) late = v; // taken now (below) or by a later tick
          },
          () => {
            if (loading === p) wantReload = true; // try again next tick
          },
        ).finally(() => {
          if (loading === p) loading = null;
        });
      }
      if (loading) {
        // The first load is awaited in full; later ones get the tick's budget (cached inputs
        // meanwhile: positions still come from the clock).
        const got = tInputs ? await within(loading, SSE_DB_BUDGET_MS) : { value: await loading };
        if (got) {
          late = null;
          adopt(got.value);
        }
      }
      if (!tInputs) return;
      const now = Date.now();
      // One id per computation: the view's seq, its events' seq and their SSE ids are the same number.
      const seq = nextId(now);
      const view = { ...computeTracking(tInputs, now), seq };
      if (!tPrev) send('tracking', { type: 'SNAPSHOT', tracking: view }, seq);
      for (const ev of trackingEvents(tPrev, view)) send('tracking', ev, seq);
      tPrev = view;
      // Not awaited: a slow write must not hold up the next tick (it logs its own failures).
      void persistPosition(view).catch(() => {});
    };
    try {
      await emitTracking(true);
    } catch {
      send('error', { message: 'Tracking is temporarily unavailable.' });
    }
    if (['DELIVERED', 'CANCELLED'].includes(initial.status)) {
      send('end', { order_id: orderId });
      closed = true;
      res.end();
      return;
    }
    let since = Math.max(0, ...initial.events.map((e) => Date.parse(e.at)));
    const openedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** The tick's database work while it is still running (possibly past its budget). */
    let dbWork: Promise<unknown> | null = null;
    // Heartbeat independent of tick latency (a slow database read must not let proxies idle the
    // connection out). One interval per connection, cleared on close.
    const heartbeat = setInterval(() => {
      if (Date.now() - lastWriteAt >= SSE_HEARTBEAT_MS) write(': heartbeat\n\n');
    }, SSE_HEARTBEAT_MS);
    const finish = () => {
      if (closed) return;
      closed = true;
      if (timer) clearTimeout(timer);
      clearInterval(heartbeat);
      if (!res.writableEnded) res.end();
    };
    const tick = async () => {
      if (closed) return;
      try {
        // Status events (and the lazy simulator) need the database: bounded, and never stacked on a
        // query still running from an earlier tick. Missed events are picked up by a later tick.
        let events: Awaited<ReturnType<typeof listEventsSince>> = [];
        if (!dbWork) {
          const work = (async () => {
            if (lazySimulator) await advanceDueOrders(undefined, [orderId]);
            return listEventsSince(userId, orderId, since);
          })();
          dbWork = work;
          void work.catch(() => {}).finally(() => {
            if (dbWork === work) dbWork = null;
          });
          const got = await within(work, SSE_DB_BUDGET_MS);
          if (got) events = got.value;
        }
        for (const e of events) {
          since = Math.max(since, e.createdAt);
          send('status', { order_id: orderId, status: e.status, at: new Date(e.createdAt).toISOString(), note: e.note });
        }
        // A status change reloads tracking inputs (dispatch time, destination freeze); between
        // changes the rider is recomputed from the cached route with no database reads.
        await emitTracking(events.length > 0);
        if (events.length && ['DELIVERED', 'CANCELLED'].includes(events.at(-1)!.status)) {
          send('end', { order_id: orderId });
          finish();
          return;
        }
        write(': keep-alive\n\n');
      } catch (e) {
        send('error', { message: e instanceof AppError ? e.message : 'Tracking interrupted.' });
      }
      if (closed) return;
      // Serverless: end before the platform cuts the function; the client reconnects (Last-Event-ID).
      if (SSE_MAX_STREAM_MS > 0 && Date.now() - openedAt >= SSE_MAX_STREAM_MS) {
        send('reconnect', { order_id: orderId, after_ms: SSE_RETRY_MS });
        finish();
        return;
      }
      timer = setTimeout(() => void tick(), SSE_TICK_MS);
    };
    timer = setTimeout(() => void tick(), SSE_TICK_MS);
    // res 'close' fires when the client goes away (or the response ends); req 'close' can fire as soon
    // as the request body is read on newer Node versions, so it is not used here.
    res.on('close', finish);
  });

  r.get('/preferences/insights', async (req, res) => res.json(await preferenceInsights(currentUser(req).id)));

  return r;
}
