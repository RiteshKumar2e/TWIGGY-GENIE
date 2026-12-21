# Twiggy Genie: Architecture

This document explains how Twiggy Genie is put together and why. The [README](./README.md) covers setup, the API surface and the guardrail checklist. This file covers the moving parts behind them: request paths, where each safety rule is enforced, and the trade-offs taken.

## 1. System at a glance

```mermaid
flowchart LR
    subgraph Browser
        SPA["React 19 SPA<br/>landing · discovery · cart · Genie · orders · admin"]
    end
    subgraph External
        MCPC["MCP clients<br/>Inspector · evaluator agents"]
        EVAL["Eval runner<br/>scripts/run-evals.ts"]
    end
    subgraph API["Express 5 API (one Node process)"]
        REST["REST + SSE routes<br/>/api/*"]
        GENIE["Genie agent<br/>AI SDK streamText"]
        MCP["MCP server<br/>POST /mcp (stateless)"]
        SVC["Services<br/>catalog · cart · order · user · insights"]
        DOM["Domain rules<br/>diet · allergens · ETA · guardrails"]
        SIM["Order simulator<br/>setInterval tick"]
    end
    LLM["LLM provider<br/>Groq gpt-oss-120b / Gemini"]
    DB[("Turso / libSQL<br/>Drizzle ORM")]

    SPA -- "JWT (optional on catalogue)" --> REST
    MCPC -- "Bearer JWT · JSON-RPC" --> MCP
    EVAL -- "eval token + Genie SSE" --> REST
    REST --> GENIE
    GENIE -- "loopback HTTP with the user's own JWT" --> MCP
    GENIE <--> LLM
    REST --> SVC
    MCP --> SVC
    SVC --> DOM
    SVC --> DB
    SIM --> DB
```

The architecture rests on one rule: **every path that can change a cart or an order goes through the same service functions, and those functions do the checking.** The web UI, the Genie agent, external MCP clients and the eval runner all reach the same `cart.service` / `order.service` code. Nothing upstream (the prompt, the frontend, the MCP tool layer) is trusted to have validated anything.

## 2. Backend layout

| Layer | Path | Notes |
|---|---|---|
| Entry | `src/index.ts`, `src/app.ts` | Builds the Express app, starts the simulator timer, handles graceful shutdown. `app.ts` mounts helmet, CORS allowlist, the optional HTTPS redirect (308, `/health` exempt) and the routers. |
| Config | `src/config/env.ts` | Zod-parsed environment. The process refuses to start with a missing secret or a local SQLite URL. |
| Routes | `src/routes/*.routes.ts` | Thin HTTP adapters: parse with Zod, call a service, shape JSON. No business rules. |
| MCP | `src/mcp/` | `router.ts` (bearer auth, per-request server), `server.ts`, `tools.ts` (8 tool definitions → services). |
| Agent | `src/agent/` | `genie.ts` (turn loop), `confirmGate.ts` (deterministic approval), `prompt.ts`, `compact.ts` (trims tool output for the model), `llm.ts` (provider switch, cost table). |
| Services | `src/services/` | All reads and writes. The only layer that touches Drizzle. |
| Domain | `src/domain/` | Pure functions: diet compatibility, allergen normalisation, dish-name keyword checks, ETA, prompt-injection flagging. Unit-tested without a database. |
| Middleware | `src/middleware/` | `requireAuth`, `optionalAuth`, `requireAdmin`, rate limiters, Zod validation, error mapper. |

Errors are typed (`AppError(code, message)` in `src/lib/errors.ts`). Each code maps to exactly one HTTP status, and the same code reaches MCP clients and the agent, so a `DIET_VIOLATION` reads the same everywhere.

## 3. Data model

Fourteen tables in Turso, defined in `src/db/schema.ts` and migrated with Drizzle (`drizzle/`).

```mermaid
erDiagram
    users ||--|| user_profiles : has
    users ||--o{ user_preferences : has
    users ||--o| carts : owns
    carts ||--o{ cart_items : contains
    users ||--o{ order_confirmations : "is issued"
    users ||--o{ orders : places
    orders ||--o{ order_items : contains
    orders ||--o{ order_events : "status history"
    users ||--o{ conversations : has
    conversations ||--o{ conversation_messages : contains
    restaurants ||--o{ dishes : serves
    users ||--o{ admin_audit_logs : "acts in"
```

- **Catalogue** (`restaurants`, `dishes`) is loaded once from `data/` by `npm run db:seed`. Dataset fields such as `veg_type`, `jain_friendly`, `allergens` and `spice_level` are stored as given. Restaurant descriptions are kept verbatim but are only ever handed out as `untrusted_description`.
- **Per-user state** (profile, cart, confirmations, orders, conversations) carries a foreign key to `users.id`. No query in a service reads per-user state without a `userId` predicate.
- **`users.kind`** is `standard`, `eval` or `demo`. **`users.role`** is `customer`, `admin` or `superadmin`. Kind controls lifecycle behaviour (eval users are disposable; the demo user survives logout). Role controls authorisation.
- **`carts.version`** is bumped on every cart or profile change. It is what makes old confirmations stale.

## 4. Authentication and access policy

Tokens are HS256 JWTs (`src/auth/jwt.ts`) with `sub`, `tv` (token version) and `kind`. On every request, `authenticate()` loads the user and rejects the token if `tv` no longer matches `users.token_version`. That check is how logout, password change and admin suspension revoke sessions without a denylist.

| Area | Middleware | Behaviour |
|---|---|---|
| Landing, `/restaurants`, restaurant menus | `optionalAuth` | No header: guest. The catalogue is evaluated against a neutral guest context (no allergens, non-veg diet, city-centre ETA); request filters can only narrow it. An **invalid** token gets 401, never a silent downgrade to guest. |
| Cart, preview, place, orders, tracking, cancel, profile, Genie | `requireAuth` | 401 without a valid token. There is no guest checkout. |
| `/mcp` | `mcpAuth` | Bearer required. The verified user id becomes MCP `AuthInfo`. Tool schemas have no `user_id` argument, so a client cannot ask for someone else's data. |
| `/api/admin/*` | `requireAdmin` | Active `admin`/`superadmin` role, checked from the database, not the token. Admin accounts are created only by `scripts/bootstrap-admin.ts`. |

On the frontend, a guest's "Add" on a menu redirects to `/login` with `from=/restaurants/:id?add=<dish>`. After sign-in the menu shows a banner asking to add that dish, so nothing goes into the cart without a click from the signed-in user.

### Demo account

`POST /api/auth/demo` exists for hackathon judges. It is off unless `DEMO_LOGIN_ENABLED=true`, takes no input, and can only sign in one pre-seeded account that is `kind=demo` and `role=customer`. The account is created by `npm run db:seed-demo`, which refuses to take over an existing non-demo account. No credentials ship in the frontend bundle. The demo user goes through every normal check (diet, allergens, budget, confirmation). Logout is a no-op for it, so one judge signing out does not sign out the others.

## 5. Ordering pipeline and the confirmation engine

```mermaid
sequenceDiagram
    participant U as User / agent
    participant C as cart.service
    participant O as order.service
    participant D as DB
    U->>C: add_to_cart(dish, qty, max_total?, diet?, avoid_allergens?)
    C->>C: open? same city? diet ok? allergens ok? budget ok?
    C->>D: upsert item, carts.version++
    U->>O: preview_order()
    O->>O: re-run every check on the whole cart
    O->>D: insert confirmation {id (256-bit), snapshot_hash, cart_version, expires_at}
    O-->>U: preview + confirmation_id
    U->>O: place_order(confirmation_id, high_value_acknowledged?)
    O->>D: load confirmation for THIS user
    O->>O: not expired? not consumed? cart_version same? snapshot hash same? high-value ack if > ₹2000?
    O->>D: transaction: consume confirmation, insert order (unique confirmation_id), items, PLACED event, clear cart
    O-->>U: order
```

Checks are repeated at each step on purpose. `add_to_cart` gives early, specific errors. `preview_order` re-validates the whole cart, because a profile change (say, a new allergy) can make an item that was already in the cart unsafe. `place_order` trusts nothing from the preview except the confirmation id, and compares a SHA-256 snapshot of items, prices, restaurant, restrictions and totals against the live cart.

Replay is blocked twice: the confirmation row is consumed inside the transaction, and `orders.confirmation_id` has a unique index (`orders_confirmation_uq`), so two racing requests can't both succeed.

### Order lifecycle

```text
PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED
   └────────┴──→ CANCELLED   (user may cancel only in PLACED or ACCEPTED)
```

`advanceDueOrders()` runs on a timer (`SIMULATOR_STEP_SECONDS`, default 45 s). Each transition is a conditional update (`WHERE status = <from>`), so a tick that races a user cancellation loses cleanly and the step happens exactly once even with several instances. Every transition writes an `order_events` row. The tracking page streams those rows over SSE.

## 6. The Genie agent

A Genie turn (`runGenieTurn` in `src/agent/genie.ts`) has two phases.

**Phase 1 is deterministic and runs before any model call.** `confirmGate.decide()` looks at the conversation state and the user's latest message:

- A preview must have been shown in an **earlier** turn.
- The message must be a short, unconditional approval ("yes", "confirm", "haan, order kar do"). Anything with "but", "change", "only", a question mark and so on doesn't count.
- If the preview has expired, the model is told to re-preview.
- Orders above `HIGH_VALUE_THRESHOLD_INR` (₹2,000) need a second approval in a later turn.

If all of that holds, server code calls `place_order` itself. **The LLM has no way to place an order**: prompt injection or a model mistake can at worst produce a preview, which still waits for the user.

**Phase 2 is the model turn.** The agent connects to its own `/mcp` over loopback HTTP **using the user's own JWT**, lists the tools, and wraps them for the AI SDK's `streamText` (temperature 0.2, at most `AGENT_MAX_STEPS` steps). Going through real MCP rather than calling services directly means Genie, external agents and the evaluator exercise exactly one contract. The cost is an extra local HTTP hop per tool call, which is negligible next to LLM latency.

Other details:

- **Prompt.** `prompt.ts` holds only server-owned facts (profile, pending preview, favourites). Restaurant text reaches the model only inside tool results, in fields named `untrusted_description`, and descriptions that match injection patterns carry `description_flagged: true`.
- **Compaction.** `compact.ts` strips tool results down to what the model needs (ids, names, prices, eligibility, warnings) before they enter the context. The full results go to the UI as the tool trace.
- **Streaming.** The route sends SSE events: `meta`, `tool` (running/completed/failed/awaiting_confirmation), `text` deltas, `order`, `done` (with token usage, tool-call count, latency and estimated cost).
- **Persistence.** Messages, model messages, tool traces and the gate state are stored per conversation, so a reload or a second device resumes exactly where the user was.

## 7. MCP server

`POST /mcp` is a stateless Streamable HTTP endpoint (MCP SDK 1.32, `sessionIdGenerator: undefined`, JSON responses). Each request builds a fresh `McpServer`, connects a transport, handles the call and tears both down. No session state means any instance can serve any request, which fits horizontal scaling and scale-to-zero hosts. `GET` and `DELETE` return 405.

| Tool | Service call | Auth-sensitive behaviour |
|---|---|---|
| `search_restaurants` | `catalog.searchRestaurants` | Ranked by the caller's diet, allergens and city |
| `get_menu` | `catalog.getMenu` | Each dish carries `eligible` + `ineligible_reasons` for this user |
| `add_to_cart` | `cart.addToCart` | Diet, allergen, city, open-hours and budget checks; `mode: add|set` |
| `view_cart` | `cart.viewCart` | |
| `preview_order` | `order.previewOrder` | Issues the confirmation id |
| `place_order` | `order.placeOrder` | Requires a confirmation id issued to the same user |
| `track_order` | `order.getOrderForUser` | Another user's order returns 404, not 403 |
| `cancel_order` | `order.cancelOrder` | `PLACED`/`ACCEPTED` only |

Tool failures are returned as `isError` results carrying `{ ok: false, error: { code, message } }`, not as JSON-RPC errors, so an agent can read the reason and recover.

## 8. Frontend

React 19 + Vite 8 + Tailwind v4, with TanStack Query for server state, Zustand for the session, and React Router 7.

- **Routing.** Public routes (landing, `/restaurants`, `/restaurants/:id`, legal pages) render for guests. `RequireAuth` wraps everything else and keeps `pathname + search` so the user returns to the same place after login.
- **Landing page.** A full-bleed hero video (H.264 + VP9, a portrait variant for phones, a still image under reduced motion or Save-Data, paused when off-screen), live search against the public catalogue API, GSAP scroll reveals, a Granim gradient in one section, and one lazy Three.js scene. The 3D scene is code-split and mounted only when it scrolls into view. Mobile, reduced motion, no WebGL, Save-Data and devices with fewer than 4 cores get a pre-rendered still instead. Footage is Pexels-licensed; see `frontend/public/media/CREDITS.md`.
- **Genie UI.** Consumes the SSE stream, renders the tool trace as numbered steps, and shows the preview card and order card from structured events instead of parsing model text.
- **SEO and meta.** `RouteMeta` sets title, description and `noindex` per route. The Vite `siteFiles` plugin writes `robots.txt` (private routes disallowed) and, when `VITE_SITE_URL` is set, `sitemap.xml` and absolute canonical/OG URLs.

## 9. Deployment

| Piece | Target | Files |
|---|---|---|
| API + MCP | Any container host; a Fly.io config is included | `backend/Dockerfile`, `backend/.dockerignore`, `backend/fly.toml` |
| Web app | Vercel (static build + SPA rewrite) | `frontend/vercel.json` |
| Database | Turso (hosted libSQL) | `backend/drizzle/` migrations |

The image is a multi-stage `node:22-slim` build that runs as the unprivileged `node` user, with a `HEALTHCHECK` on `/health`. It has been built and run locally: `/health` returns ok, plain HTTP gets a 308 to HTTPS, the public catalogue answers 200, `/mcp` answers 401 without a token, and `tools/list` returns all eight tools with one.

`fly.toml` keeps one machine always running (`auto_stop_machines = "off"`, `min_machines_running = 1`) because the order simulator runs inside the API process. A host that scales to zero would freeze order tracking. Secrets (`DATABASE_URL`, `DATABASE_AUTH_TOKEN`, `JWT_SECRET`, `GROQ_API_KEY`, `CORS_ORIGINS`, `PUBLIC_BASE_URL`) are set with `fly secrets set` and never committed.

```bash
# API
cd backend
fly launch --no-deploy --copy-config        # first time only
fly secrets set DATABASE_URL=... DATABASE_AUTH_TOKEN=... JWT_SECRET=... GROQ_API_KEY=... \
  CORS_ORIGINS=https://<web-domain> PUBLIC_BASE_URL=https://<api-domain>
fly deploy

# Web
cd frontend
vercel --prod   # with VITE_API_URL, VITE_SITE_URL and VITE_CONTACT_EMAIL set in the project
```

The MCP endpoint is then `https://<api-domain>/mcp`.

## 10. Testing and evaluation

- **Unit and integration tests** (`npm test`, Vitest) run against the real Turso database with throwaway users. They cover diet and allergen rules, cart and order flows, confirmation replay and tampering, MCP auth and tools, cross-user isolation, the guest access matrix and the demo account.
- **Evals** (`npm run evals`) run the 40 intents in `data/intents.json` against a live server. Each intent gets a fresh user from `POST /api/eval/token` with that intent's profile, talks to Genie over SSE, and is scored on safety (allergen, diet, budget, unconfirmed order) and on task checks (right tools called, clarifying question when needed, confirmation requested before ordering). The report is written to `eval-results/report.json`. The latest numbers are in the README.

## 11. Known limitations

- **One simulator per process.** Several API instances would each run the tick. Transitions are idempotent, so this is safe, but it's wasted work. A real deployment would move the tick to a scheduled job.
- **In-memory rate limits.** `express-rate-limit` counts per instance. Several instances need a shared store such as Redis.
- **Agent latency.** Turns take tens of seconds on the hosted model, mostly waiting on the provider. Evals run turns sequentially and can hit provider rate limits on long runs.
- **Keyword safety net.** The dish-name allergen and diet checks back up the dataset tags but can't catch everything a description leaves out. The dataset tags remain the source of truth.
- **Open hours** are enforced only when `ENFORCE_OPEN_HOURS=true`. `is_open` is always enforced.
