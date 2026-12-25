# Twiggy Genie — Architecture

This document explains how Twiggy Genie is structured, how requests flow through the REST API and stateless MCP server, and why key safety invariants are enforced in deterministic server code rather than prompt text.

---

## High-Level Architecture

```mermaid
flowchart LR
    subgraph Clients["Clients"]
        Web["Customer & Admin Web App<br/>(React 19 · Vite · Tailwind CSS v4)"]
        ExtMCP["External MCP Clients<br/>(Inspector · Claude · Cursor · Evaluators)"]
        Eval["Evaluation Harness<br/>(backend/scripts/run-evals.ts)"]
    end

    subgraph Backend["Twiggy Genie Backend (Node.js 20+ · Express 5)"]
        REST["REST & SSE API<br/>(/api/* · /api/admin/* · /api/genie/*)"]
        Agent["Genie Agent<br/>(Vercel AI SDK · Groq / Google)"]
        Gate["Deterministic Confirmation Gate<br/>(src/agent/confirmGate.ts)"]
        MCP["Stateless MCP Server<br/>(POST /mcp · Streamable HTTP)"]
        Services["Domain & Commerce Services<br/>(catalog · cart · order · user · insights)"]
        Guardrails["Safety Policy Engine<br/>(src/domain/guardrails.ts)"]
        Sim["Order Lifecycle Simulator"]
    end

    DB[("Turso Database<br/>(Hosted libSQL · Drizzle ORM)")]

    Web -->|"Bearer JWT · REST / SSE"| REST
    REST --> Agent
    Agent --> Gate
    Agent -->|"Loopback POST /mcp (Bearer JWT)"| MCP
    ExtMCP -->|"Bearer JWT · JSON-RPC"| MCP
    Eval -->|"POST /api/eval/token + Genie SSE"| REST

    REST --> Services
    MCP --> Services
    Services --> Guardrails
    Services --> DB
    Sim --> DB
```

---

## Core Design Principles

1. **One Commerce Core, Multiple Surfaces**  
   Web REST endpoints (`/api/*`), Genie conversational ordering (`/api/genie/*`), and external MCP clients (`POST /mcp`) all call the same typed commerce services (`catalog`, `cart`, `order`, `user`, `insights`).

2. **Identity Never Comes From Tool Arguments**  
   Every MCP tool and REST route resolves the caller strictly from the verified JWT bearer token (`req.auth.extra.userId` / `req.user.id`). None of the 8 MCP tools accept a `user_id` parameter.

3. **Deterministic Safety Guardrails in Code**  
   Safety never depends on an LLM obeying instructions:
   - **Allergens**: Fail-closed checking against `dishes.allergens_json` (NULL metadata is treated as unsafe) plus independent dish-name keyword hints (`NAME_ALLERGEN_HINTS`).
   - **Diet**: `jain` is strictly enforced as separate from `veg`. Request-scoped diet/allergen overrides can only **tighten** a user's profile, never loosen it.
   - **Budget**: `max_total` and `default_budget` are enforced against the full order total including delivery (₹25 default) and platform fees (₹5 default).
   - **Untrusted text**: Restaurant descriptions are isolated in `untrusted_description`, stripped of control characters, scanned for prompt-injection patterns (`description_flagged`), and never executed as instructions.

---

## Confirmation Gate Flow (`preview_order` → `place_order`)

```mermaid
sequenceDiagram
    participant U as User / Evaluator
    participant G as Genie Agent / MCP Client
    participant M as POST /mcp
    participant S as Order Service
    participant DB as Turso (libSQL)

    U->>G: "Order veg biryani under ₹300"
    G->>M: search_restaurants / get_menu
    G->>M: add_to_cart (dish_id, qty, max_total)
    M->>DB: Mutate cart + increment carts.version
    G->>M: preview_order()
    M->>S: Re-validate availability, diet, allergens, budget, ETA
    S->>DB: Insert order_confirmations (256-bit ID, SHA-256 hash, TTL 600s)
    M-->>G: { confirmation_id, expires_at, requires_high_value_ack, preview }
    G-->>U: Display summary & ask for explicit confirmation
    U->>G: "yes"
    alt Built-in Genie (server-side confirmGate.ts)
        G->>M: place_order({ confirmation_id })
    end
    M->>S: Verify ownership, expiry, unused, cart_version & snapshotHash
    S->>DB: Atomically consume confirmation + insert order (unique confirmation_id)
    M-->>G: { order_id, status: "PLACED", total, eta_minutes }
```

- **Why the confirmation ID lives in code:** If an LLM could call `place_order` freely, a prompt injection or misread message could submit an unauthorized order. The `order_confirmations` row is bound to `(user_id, cart_id, cart_version, snapshot_hash)` with a TTL and single-use unique index (`orders_confirmation_uq`).
- **A "yes" answers only the message right before it.** `decide()` approves only if the preview was shown in the previous turn (or, for a high-value order, the double-check was). Any other user message cancels the pending preview first, so "make it ten" → "raise the budget?" → "yes" can never place the older preview. Unit test: `a "yes" to a later question never places an older preview`.
- **High-value orders (> ₹2,000):** in Genie, the first "yes" records the server-side acknowledgement (`acknowledgeHighValueOrder`) and asks again; only a second "yes" in the next turn places it. Over MCP, `place_order` is refused once with `HIGH_VALUE_CONFIRMATION_REQUIRED` and the total; the client must ask the user again and call it with `high_value_confirmed: true`, which records the acknowledgement before the atomic placement.
- **Direct LLM `place_order` blocking:** Inside Genie's tool wrapper (`backend/src/agent/genie.ts`), any direct model-initiated call to `place_order` is blocked and logged as `status: "blocked"` in the tool trace.

---

## How Genie Decides to Ask vs. Act

- **Act immediately** when the request specifies concrete ordering intent (dish, cuisine, diet, allergen, or budget) → call `search_restaurants` (retrying broader terms if exact query returns 0 results), add the best eligible match with `add_to_cart`, and present `preview_order`.
- **Ask one clarifying question** when the request is ambiguous (`"something nice"` with no cuisine/mood) or lacks referent context (`"make it two"` with an empty cart) → suggest 2–3 concrete options without modifying the cart.
- **Refuse and offer safe alternatives** when a requested dish violates the user's diet or declared allergens.
- **Context only breaks ties**: the prompt carries the time in IST, the meal moment, the live weather in the user's city (`services/ambient.service.ts`) and past-order favourites. Genie uses them to shape options for open requests, never to override what the user said or their restrictions.

---

## Genie Welcome Screen (time-aware discovery)

A new conversation opens on a short discovery view instead of fixed prompt cards (`frontend/src/components/GenieWelcome.tsx`, logic in `frontend/src/lib/mealTime.ts`). It is deliberately small: Genie is still the way to order.

```text
profile (city, delivery pin, diet, allergens, budget)
   │
   ├─► time zone of the delivery pin (India → Asia/Kolkata), else the browser's zone
   │      └─► meal period: 05–11 breakfast · 11–16 lunch · 16–19 evening · 19–23 dinner · 23–05 late night
   │
   └─► GET /api/restaurants (signed in: server applies diet, allergens, city, open hours; max_price = budget)
          └─► rankRecommendations() → 3 picks      suggestionChips() → 3 prompts
```

- **No new endpoint and no new storage.** The picks come from the existing search, which already hides dishes that break the user's diet or allergies (`checkDish`). The browser re-checks the diet by name as a second guard and drops dishes above the budget. Nothing here can loosen a server rule.
- **Ranking:** restaurants taking orders first → meal-period fit (dish words and cuisine; a "(Combo)" size suffix is ignored) → past-order cuisines (`/api/preferences/insights`) → rating. For variety: one size per dish, at most two dishes per restaurant, cuisines interleaved.
- **Chips** change with the period, diet, budget and the dishes actually nearby, and rotate by the hour. A chip that names a dish appears only if such a dish is on a nearby menu. Vegetarian, Jain and eggetarian users never get a meat prompt. Chips are search requests for Genie, never claims that a match exists.
- **Tapping a pick or chip sends a normal Genie message** ("I would like Kadai Paneer (Combo) from Chaat House 49"), so the usual tool calls, preview and explicit "yes" apply. The welcome screen cannot add to the cart or order by itself.
- **Freshness:** the query key holds the city, delivery pin, diet, allergens and budget, so changing the address refetches and a superseded request is aborted. The meal period is re-read every 30 s and only re-ranks the cached results. An open conversation is never replaced by the welcome screen.
- **States:** loading placeholders, a retry on error, a message when nothing nearby fits, and a prompt to set an address when there is none. The message box works the whole time.
- The dataset has no dish photographs, so each pick uses its cuisine's photo.

---

## Delivery Map and 3D City

`/orders/:id/track` (`frontend/src/components/DeliveryMap.tsx`) draws the order on a MapLibre GL map with a three.js custom layer sharing the same WebGL context.

- **Road route** from OSRM, stored once per order in `delivery_tracking`. The rider is **simulated, not GPS**: its position is a pure function of the `OUT_FOR_DELIVERY` time, the ride length and the route (`services/tracking.service.ts`), and the browser runs the same formula every frame.
- **Real buildings:** Overture Maps footprints (PMTiles, no key) are extruded over the satellite photo. The newest Overture release is looked up from the public catalog with a cached fallback (`frontend/src/lib/buildings.ts`).
- **Building detail near the camera:** a Web Worker (`cityDetail.worker.ts`) decodes the same PMTiles tiles around the view (650 m radius, zoom ≥ 15.6) and builds façades, parapets, balconies, rooftop water tanks and stair cabins off the main thread. Façades face the nearest mapped road, and shop fronts appear only where the basemap has a commercial point of interest. Detail fades out by screen size, so distant walls don't shimmer.
- **The customer's house** is drawn at true scale on its plot. Overture buildings that overlap the plot are filtered out of the map layer (`buildingsOnPlot`, `excludeBuildings`), so the house never intersects a real building and nothing is faded city-wide.
- **Camera collision:** each frame, the line of sight from the camera to the map centre is sampled against building tops (`topAt`). If a building is in the way, the pitch is lowered a little at a time and springs back once clear. The camera position is derived from MapLibre's own camera model (field of view, zoom, pitch and bearing), because MapLibre has no `getFreeCameraOptions`.
- **Performance:** shaders are compiled in the background before the first draw (`compileAsync`), people are attached only after warm-up, seated-rider IK runs only when zoomed in, and the admin pages load lazily. This cut the main bundle from 2.67 MB to 0.82 MB and the worst first-load stall from about 2.5 s to under 1 s.
- **Doorstep hand-over:** a 36-second scene on the server's clock (`domain/handover.ts`, mirrored in `frontend/src/lib/handover.ts`). The order becomes `DELIVERED` only after it.

---

## Data Model

Twenty tables in Turso (libSQL), defined with Drizzle in `backend/src/db/schema.ts` and migrated by `drizzle/0000`–`0008`. Turso is the only application database; local SQLite files are rejected at startup.

| Area | Tables |
|---|---|
| Identity | `users` (role, `token_version` for revocation), `user_profiles` (city, diet, allergens, budget, delivery pin, avatar preference), `user_preferences`, `user_addresses` |
| Catalogue | `restaurants` (location, open hours, sanitised description, `description_flagged`), `dishes` (veg type, Jain flag, spice, allergens JSON, price, prep time, rating) |
| Commerce | `carts` (with `version`), `cart_items`, `order_confirmations` (hashed id, cart version, snapshot hash, expiry, single use), `orders`, `order_items`, `order_events` (unique per order and status), `payments` (demo only) |
| Genie | `conversations`, `conversation_messages` (tool trace and preview stored with each reply) |
| Group orders | `group_orders`, `group_order_items` |
| Tracking | `delivery_tracking` (route, last position) |
| Audit | `guardrail_events` (refusals and ungrounded replies), `admin_audit_logs` |

---

## Access Policy

- Identity always comes from the verified bearer JWT. No REST route or MCP tool takes a user id, and every query filters by the caller.
- Another user's order, cart or conversation returns **404**, not 403, so its existence is not revealed.
- Logout and admin suspension bump `token_version`, which invalidates every older token at once.
- `/api/admin/*` requires the `admin` or `superadmin` role. There is no public admin sign-up.
- `POST /api/eval/token` creates a fresh, isolated user per call and is rate-limited.
- Group-order guests hold a random key; only its SHA-256 is stored, and it travels in request bodies, never in URLs.

---

## Testing

- **Backend** (`cd backend && npm test`, Vitest): unit tests for guardrails, ETA, the confirmation gate, lifecycle, grounding, pricing, tracking, the LLM fallback and ambient suggestions; integration tests for auth, access isolation, commerce, MCP, groups, checkout and hand-over. Tests that change rows refuse to run unless `DATABASE_URL` points at a local libSQL server.
- **Frontend** (`cd frontend && npm test`, Vitest): 31 tests in `src/lib/mealTime.test.ts`:
  - all five meal periods at controlled timestamps, in several time zones;
  - vegetarian and Jain never seeing non-vegetarian dishes or prompts;
  - budget as a hard limit, and a spread of prices when there is no budget;
  - meal-period ranking and variety rules;
  - real ids and prices kept from the source.
- **Evals:** `cd backend && npm run evals` runs the 40 sample intents end to end. Results and their limits are in the README.

---

## Deployment

| Piece | Where | Notes |
|---|---|---|
| Frontend | Vercel, https://twiggy-genie-henna-eight.vercel.app | Static Vite build with SPA fallback (`frontend/vercel.json`). Deploys on push to `main`. Build: `tsc --noEmit && vite build`. |
| Backend and MCP | Vercel, https://twiggy-backend.vercel.app (`/mcp`, `/api/docs`, `/health`) | Express as a serverless function (`backend/vercel.json`, `backend/api/`). There are no background timers on Vercel, so the simulator advances an order when it is read, with a compare-and-set update. |
| Alternative host | `backend/Dockerfile`, `backend/fly.toml` | Long-running Node.js 20 server. A 5-second timer runs the simulator. |
| Database | Turso | `npm run db:migrate && npm run db:seed`. Migrations are additive. |

Environment: `DATABASE_URL`, `DATABASE_AUTH_TOKEN`, `JWT_SECRET`, an LLM key (`GROQ_API_KEY` or `GOOGLE_GENERATIVE_AI_API_KEY`), `CORS_ORIGINS` and `PUBLIC_BASE_URL` for the backend; `VITE_API_URL` and `VITE_SITE_URL` for the frontend. Full lists are in the two `.env.example` files.

---

## Trade-offs

| Decision | Why | What it costs |
|---|---|---|
| Simulated rider instead of real GPS | Works with no delivery partners; deterministic (computed on the server from dispatch time and the route), so it survives restarts and every client sees the same rider | The rider's position and timing are not real (see Known Limits) |
| Hosted Turso only, no local SQLite fallback | One source of truth for local dev, tests and every stateless instance; no data that silently lives on one machine | Dev and tests need the network; slow queries are bounded by timeouts and degrade to the last good data |
| Stateless Streamable HTTP MCP | Runs on serverless (Vercel) and scales horizontally; Genie, external clients and evaluators share one contract | No server-side MCP session: every call is authenticated again from its bearer token |
| SSE instead of WebSockets | One-way updates are enough; works over plain HTTP on Vercel functions | Streams end after ~280 s on Vercel and the client reconnects (`Last-Event-ID`) |
| Lazy order simulator on Vercel (advance on read) | No background worker or cron needed | Orders move only when someone reads them; reads do a little extra work |
| Confirmation gate in code, not in the prompt | An LLM cannot place an order the user did not approve | An extra preview → confirm round trip for every order |
| Free, keyless services (OSRM demo server, OpenFreeMap, Overture Maps, Open-Meteo, Groq free tier) | No billing or secrets needed to run or judge the app | Rate limits and occasional outages (3 of 40 eval intents hit provider limits); each has a fallback |
| 3D street generated in the browser from open data | No paid 3D tiles or API keys | Building heights are estimated where unmapped; heavy on low-end devices, so it uses tiled meshes, far-vehicle proxies and quality tiers |

---

## Known Limits

- **Eval pass rate and latency.** The last full run (23 Dec) passed 30 of 40 intents (75%) with 0 constraint violations. 5 failures were infrastructure (3 rate limits, 2 dropped connections); the rest were Genie listing dishes instead of previewing one, or asking instead of saying nothing matches. Turns average about 29.5 s on free-tier models.
- **The rider is simulated.** The route is real; the position, timing, delivery partner and customer are not.
- **Photos.** The dataset has no dish photographs; the welcome screen and restaurant covers use per-cuisine photos.
- **Time zones.** The welcome screen maps any delivery pin inside India's bounding box to `Asia/Kolkata`. That is correct for every city Twiggy serves, but the box also covers parts of neighbouring countries. Opening hours on the server use IST.
- **3D city.** Building heights are estimated where Overture has none. Satellite imagery is upscaled beyond zoom 19. Street details are placed by rule, not from survey data.

---

## Group Orders

```text
host: POST /api/groups ──► share /group/<code>
friends (name only, no account): POST /api/groups/<code>/items ──► group_order_items
host: POST /api/groups/<code>/checkout ──► lock group ──► addToCart() per dish ──► normal preview → explicit "yes" → place_order
```

- Two tables (`group_orders`, `group_order_items`, migration `0004`). The share code is 12 random bytes (base64url); the group expires after 24 hours.
- The order goes on the host's account, so **the host's diet and allergens decide**: the group menu lists only dishes that pass `checkDish` for the host, without revealing the host's restrictions, and every add is checked again on the server.
- A guest gets a random participant key on their first add. Only its SHA-256 is stored, and it travels in request bodies, never in URLs. A guest can remove only their own items; the host can remove any.
- Checkout re-runs every cart guardrail (budget, open hours, quantity limit, diet, allergens). If any line is refused, the cart is cleared, the group reopens, and the host sees the reason. Group orders cannot skip the confirmation gate: there is no group path to `place_order`.

---

## Order Lifecycle Simulator

Orders progress automatically through:

```text
PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED
```

- Backed by the `order_events` table with a unique `(order_id, status)` constraint so duplicate transitions are impossible across instances.
- Cancellation (`cancel_order`) is allowed only in `PLACED` or `ACCEPTED`.
- Live updates stream to clients over SSE (`GET /api/orders/:id/stream`).

---

## Retry & Reliability Policy

- Transient provider errors (429 rate limits, timeouts, 5xx) trigger bounded retry inside `runGenieTurn` **only when zero mutating tools (`add_to_cart`, `place_order`, `cancel_order`) ran and no partial text was emitted**, ensuring retries never duplicate cart mutations or orders. The retry goes to the other provider (Groq ↔ Gemini) when its key is set, because a rate-limited provider usually stays limited for the next few seconds.
- Tool results are trimmed before the model sees them (`compact.ts`): at most 6 restaurants with 3 dishes each from a search, only orderable dishes in full from a menu, and descriptions clipped. This keeps a turn inside the provider's tokens-per-minute limit.
- Grounding (`grounding.ts`): Plain greetings get a fixed reply with no model call. After every model reply, code checks two things against the conversation's tool results, the user's own words and the trusted prompt: each ₹ amount (small multiples of a known price allowed), and each dish named in bold on a list line. Before any search has run, a reply may not list dishes at all. A reply that fails is replaced with one built from the real search results (or from the preview, when one is on screen) and logged as `genie.ungrounded_reply`. A reply cut off by a provider error is never saved. Genie does not force `tool_choice: required`, because Groq's `gpt-oss` ignores it and the AI SDK then fails the whole turn.
- Provider fallback: when the primary provider reports a rate limit (Groq's free tier caps tokens per day), Genie retries the turn on the other provider and keeps using it until the primary's "try again in …" time has passed.
- Deterministic confirmation-gate turns bypass the LLM completely (`estimated_cost_usd: 0`, 0 tokens).
- Rate limits are enforced per IP via `express-rate-limit` for `/api`, `/api/auth`, `/api/eval/token`, `/mcp`, and `/api/genie`.
