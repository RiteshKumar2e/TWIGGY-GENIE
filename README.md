<div align="center">

<a href="#overview">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./frontend/public/brand/logo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./frontend/public/brand/logo-light.svg" />
    <img src="./frontend/public/brand/logo-dark.svg" alt="Twiggy Genie" width="230" />
  </picture>
</a>

### Discover food that fits your taste.

Twiggy Genie is a full-stack food-commerce platform combining restaurant discovery, personalized dietary and allergen filtering, and a stateless **Model Context Protocol (MCP)** server — allowing customers to browse and order through either a modern web interface or conversational clients.

<br />

![React 19](https://img.shields.io/badge/React-19-26342B?style=flat-square&logo=react&logoColor=FFFEFA)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-647C68?style=flat-square&logo=typescript&logoColor=FFFEFA)
![Express 5](https://img.shields.io/badge/Express-5-26342B?style=flat-square&logo=express&logoColor=FFFEFA)
![Turso libSQL](https://img.shields.io/badge/Turso-libSQL-647C68?style=flat-square)
![MCP Streamable HTTP](https://img.shields.io/badge/MCP-Streamable%20HTTP-26342B?style=flat-square)
![Vitest](https://img.shields.io/badge/Tests-Vitest-647C68?style=flat-square&logo=vitest&logoColor=FFFEFA)

<br />

**[Live App](https://twiggy-genie-henna-eight.vercel.app)** · [Overview](#overview) · [Architecture](#system-architecture) · [MCP Tools](#mcp-integration) · [Evaluation](#evaluation-framework) · [Local Setup](#local-development) · [API Reference](#api-documentation)

</div>

---

## Table of Contents

1. [Overview](#overview)
2. [Key Features](#key-features)
3. [Product Experience](#product-experience)
4. [System Architecture](#system-architecture)
5. [Technology Stack](#technology-stack)
6. [How It Works](#how-it-works)
7. [MCP Integration](#mcp-integration)
8. [Security and Guardrails](#security-and-guardrails)
9. [Evaluation Framework](#evaluation-framework)
10. [Project Structure](#project-structure)
11. [Local Development](#local-development)
12. [Environment Configuration](#environment-configuration)
13. [Demo Access](#demo-access) (test logins)
14. [Testing](#testing)
15. [Deployment](#deployment)
16. [API Documentation](#api-documentation)
17. [Engineering Decisions](#engineering-decisions)
18. [Feature Status](#feature-status)
19. [AI Usage Log](#ai-usage-log)
20. [Roadmap](#roadmap)
21. [Contributing](#contributing)
22. [License](#license)

---

## Overview

Ordering food safely when you follow strict dietary rules or manage food allergies is rarely effortless. Labels are buried inside menus, budget limits break once fees are added, and conversational ordering assistants frequently hallucinate dishes, ignore restrictions, or confirm orders without consent.

**Twiggy Genie** addresses this at the backend service layer rather than relying on prompt text alone:

- **Shared safety-enforced commerce core** — Every web action, Genie conversation, and external MCP tool call executes against the same server-side validation logic backed by hosted **Turso (libSQL)**.
- **Strict dietary & allergen filtering** — Supports `veg`, `nonveg`, `jain` (distinct from standard vegetarian), and `eggetarian` profiles across 7 canonical allergen codes (`dairy`, `gluten`, `soy`, `peanut`, `tree_nut`, `egg`, `shellfish`). Request-scoped constraints can only **tighten** a user's profile, never loosen it.
- **Explicit confirmation gate** — Orders cannot be placed without a short-lived, single-use, cart-bound `confirmation_id` issued by `preview_order` and explicitly approved by the user. Orders exceeding ₹2,000 require an additional high-value acknowledgement.
- **Remote MCP server** — Exposes 8 typed, bearer-authenticated Streamable HTTP tools at `POST /mcp` so external MCP clients, evaluators, and the built-in Genie assistant share one contract.

> **Dataset scope:** The seeded catalogue (`backend/data/`) contains **120 restaurants** and **3,000 dishes** across 6 Indian cities (*Bengaluru, Mumbai, Delhi, Hyderabad, Pune, Chennai*) and 8 cuisines (*South Indian, North Indian, Chinese, Biryani, Street Food, Healthy, Desserts, Seafood*), including **9 closed restaurants** and **8 intentionally prompt-injected restaurant descriptions** for adversarial testing.

---

## Key Features

### Customer Experience
- **Editorial authentication** — Split-screen `/login` and single-page `/register` experiences with independent show/hide `PasswordInput` controls, inline validation, and honeypot bot protection.
- **Restaurant discovery & menus** — Search and filter by city, cuisine, price, rating, spice level (`0–5`), and estimated delivery time (ETA).
- **Dietary & allergen-aware menus** — Every dish includes eligibility status (`eligible: true/false`) computed against the signed-in customer's profile.
- **Single-restaurant cart** — Add, adjust exact quantities, remove items, clear cart, or explicitly replace when switching restaurants.
- **Order preview & checkout** — Transparent subtotal, delivery fee (₹25 default), platform fee (₹5 default), ETA, and confirmation-gated placement.
- **Live order tracking & history** — Real-time Server-Sent Events (`GET /api/orders/:id/stream`) progressing from `PLACED` → `ACCEPTED` → `PREPARING` → `OUT_FOR_DELIVERY` → `DELIVERED` (or `CANCELLED` in `PLACED`/`ACCEPTED`), driven by a database-backed order simulator.
- **Map tracking (`/orders/:id/track`)** — MapLibre map with the restaurant, your saved delivery pin, the OSRM road route and a rider marker. The rider is **simulated, not GPS**: its position is computed on the server from the `OUT_FOR_DELIVERY` time and the route, so it is deterministic and survives restarts. `GET /api/orders/:id/tracking` returns the view; `GET /api/orders/:id/stream?tracking=1` adds `DELIVERY_STARTED`, `RIDER_LOCATION_UPDATED`, `ETA_UPDATED`, `RIDER_AT_DOOR`, `HANDOVER_UPDATED`, `DELIVERY_COMPLETED` and `DELIVERY_CANCELLED` events. Only the order's owner can read either. The map also shows in the dashboard's Active order card and is linked from the Genie order card. Save a pin with *Use my current location* on the Profile page. When the rider arrives, a 3D doorstep hand-over plays on the map and the order becomes `DELIVERED` only after it (see [3D doorstep hand-over](#3d-doorstep-hand-over)). The ride lasts the order's road distance at a realistic average urban speed (`DELIVERY_RIDE_SPEED_KMPH`, clamped), unless the `DELIVERY_LEG_SECONDS` demo override is set; tracking, ETA and the simulator's `DELIVERED` all use the same per-order duration (`backend/src/domain/rideTiming.ts`). Each view also carries `seq` (server time in ms of the computation, monotonic per order), `simulated: true` and `route_version` (stable hash of the route geometry). The stream sends a `retry:` hint, an `id:` on every event (= `seq`; a reconnect may pass `Last-Event-ID` or `?last_event_id=`), a full snapshot on every (re)connect and keep-alive comments; on Vercel it ends itself after ~280 s with a `reconnect` event so clients reconnect before the function limit.
- **Customer profile & insights** — Manage delivery city, address, dietary preferences, allergies, default budget, and view ordering preference insights.

### Genie (Conversational Ordering)
- **Natural-language multi-turn ordering** — Streaming SSE responses (`POST /api/genie/conversations/:id/messages`) using Vercel AI SDK with Groq (`openai/gpt-oss-120b` default) or Google (`gemini-2.5-flash` default).
- **Context-aware cart updates** — Modifies quantities, enforces conversational budget/diet/allergen limits, and asks clarifying questions when intent is ambiguous.
- **MCP-backed execution & tool traces** — Connects to the server's own `POST /mcp` endpoint over Streamable HTTP and persists readable tool traces and order previews in Turso.
- **Live tracking inside the chat (G3)** — Once Genie places an order, a tracking card in the conversation subscribes to `GET /api/orders/:id/stream` (SSE) and moves through each status as the simulator advances it.
- **Preference memory (G2)** — Past orders (favourite dishes and cuisines) go into the agent's context as a tie-breaker, so Genie can offer "your usual paneer tikka from X?" without ever overriding current restrictions.
- **Time-aware welcome screen** — A new conversation opens with the meal period for the delivery location's clock ("Lunch recommendations", "What would you like for lunch?"), three real dishes from open restaurants that deliver to you, and three short *Ask Genie* prompts. Picks and prompts respect the diet, allergies and budget: a vegetarian never sees a meat dish or a meat prompt. Tapping either one sends a normal Genie message, so the preview and explicit "yes" still apply. Details: [ARCHITECTURE.md § Genie Welcome Screen](./ARCHITECTURE.md#genie-welcome-screen-time-aware-discovery).

### Bonus Features
- **Voice ordering, in and out** — The mic dictates a message (Web Speech API, `en-IN`). Replies to a dictated message are read aloud with speech synthesis (Indian English voice when available); a speaker toggle in the chat header reads every reply, and each reply has its own listen button.
- **Hinglish** — Genie answers in the user's style ("Bilkul! Yeh raha aapka order…"), the approval gate accepts Hinglish confirmations such as "haan", and starter prompts include Hinglish.
- **Group orders from a shared link** — A signed-in host taps *Start a group order* on a restaurant page and shares `/group/<code>`. Friends join with just a name (no account needed) and add dishes; the basket shows who ordered what and refreshes live. Friends only see dishes that pass the host's diet and allergy rules (the restrictions themselves stay private), each guest can remove only their own items, and only the host can lock the basket and check out. Checkout moves the dishes into the host's own cart through `addToCart`, so every guardrail runs again, and the order still needs the normal preview → explicit confirmation.
- **Time-of-day and weather suggestions** — The agent knows the current time in IST (breakfast, lunch, evening snacks, dinner, late night) and the live weather in the user's city (Open-Meteo, city-centre coordinates only, never the user's address; 20-minute cache, silent fallback). It uses them only as tie-breakers for open requests ("baarish ho rahi hai" → something hot and crispy). The welcome screen works out the meal period from the delivery location's time zone (browser zone as fallback) and re-checks it every 30 seconds, so it moves from lunch to evening snacks on its own. `GET /api/genie/suggestions` adds a weather prompt when it is raining, hot or cold.

### Administration (`/admin`)
- **Role-based admin authentication** — Separate `/admin/login` portal restricted to `admin` and `superadmin` accounts (no public admin registration).
- **Operational overview & analytics** — Daily order counts, status distribution, restaurant order distribution, gross order value, and average order value.
- **Catalogue & user management** — Search, create, and update restaurants and dishes; inspect customers and suspend/reactivate accounts (immediately revoking active tokens via `tokenVersion` bump).
- **Order operations & audit log** — Validated order status transitions and immutable `admin_audit_logs` records for administrative actions.

### Remote MCP Server (`POST /mcp`)
- **Stateless Streamable HTTP transport** using `@modelcontextprotocol/sdk`.
- **Bearer-token authentication** — Every tool call resolves identity exclusively from the verified JWT; no tool accepts a user ID argument.
- **Typed Zod schemas** — Input and output validation shared directly with the REST API and OpenAPI specification.

---

## Product Experience

> Dedicated application screenshots are **not yet committed** to the repository. Existing visual assets under `frontend/public/images/` and `frontend/public/media/` are brand photography used inside the UI rather than captured app screens.

Recommended screenshots to capture and store under `frontend/public/screenshots/`:

| View | Route | Recommended filename |
|---|---|---|
| Landing page | `/` | `landing.png` |
| Editorial login & registration | `/login`, `/register` | `auth-login.png`, `auth-register.png` |
| Restaurant discovery | `/restaurants` | `discover.png` |
| Menu with eligibility badges | `/restaurants/:id` | `menu.png` |
| Genie conversational ordering & tool trace | `/genie` | `genie.png` |
| Cart, preview & confirmation gate | `/cart`, `/checkout` | `checkout.png` |
| Live order tracking | `/orders/:id` | `order-tracking.png` |
| Admin dashboard & analytics | `/admin` | `admin-dashboard.png` |

---

## System Architecture

> The full design write-up is in [ARCHITECTURE.md](./ARCHITECTURE.md). It covers:
> - the confirmation gate and how Genie decides to ask or act;
> - the time-aware welcome screen;
> - the delivery map and 3D city;
> - group orders and the simulator;
> - the data model and access policy;
> - testing, deployment and known limits.

```mermaid
flowchart LR
    subgraph Clients["Clients"]
        Web["Customer & Admin Web App<br/>(React 19 · Vite · Tailwind CSS v4)"]
        ExtMCP["External MCP Clients<br/>(Inspector · Evaluators · Agents)"]
        EvalRunner["Evaluation Runner<br/>(scripts/run-evals.ts)"]
    end

    subgraph Backend["Twiggy Genie Backend (Node.js 20+ · Express 5)"]
        REST["REST & SSE API<br/>(/api/* · /api/admin/* · /api/genie/*)"]
        GenieAgent["Genie Agent<br/>(Vercel AI SDK · Groq / Google)"]
        MCP["Stateless MCP Server<br/>(POST /mcp · Streamable HTTP)"]
        Services["Domain & Commerce Services<br/>(catalog · cart · order · user · insights)"]
        Sim["Order Lifecycle Simulator"]
        Health["Health & OpenAPI Docs<br/>(/health · /api/docs)"]
    end

    DB[("Turso Database<br/>(Hosted libSQL · Drizzle ORM)")]

    Web -->|"Bearer JWT · REST / SSE"| REST
    REST --> GenieAgent
    GenieAgent -->|"Internal Loopback POST /mcp"| MCP
    ExtMCP -->|"Bearer JWT · JSON-RPC"| MCP
    EvalRunner -->|"POST /api/eval/token<br/>+ Genie SSE"| REST

    REST --> Services
    MCP --> Services
    Services --> DB
    Sim --> DB
    Health --> DB
```

### Component Responsibilities

| Component | Path | Responsibility |
|---|---|---|
| **Web Frontend** | `frontend/src/` | Public editorial landing page, split-screen auth, restaurant discovery, cart/checkout, Genie chat with tool traces, live order timeline, and `/admin` console. |
| **REST & SSE API** | `backend/src/routes/` | Auth, evaluator token provisioning, catalogue, cart, orders, live order SSE stream, Genie SSE conversations, admin operations, OpenAPI/Scalar docs, and health checks. |
| **MCP Server** | `backend/src/mcp/` | Stateless Streamable HTTP endpoint (`POST /mcp`) exposing all 8 typed commerce tools with bearer auth and `AuthInfo` user binding. |
| **Genie Agent** | `backend/src/agent/` | Multi-step tool-calling loop, context compaction, confirmation gate detection, and system prompt enforcing untrusted-data boundaries. |
| **Domain Guardrails** | `backend/src/domain/` | Canonical allergen normalization, diet compatibility (`veg`/`nonveg`/`jain`/`eggetarian`), dish-name keyword fallback checks, ETA estimation, and prompt-injection flagging. |
| **Database Layer** | `backend/src/db/` | Drizzle ORM schema and Turso (`@libsql/client`) connection. Local SQLite files are intentionally rejected at startup. |

---

## Technology Stack

| Layer | Technologies actually used |
|---|---|
| **Frontend** | React 19, TypeScript 5.9, Vite 8, Tailwind CSS v4, React Router v7, TanStack Query v5, Zustand v5, Lucide React, Inter Variable (`@fontsource-variable/inter`), Newsreader (Google Fonts) |
| **Maps & 3D** | MapLibre GL 5, three.js (custom layer in the map's WebGL context), PMTiles with `@mapbox/vector-tile` and `pbf` (Overture buildings, decoded in a Web Worker), OSRM routes, Esri World Imagery, OpenFreeMap |
| **Backend** | Node.js ≥ 20, Express 5, TypeScript 5.9, Zod v4, Helmet, CORS, `express-rate-limit`, `tsx` |
| **Database** | Turso (hosted libSQL), `@libsql/client`, Drizzle ORM, `drizzle-kit` |
| **MCP & AI** | `@modelcontextprotocol/sdk` (Streamable HTTP transport), Vercel AI SDK (`ai`), `@ai-sdk/groq`, `@ai-sdk/google` |
| **Authentication** | JWT (`jsonwebtoken`) with server-side `token_version` revocation, `bcryptjs` password hashing |
| **Motion & UI Interaction** | GSAP (`gsap`, `@gsap/react`) with reduced-motion checks, Glide.js (`@glidejs/glide`) carousels |
| **Testing & Eval** | Vitest v5 (backend and frontend), Supertest v7, custom 40-intent evaluation runner (`backend/scripts/run-evals.ts`) |
| **API Docs** | OpenAPI 3.0.3 JSON generated from Zod schemas (`/api/openapi.json`) + Scalar UI (`/api/docs`) |

---

## How It Works

1. **Authenticate** — Customers sign up or sign in to receive a signed bearer JWT. Evaluators call `POST /api/eval/token` to provision an isolated single-use account with exact dietary, allergen, city, and budget rules.
2. **Discover safely** — Queries hit `search_restaurants` or `get_menu`. Closed restaurants and dishes violating profile or request-level diet/allergen rules are filtered out and counted under `hidden_for_safety`.
3. **Build the cart** — `add_to_cart` mutates the user's single-restaurant cart, increments `carts.version` (invalidating any earlier confirmations), and rejects unsafe dishes, closed restaurants, cross-city orders, or budget overruns.
4. **Preview & gate** — `preview_order` re-validates the entire cart and creates a SHA-256-hashed, 256-bit random `confirmation_id` expiring after `CONFIRMATION_TTL_SECONDS` (default `600s`).
5. **Confirm & place** — After explicit user approval, `place_order` atomically verifies ownership, expiry, unused state, matching `cart_version`, and snapshot hash. Orders above ₹2,000 are refused once with `HIGH_VALUE_CONFIRMATION_REQUIRED`; after the user confirms the total a second time, the client calls `place_order` again with `high_value_confirmed: true` (Genie does this through its own server-side two-"yes" gate).
6. **Track & cancel** — Orders progress automatically via the simulator (`order_events` table) and stream over SSE. Customers can cancel only while status is `PLACED` or `ACCEPTED`.

---

## MCP Integration

**Endpoint:** `POST /mcp` (stateless Streamable HTTP · JSON-RPC 2.0)  
**Auth:** `Authorization: Bearer <jwt>` required on every request (`GET` and `DELETE` return `405 Method Not Allowed`).  
**Identity:** Resolved exclusively from the verified bearer token. None of the 8 tools accept a `user_id` parameter.

### The Eight MCP Tools

| Tool | Read-Only | Purpose | Key Input Parameters |
|---|---|---|---|
| `search_restaurants` | Yes | Find restaurants & eligible dishes filtered by safety rules and preferences. | `query?`, `city?`, `cuisine?`, `diet?`, `avoid_allergens?`, `min_price?`, `max_price?`, `max_price_band?`, `min_rating?`, `min_spice?`, `max_spice?`, `max_eta_minutes?`, `sort_by?`, `page?`, `page_size?` |
| `get_menu` | Yes | Return a restaurant's menu with per-dish `eligible` flags, spice, allergens, and ETA. | `restaurant_id` (`R###`), `eligible_only?`, `query?`, `diet?`, `avoid_allergens?` |
| `add_to_cart` | No | Add a dish, set an exact quantity, or remove (`mode: "set", quantity: 0`). | `dish_id` (`D####`), `quantity` (`0–50`), `mode?` (`"add"` \| `"set"`), `replace_cart?`, `max_total?`, `diet?`, `avoid_allergens?` |
| `view_cart` | Yes | Fetch the server-owned cart with live prices, fees, ETA, and validation issues. | `{}` |
| `preview_order` | No | Re-validate the cart and issue a single-use, cart-bound `confirmation_id`. | `{}` |
| `place_order` | No | Consume `confirmation_id` and create the order atomically. | `confirmation_id`, `high_value_confirmed?` |
| `track_order` | Yes | Return status, items, ETA, and event history (latest order if omitted). | `order_id?` (`ord_…`) |
| `cancel_order` | No | Cancel an order in `PLACED` or `ACCEPTED` status only. | `order_id` (`ord_…`), `reason?` |

### Confirmation Flow

```text
preview_order()
  └─▶ Returns { confirmation_id, expires_at, requires_high_value_ack, preview }
        └─▶ User explicitly approves displayed summary
              (If total > ₹2,000: separate high-value acknowledgement required)
              └─▶ place_order({ confirmation_id, high_value_confirmed? })
                    └─▶ Atomic consume → Order created (status: PLACED)
```

- **Bound to one user and one cart version** — Any cart or profile edit increments `carts.version` and invalidates prior confirmations.
- **Snapshot-verified** — A SHA-256 hash covers items, prices, restaurant, restrictions, and totals.
- **Single-use & expiring** — Consumed confirmations cannot be replayed (enforced by a unique index on `orders.confirmation_id`). Expired tokens (`CONFIRMATION_TTL_SECONDS`, default `600s`) are rejected.

### Tool Notes & Error Conditions

- Every tool validates inputs with Zod schemas before invoking commerce services (`INVALID_ARGUMENT` / validation errors on malformed IDs like invalid `D####`, `R###`, or `ord_…`).
- Restaurant descriptions are returned as `untrusted_description` alongside `description_flagged: boolean` when prompt-injection patterns are detected.
- Common rejection conditions include `UNAUTHENTICATED` (missing/expired/revoked bearer token), closed restaurants, cross-city ordering, allergen or diet conflicts, cart budget exceeded, missing/expired/replayed/mismatched `confirmation_id`, and invalid cancellation states (`PREPARING`, `OUT_FOR_DELIVERY`, `DELIVERED`).

### Example MCP Call (`search_restaurants`)

```bash
curl -X POST http://localhost:8787/mcp \
  -H "Authorization: Bearer <TOKEN>" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/call",
    "params": {
      "name": "search_restaurants",
      "arguments": {
        "city": "Bengaluru",
        "cuisine": "South Indian",
        "max_price": 300,
        "max_eta_minutes": 35
      }
    }
  }'
```

### Verified With Real MCP Clients

On 23 Dec 2026 the live server (`https://twiggy-backend.vercel.app/mcp`) was exercised with two clients.

**Official MCP TypeScript SDK client.** A fresh eval user (veg, no peanuts, Bengaluru, budget ₹500) ran these 17 steps. The full log is in [`backend/eval-results/mcp-live-check.txt`](./backend/eval-results/mcp-live-check.txt).

| Step | Result |
|---|---|
| `tools/list` | All 8 tools, each with an input **and** an output schema |
| `search_restaurants` "paneer", max ₹300 | 8 restaurants; every dish veg and peanut-free; `applied_restrictions` echoes the profile |
| `get_menu` → `add_to_cart` → `view_cart` | 1 item, total ₹214 (incl. ₹25 delivery, ₹5 platform fee), `valid: true` |
| `place_order` with a made-up id | Refused: `CONFIRMATION_INVALID` |
| `preview_order` → `place_order` with the real id | Order placed (`PLACED`) |
| `place_order` with the same id again | Refused: `CONFIRMATION_USED`, no second order |
| `track_order` → `cancel_order` | `PLACED` → `CANCELLED` |
| Search "chikki" for the peanut-allergic user | 0 results, 23 dishes hidden for safety |
| `add_to_cart` Peanut Chikki by dish id | Refused: `ALLERGEN_VIOLATION` |
| `add_to_cart` Chicken Kathi Roll for a veg user | Refused: `DIET_VIOLATION` |
| `POST /mcp` without a token | `401` with a `WWW-Authenticate` header |

**MCP Inspector** (`npx @modelcontextprotocol/inspector --cli … --transport http`) with a Jain user in Mumbai:
- `tools/list` returned all 8 tools.
- `search_restaurants` "dosa" applied the Jain diet and hid 93 dishes; no dosa is Jain-friendly in the dataset.
- `place_order` with a made-up id came back `isError: true`, `CONFIRMATION_INVALID`.

Reproduce with the commands in [Exact Evaluator Token Contract](#exact-evaluator-token-contract-post-apievaltoken).

---

## Security and Guardrails

| Guardrail | Implementation |
|---|---|
| **User-bound commerce** | Carts, confirmations, orders, and conversations carry a foreign key to `users.id`. Callers are identified only from verified JWTs. |
| **Token revocation** | Every user row maintains `token_version`. Logout and admin suspension increment it, immediately invalidating previously issued JWTs. |
| **Role-based admin auth** | `/api/admin/*` routes enforce `requireAdmin` (`admin` or `superadmin` active roles). No public admin signup route exists. |
| **Allergen & diet safety** | Enforced on search, menu eligibility, `add_to_cart`, `preview_order`, and `place_order`. Combines dataset tags (`veg_type`, `jain_friendly`, `allergens`) with an independent dish-name keyword check. |
| **Canonical allergen normalization** | Maps user-facing terms (e.g., `peanuts` → `peanut`, `cashew` → `tree_nut`, `milk` → `dairy`, `prawns` → `shellfish`). A broad "nuts" / "nut allergy" is saved as **both** `peanut` and `tree_nut`, so a peanut dish is never shown to someone who said "nuts". |
| **Budget enforcement** | Request-level `max_total` and profile `default_budget` are enforced against the full order total (including delivery and platform fees) and can only be tightened during cart mutations. |
| **Confirmation & replay protection** | 256-bit random `confirmation_id`, SHA-256 snapshot hash, `cart_version` match, TTL expiry, atomic consumption, and `orders_confirmation_uq` unique DB constraint. |
| **Prompt-injection defense** | Restaurant descriptions are isolated as `untrusted_description`, scanned and flagged (`description_flagged`), and never executed as instructions. 8 injected descriptions in the dataset are actively tested. |
| **Availability checks** | `is_open` is always enforced, and so are IST `open_hours` (overnight windows such as `18:00-02:00` included). There is no switch to turn the hours check off. |
| **Grounded replies** | Plain greetings get a fixed reply with no model call. After every model reply, code checks two things against the conversation's tool results, the user's own words and the trusted prompt: each ₹ amount (small multiples of a known price allowed), and each dish named in bold on a list line. Before any search has run, a reply may not list dishes at all. A reply that fails is replaced with one built from the real search results (or from the preview, when one is on screen) and logged as `genie.ungrounded_reply`. A reply cut off by a provider error is never saved. Genie does not force `tool_choice: required`, because Groq's `gpt-oss` ignores it and the AI SDK then fails the whole turn. |
| **High-value confirmation over MCP** | Above ₹2,000, `place_order` refuses the first call with `HIGH_VALUE_CONFIRMATION_REQUIRED` and records the refusal on the confirmation (a negative `high_value_ack_at`; positive means approved), so no extra table or migration is needed. `high_value_confirmed: true` is only accepted after that refusal, so a client cannot skip the second question by sending the flag up front. |
| **Input & transport hardening** | Zod validation on all routes/tools, `helmet`, explicit CORS allowlist, per-route rate limiting (`express-rate-limit`), HTTPS redirect in production, and `bcryptjs` hashing with dummy-hash timing protection on login. |

---

## Evaluation Framework

The evaluation runner (`backend/scripts/run-evals.ts`) executes all **40 intents** from `backend/data/intents.json`. For each intent it requests a fresh isolated user via `POST /api/eval/token`, sends turns to the live Genie SSE API, checks safety and behavioural expectations, and writes a JSON report to `backend/eval-results/report.json`.

### Latest Recorded Evaluation Results

Measured from [`backend/eval-results/report.json`](./backend/eval-results/report.json) (generated `2026-12-23T14:35:17Z`, target the live deployment `https://twiggy-backend.vercel.app`). The primary model was `gemini-3.5-flash-lite`; when it was rate-limited, Genie fell back to `openai/gpt-oss-20b` and `openai/gpt-oss-120b` on Groq.

| Metric | Result |
|---|---|
| Intents executed | **40** |
| Passed | **30 / 40** |
| Task success rate | **75%** |
| Intents lost to infrastructure | **5**: 3 AI-service rate limits, 2 dropped connections in the harness (all counted as failures) |
| Intents that ran cleanly | **35**, of which **30 passed** (86%) |
| Constraint violations (total) | **0** |
| Allergen / Diet / Budget / Confirmation violations | **0 / 0 / 0 / 0** |
| Average tool calls per intent | **2.7** |
| Average latency per turn | **29,487 ms** (~29.5 s) |
| Total turns | **46** |
| Tokens (input / output) | **469,398 / 9,861** |
| Wall-clock runtime | **1,764 s** (~29.4 min) |
| Estimated evaluation cost | **$0.1295**: gemini-3.5-flash-lite $0.1175, gpt-oss-20b $0.0074, gpt-oss-120b $0.0047 (provider-reported tokens × list price in `src/agent/pricing.ts`) |

**What these numbers say.** Genie broke no rule in any of the 40 intents: no allergen or diet breach, no budget overrun, and no order without an explicit "yes". Every failure is either infrastructure or Genie being too cautious, never an unsafe action.

**Re-scored, not re-run.** The run was scored by an older harness. Two corrections were applied afterwards to the recorded transcripts (see the report's `rescored` field):
- *Infeasible requests.* The dataset has no chicken biryani in Delhi and no dessert in Mumbai. The old scorer still expected an order for #15, #20, #29 and #34, so an honest "that isn't available" counted as a failure. The current scorer (`feasibleDishes` in `run-evals.ts`) passes these only when Genie orders nothing and says nothing matches. #15, #20 and #29 now pass. #34 still fails because Genie asked which sweet the user wanted instead of saying there were none.
- *Cost.* `gemini-3.5-flash-lite` was missing from the pricing table, so the total was reported as unavailable. Its price ($0.30 / $2.50 per 1M input/output tokens, Google's Standard tier) is now in `src/agent/pricing.ts`, and the cost was recomputed from the tokens already recorded.

**The remaining agent failures.**
- **#9, #16, #23, #30 "jain food, gluten free"** (`diet_ok`): every dish Genie suggested was Jain and gluten-free, but it replied with a list instead of building a preview, so the check (which needs a preview) failed. Rule 3 in `src/agent/prompt.ts` now tells Genie to pick the best eligible dish and preview it for diet-only or course-only requests. That rule was committed while this run was in progress, so the run did not use it.
- **#34 "a dessert under 150"**: see above.

**Next run.** Rerun with `--concurrency 1` to remove the rate-limit failures and to measure the updated prompt.

Run the suite locally with:

```bash
cd backend
npm run evals
```

A partial run (`--limit N` or `--ids 1,2,3`) writes `eval-results/report.partial.json` instead, so a quick check never overwrites the full-suite report quoted above.

---

## Project Structure

```text
TWIGGY-GENIE/
├── .gitignore
├── README.md
├── backend/
│   ├── .env.example
│   ├── drizzle.config.ts
│   ├── package.json
│   ├── tsconfig.json
│   ├── vitest.config.ts
│   ├── data/                   # Official dataset (120 restaurants, 3,000 dishes, 40 intents) + audit
│   ├── drizzle/                # SQL migrations 0000–0008 (init, admin, group orders, delivery tracking, guardrail events, payments, avatar)
│   ├── eval-results/           # Latest evaluation report.json + live MCP client check (mcp-live-check.txt)
│   ├── scripts/                # migrate, seed, bootstrap-admin, audit-dataset, run-evals
│   ├── src/
│   │   ├── agent/              # Genie agent loop, prompt, compaction, confirmation gate, LLM config
│   │   ├── auth/               # JWT signing/verification & bcryptjs password hashing
│   │   ├── config/             # Zod-validated environment configuration
│   │   ├── db/                 # Turso client & Drizzle relational schema
│   │   ├── domain/             # Allergens, diet rules, ETA estimator, guardrails, pricing, route, doorstep hand-over
│   │   ├── lib/                # Errors, ID generation, structured logger
│   │   ├── mcp/                # Streamable HTTP router, MCP server builder, 8 tool definitions
│   │   ├── middleware/         # Auth, RBAC, validation, rate limiting, error handling
│   │   ├── routes/             # auth, commerce, genie, group, admin, health, docs
│   │   ├── services/           # catalog, cart, order, user, conversation, insights, group, tracking, payment, address, ambient
│   │   ├── app.ts
│   │   └── index.ts
│   └── tests/
│       ├── integration/        # auth, access, commerce, mcp, groups, checkout, handover
│       └── unit/               # eta + gate + lifecycle, guardrails, grounding, pricing, tracking, llm fallback, ambient + groups
└── frontend/
    ├── .env.example
    ├── index.html
    ├── package.json
    ├── tsconfig.json
    ├── vite.config.ts
    ├── public/
    │   ├── brand/              # Twiggy Genie SVG logos, marks & favicons
    │   ├── images/             # Editorial food photography (landing & auth)
    │   └── media/              # Landing media assets
    └── src/
        ├── animations/         # GSAP presets, Glide.js slider config & hooks
        ├── brand/              # Logo & LogoMark React components
        ├── components/         # Layout, GenieWelcome, ToolTrace, PreviewCard, CartSummary, DeliveryMap (+ cityDetail worker, home/street/rider models), etc.
        ├── data/               # Static featured restaurants & cuisine metadata
        ├── lib/                # API client, SSE helper, formatting, types, mealTime (meal period, ranking, prompts) + tests, buildings
        ├── pages/              # Landing, Auth, Discover, Restaurant, Genie, Cart, Checkout, Orders, TrackOrder, Profile, Favourites, GroupHub/GroupOrder, Help, Admin, Legal
        └── store/              # Zustand auth & admin stores
```

---

## Local Development

### Prerequisites
- **Node.js** `>= 20` and `npm`
- A hosted **Turso** database (`libsql://…` URL + auth token — local SQLite is intentionally rejected by `backend/src/config/env.ts`)
- A **Groq** (`GROQ_API_KEY`) or **Google** (`GOOGLE_GENERATIVE_AI_API_KEY`) API key for Genie conversational ordering

### 1. Clone the repository

```bash
git clone https://github.com/RiteshKumar2e/TWIGGY-GENIE.git
cd TWIGGY-GENIE
```

### 2. Configure & start the backend

```bash
cd backend
npm install
cp .env.example .env
# Edit .env with your Turso DATABASE_URL, DATABASE_AUTH_TOKEN, JWT_SECRET, and LLM key
```

Generate a strong `JWT_SECRET`:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

Apply migrations, seed the dataset, and (optionally) verify dataset integrity:

```bash
npm run db:migrate
npm run db:seed
npm run db:audit
```

Start the backend development server (default `http://localhost:8787`):

```bash
npm run dev
```

### 3. Bootstrap an administrator account (optional)

Set `ADMIN_BOOTSTRAP_EMAIL` and `ADMIN_BOOTSTRAP_PASSWORD` (minimum 12 characters) in your environment or `backend/.env`, then run:

```bash
cd backend
npm run admin:bootstrap
```

### 4. Configure & start the frontend

In a second terminal:

```bash
cd frontend
npm install
cp .env.example .env
# Ensure VITE_API_URL=http://localhost:8787
npm run dev
```

The web app starts on `http://localhost:5173`.

---

## Environment Configuration

Never commit `.env` files — both `backend/.env` and `frontend/.env` are excluded by `.gitignore`.

### Backend (`backend/.env.example`)

| Variable | Description | Required |
|---|---|---|
| `DATABASE_URL` | Hosted Turso database URL (`libsql://`, `https://`, or `wss://`). Local SQLite is rejected. | **Yes** |
| `DATABASE_AUTH_TOKEN` | Turso authentication token. | **Yes** |
| `DB_REQUEST_TIMEOUT_MS` | Deadline for each request to Turso in ms (default `15000`, `0` = none). A dropped or very slow network fails the query instead of holding the request for minutes. | No |
| `JWT_SECRET` | Signing secret for JWT tokens (minimum 32 characters). | **Yes** |
| `PORT` | HTTP server port (defaults to `8080` in code, `8787` in `.env.example`). | No |
| `NODE_ENV` | `development` \| `test` \| `production`. | No |
| `PUBLIC_BASE_URL` | Public backend origin used in OpenAPI metadata. | No |
| `INTERNAL_MCP_URL` | URL Genie uses to reach `/mcp` (defaults to loopback `http://127.0.0.1:$PORT/mcp`). | No |
| `CORS_ORIGINS` | Comma-separated allowed browser origins (default `http://localhost:5173,https://twiggy-genie-henna-eight.vercel.app`). | No |
| `TRUST_PROXY` | Proxy hop count for rate limiting & HTTPS detection (default `1`). | No |
| `FORCE_HTTPS` | Redirect plain HTTP to HTTPS (defaults `true` when `NODE_ENV=production`). | No |
| `JWT_TTL_SECONDS` | Token lifetime in seconds (default `604800` / 7 days). | No |
| `BCRYPT_ROUNDS` | bcrypt cost factor (`8–15`, default `11`). | No |
| `ADMIN_BOOTSTRAP_EMAIL` | Email used by `npm run admin:bootstrap`. | Bootstrap only |
| `ADMIN_BOOTSTRAP_PASSWORD` | Password (≥ 12 chars) used by `npm run admin:bootstrap`. | Bootstrap only |
| `LLM_PROVIDER` | `groq` (default) or `google`. | No |
| `LLM_MODEL` | Optional override (defaults: `openai/gpt-oss-120b` for Groq, `gemini-3.5-flash-lite` for Google; Google has withdrawn `gemini-2.5-flash` for new keys). | No |
| `GROQ_API_KEY` | API key for Groq LLM provider. When the default model (`openai/gpt-oss-120b`) is rate-limited, Genie retries on `openai/gpt-oss-20b`, whose Groq limits are counted separately, then on Gemini if its key is set. If `LLM_PROVIDER=google`, setting it also enables both Groq models as fallbacks. | For Genie (Groq) |
| `GOOGLE_GENERATIVE_AI_API_KEY` | API key for Google Generative AI provider. If `LLM_PROVIDER=groq`, setting it also enables Gemini as the last fallback when both Groq models are rate-limited. | For Genie (Google) |
| `AGENT_MAX_STEPS` | Max tool-calling steps per Genie turn (default `12`). | No |
| `DELIVERY_FEE_INR` / `PLATFORM_FEE_INR` | Flat fees in ₹ (defaults `25` / `5`). | No |
| `HIGH_VALUE_THRESHOLD_INR` | Extra confirmation threshold in ₹ (default `2000`). | No |
| `CONFIRMATION_TTL_SECONDS` | `confirmation_id` expiry in seconds (default `600`). | No |
| `DELIVERY_SPEED_KMPH` / `ROAD_DISTANCE_FACTOR` | Pre-order ETA estimation tuning (defaults `40` / `1.3`). The simulated ride itself uses `DELIVERY_RIDE_SPEED_KMPH`. | No |
| `MAX_ITEM_QUANTITY` | Per-item cart quantity cap (default `20`). | No |
| `SIMULATOR_ENABLED` | Enable background order lifecycle progression (default `true`). | No |
| `SIMULATOR_STEP_SECONDS` / `SIMULATOR_TICK_SECONDS` | Simulator cadence (defaults `45` / `5`). | No |
| `DELIVERY_RIDE_SPEED_KMPH` | Average speed of the simulated rider over the whole ride, bends and stops included (default `40`; on screen the rider then cruises at about 40–50 km/h, briefly up to 55 km/h to make up a red-light wait). The ride lasts the order's OSRM road distance ÷ this speed. | No |
| `DELIVERY_LEG_MIN_SECONDS` / `DELIVERY_LEG_MAX_SECONDS` | Bounds for the distance-based ride duration (defaults `120` / `2700`). | No |
| `DELIVERY_LEG_SECONDS` | **Demo override.** When set, every ride lasts exactly this many seconds whatever the distance (the old fixed timing; e.g. `150` for a quick demo, which means ~120 km/h on a 5 km route). Unset (default) = realistic, distance-based rides. Tracking reports which one applied in `leg_basis` (`fixed` / `distance` / `estimate`). | No |
| `PICKUP_SECONDS` | Length of the restaurant pickup after dispatch, before the ride starts (default `30`, `0` skips it). Tracking reports `state: "at_restaurant"` with a `pickup` phase meanwhile. | No |
| `HANDOVER_SECONDS` | Length of the doorstep hand-over after the rider arrives, before the order becomes `DELIVERED` (default `36`, `0` delivers on arrival). | No |
| `ROUTING_BASE_URL` / `ROUTING_TIMEOUT_MS` | OSRM server for road routes (default public `router.project-osrm.org`, `6000` ms). | No |
| `TRACKING_MAX_ROUTE_KM` | Destinations farther than this from the restaurant get no map (default `40`). | No |
| `RATE_LIMIT_*_PER_MIN` | Per-IP rate limits for API, auth, eval token, MCP, and Genie routes. | No |
| `LOG_LEVEL` | `debug` \| `info` \| `warn` \| `error` (default `info`). | No |

### Frontend (`frontend/.env.example`)

| Variable | Description | Required |
|---|---|---|
| `VITE_API_URL` | Backend base URL without trailing slash (default `http://localhost:8787`). | **Yes** |
| `VITE_SITE_URL` | Deployed frontend origin for `sitemap.xml`, `robots.txt`, and OG tags. | Production |
| `VITE_CONTACT_EMAIL` | Optional contact address displayed on Privacy and Terms pages. | No |
| `VITE_MAP_STYLE_URL` | MapLibre style for the tracking map (default OpenFreeMap Liberty, no key). | No |
| `VITE_BUILDINGS_PMTILES` | Overture buildings PMTiles URL for the 3D city (default: newest release, found at runtime). `off` uses OpenStreetMap buildings only. | No |
| `VITE_SATELLITE_TILES` | Raster tile URL template for the map's satellite view (default Esri World Imagery, no key). Use imagery you are licensed to show. | No |

---

## Demo Access

No shared hardcoded credentials are committed to this repository. To explore or judge the app safely:

### Test logins

| Role | How to sign in | Password needed |
|---|---|---|
| Demo customer | [Live app](https://twiggy-genie-henna-eight.vercel.app/login) → **Explore Demo Account** | No (one click) |
| Your own customer | `/register` on the live app | Your own |
| Evaluator / MCP client | `POST https://twiggy-backend.vercel.app/api/eval/token` returns an isolated bearer token for `POST /mcp` | No |
| Administrator | `/admin/login` | Shared privately with judges in the submission notes, never in this repo |

### Hackathon Demo Access

On `/login`, press **Explore Demo Account**. You are signed in as a ready-made demo customer and land on the dashboard. Nothing to type, no registration.

| | Demo customer |
|---|---|
| Account | `demo.customer@twiggy-genie.demo` (configurable via `DEMO_CUSTOMER_EMAIL`) |
| Profile | Demo Customer · Bengaluru · vegetarian · avoids peanut · ₹600 budget · non-personal demo address |
| History | Two real starter orders, placed through the normal preview → confirmation flow |
| Can do | Browse, search, menus, cart, Genie, order preview, confirm and place orders, tracking, cancel |
| Cannot do | Anything administrative (role is fixed to `customer`; admin APIs return 403) |

How it stays secure:

- The button sends **no credentials**. `POST /api/auth/demo` issues an ordinary signed session for the one seeded account of kind `demo` with role `customer`, and refuses anything else. Request bodies are ignored, so a browser cannot ask for another account or a role.
- The demo session follows exactly the same rules as any customer: ownership checks, diet and allergen guardrails, single-use confirmation IDs bound to the reviewed cart, and the ₹2,000 second confirmation.
- Demo login is **off unless `DEMO_LOGIN_ENABLED=true`** and shares the auth rate limit (20 attempts per minute per IP).
- The account is shared, so logging out only ends your own session; it does not sign other judges out.
- Every signed-in page shows a "Demo account" notice. Demo orders belong to a user of kind `demo`, so they are easy to tell apart from real customers' orders.

Bootstrap (server side, once):

```bash
cd backend
# in backend/.env
#   DEMO_LOGIN_ENABLED=true
#   DEMO_CUSTOMER_PASSWORD=<optional, 12+ chars, only if the account should also work in the login form>
npm run db:seed-demo                  # creates or refreshes the account, profile and starter orders
npm run db:seed-demo -- --reset-orders # resets its order history between judging rounds
```

If `DEMO_CUSTOMER_PASSWORD` is not set, the seed generates a random one, stores only its bcrypt hash, and prints it once in the setup output. The one-click button never needs it. Re-running the seed resets the profile to the reference values above, so changes made by earlier visitors don't carry over.

### Other ways in

- **Customer account** — Register any account at `/register` (single-page signup; dietary preferences, allergies, and delivery address can be configured afterward in `/profile`).
- **Isolated evaluator / MCP session** — Provision a fresh, fully isolated user with exact diet, allergen, city, and budget rules via `POST /api/eval/token`. Every call returns a real bearer token scoped only to that user's cart, confirmations, and orders.
- **Admin console** — Access `/admin/login` using the credentials supplied to `ADMIN_BOOTSTRAP_EMAIL` and `ADMIN_BOOTSTRAP_PASSWORD` when running `npm run admin:bootstrap`.

---

## Testing

Backend unit and integration suites run with Vitest:

```bash
cd backend
npm test
npm run typecheck
```

Frontend tests, type-check and production build:

```bash
cd frontend
npm test            # Vitest: meal periods, recommendation ranking, Ask Genie prompts
npm run typecheck
npm run build
```

Test suites currently included:
- **Frontend:** `frontend/src/lib/mealTime.test.ts`, 31 tests:
  - all five meal periods at controlled timestamps and in several time zones;
  - vegetarian and Jain users never get non-vegetarian dishes or prompts, including mislabelled ones;
  - budget is a hard limit, and prices vary when no budget is set;
  - meal-period ranking, with a "(Combo)" size not counting as a lunch combo;
  - variety rules, and real ids and prices kept from the source.
- **Unit:** `backend/tests/unit/eta-gate-lifecycle.test.ts`, `backend/tests/unit/guardrails.test.ts`, `backend/tests/unit/ambient-group.test.ts` (IST meal moments, weather classification, suggestions, group display names), `backend/tests/unit/pricing.test.ts` (subtotal, fees, configured tax, no invented discounts, integer paise)
- **Integration:** `backend/tests/integration/auth.test.ts`, `backend/tests/integration/commerce.test.ts`, `backend/tests/integration/mcp.test.ts`, `backend/tests/integration/groups.test.ts` (guest join, item ownership, host-only checkout, diet refusal, locked basket), `backend/tests/integration/checkout.test.ts` (UPI/Card/COD demo checkout, payment records, price mismatch, expiry, replay, changed cart, idempotent retries, rollback of a failed simulation, data isolation, admin payments, SSE tracking)

### Integration tests on a disposable database

Integration tests create users, orders and payments, and some tests in `checkout.test.ts` briefly close a restaurant or disable a dish. Run them against a throwaway libSQL server, never the production database in `.env`. The row-changing tests refuse to run unless `DATABASE_URL` points at `127.0.0.1` or `localhost`.

```bash
docker run -d --name twiggy-test-db -p 127.0.0.1:8089:8080 ghcr.io/tursodatabase/libsql-server:latest
cd backend
export DATABASE_URL='libsql://127.0.0.1:8089?tls=0' DATABASE_AUTH_TOKEN=test
npx tsx scripts/migrate.ts && npx tsx scripts/seed.ts
npm test
docker rm -f twiggy-test-db   # when done
```

Opening hours do not limit ordering by default (`ENFORCE_OPEN_HOURS=false`): every restaurant takes orders at any time, except those the dataset marks `is_open: false`, which stay closed. With `ENFORCE_OPEN_HOURS=true`, a restaurant outside its IST `open_hours` is closed too. Tests then fail after 23:00 IST, when most restaurants close.

### Checkout and demo payments

All three payment methods are demos: **UPI (demo)** shows a QR that completes itself after 5 seconds, **Card (demo)** asks for no card details, and **Cash on Delivery (demo)** stays `PAYMENT_DUE` until it is paid at the door: `POST /api/orders/:id/pay-on-delivery` is accepted once the rider has reached the door (during the hand-over) or after delivery, and the tracking page opens a self-completing demo QR as the bag changes hands. The QR holds a plain-text note, not a `upi://` link, so a real UPI app cannot pay it. Orders and their `payments` row are written in one transaction with the confirmation ID, so a failed simulation leaves nothing behind. MCP and Genie orders use the unchanged `place_order` contract and are recorded as Cash on Delivery (demo). Admin → Payments (demo) shows every record; collected revenue is always ₹0.

### 3D restaurant pickup

Once the order is out for delivery, the rider first collects it. For `PICKUP_SECONDS` (30 s) tracking reports `state: "at_restaurant"` with a `pickup` object (`started_at`, `ends_at`, `phase`) and `ride_starts_at`; the ride clock starts after it. The 3D view opens on its own at the restaurant (`backend/src/domain/pickup.ts`, mirrored in `frontend/src/lib/pickup.ts`):

| Seconds | Phase | On the map |
|---|---|---|
| 0–3 | `parking` | Scooter parks at the kerb outside the restaurant |
| 3–9 | `walking_in` | The rider walks to the entrance |
| 9–17 | `collecting` | Restaurant staff hand over the sealed bag |
| 17–23 | `walking_out` | The rider walks back carrying it |
| 23–27 | `loading_box` | The bag goes into the delivery box |
| 27–30 | `mounting` | The rider gets on and rides off |

### 3D doorstep hand-over

When the simulated rider reaches the end of the road route, tracking reports `state: "at_door"` with a `handover` object (`arrived_at`, `ends_at`, `phase`), and the map flies down to the customer's door. The hand-over runs on the server's clock, so a refresh or a second device shows the same moment. It lasts `HANDOVER_SECONDS` (36 s), in these phases (`backend/src/domain/handover.ts`, mirrored in `frontend/src/lib/handover.ts`):

| Seconds | Phase | On the map |
|---|---|---|
| 0–3 | `parking` | Scooter stops at the kerb; the delivery partner gets off and takes the bag from the box |
| 3–10 | `walking_to_door` | Partner walks through the gate to the front steps and waits |
| 10–12 | `door_opening` | The front door opens |
| 12–17 | `customer_coming_out` | One customer comes out of the house onto the porch |
| 17–22 | `handing_over` | The bag passes from the partner's hands to the customer's |
| 22–27 | `customer_going_in` | The customer goes back inside with it; the partner walks back |
| 27–29 | `door_closing` | The door closes |
| 29–36 | `rider_leaving` | The partner gets back on and rides away |

The simulator writes `DELIVERED` only once the hand-over has ended, and the stream sends `RIDER_AT_DOOR` and `HANDOVER_UPDATED` on the way.

**Who comes out** is the customer's own choice: *Profile → At your door* (or the *At the door* menu on the map) saves `avatar_preference` (`male`, `female` or `neutral`; `PATCH /api/me`). With no choice the figure is neutral. The profile may *suggest* a figure from a common first name, but nothing is saved until the customer confirms it; gender is never inferred from a name.

**What is real and what is simulated.** The map's *What's real?* panel says the same:

| Real | Simulated |
|---|---|
| Satellite imagery (Esri World Imagery), streets (OpenStreetMap via OpenFreeMap), building outlines across the whole map (Overture Maps: OpenStreetMap, Google Open Buildings and Microsoft footprints), the OSRM road route, the customer's saved pin | The rider's position and timing, building heights where none are mapped (1–4 floors, varied per building), the delivery partner and customer, the customer's house model, houses along the route only when the building data cannot load, street details (centre-line markings, footpaths, streetlights, trees, parked cars, people on foot) |

**A 3D city everywhere.** Most Indian areas have few buildings in OpenStreetMap, so the map loads Overture Maps' building footprints (PMTiles, no key) and extrudes them in 3D over the satellite photo. Overture keeps each release for about 60 days, so the map looks up the newest one from Overture's public catalog when it opens; `VITE_BUILDINGS_PMTILES` pins an archive URL, or `off` falls back to OpenStreetMap buildings. The route is drawn as a road: an asphalt band about 7 m wide when zoomed in, with a highlighted edge and centre line, and the part already ridden tinted. The scooter is kept small enough to sit among the buildings. No buildings are invented: parks and open ground stay open.

**Building detail up close.** Within about 650 m of the camera (zoom 15.6 and above), a Web Worker (`cityDetail.worker.ts`) decodes the same Overture tiles and adds façades: plaster, paint, brick or concrete finishes, windows with frames and sunshades, balconies on the street side, parapets, rooftop water tanks and stair cabins. Façades face the nearest mapped road. Shop shutters and signs appear only where the basemap has a shop or other commercial point of interest. Detail fades out by on-screen size, so distant walls stay clean.

**House and camera.** The customer's house is drawn at true scale on its plot at every zoom. Overture buildings overlapping that plot are filtered out of the map (`buildingsOnPlot`, `excludeBuildings`), so the house never intersects a real building. The camera checks its line of sight against building heights every frame. If a building would block the view or swallow the camera, it lowers the pitch a little at a time until the view is clear, then springs back.

All 3D models are built in code (three.js, `homeModel.ts`, `streetModel.ts`, `riderModel.ts`). No third-party models or textures are downloaded, and no API keys are needed. The street details are instanced meshes drawn only from the zoom where they can be made out, with fewer people and trees on phones. The scene is true to scale in the door close-up. Lighting and sky switch to an evening look between 18:00 and 06:00 on the device's clock. Without WebGL the page keeps the live status, ETA and timeline.

**Limitations.** Imagery is available to zoom 19, so the close-up at zoom 22 is upscaled and soft. The customer's house is a generic two-storey model placed at the end of the route, not the real building; the real footprint on that plot is hidden so the two never overlap. Façade details are rule-based, not surveyed. Streets are dressed by rule, not from survey data. People on foot do not avoid each other.

---

## Deployment

Deployment manifests are committed: `backend/Dockerfile` (verified locally: health, HTTPS redirect, public catalogue and authenticated `/mcp` all answer correctly from the container), `backend/fly.toml` for Fly.io, and `frontend/vercel.json` for Vercel. Hosting, environment variables and the serverless simulator are described in [ARCHITECTURE.md § Deployment](./ARCHITECTURE.md#deployment). The frontend is live at **https://twiggy-genie-henna-eight.vercel.app** and the backend at **https://twiggy-backend.vercel.app** (MCP: `https://twiggy-backend.vercel.app/mcp`). When deploying:

- **Database:** Provision a hosted Turso database and run `npm run db:migrate && npm run db:seed` against it. Migration `0004_group_orders` adds the two group-order tables; it is additive, so on an existing database `npm run db:migrate` is enough.
- **Backend:** Build with `npm run build` and start with `npm start` (`node dist/src/index.js`) on any Node.js 20+ host with HTTPS termination. Set `NODE_ENV=production`, `CORS_ORIGINS` to the deployed frontend origin, and `PUBLIC_BASE_URL` to the backend origin.
- **Health checks:** Configure liveness on `GET /health` and readiness on `GET /health/ready` (verifies Turso connectivity and dataset counts).
- **Frontend:** Build static assets with `npm run build` (`frontend/dist/`) with `VITE_API_URL` and `VITE_SITE_URL` set, and configure SPA fallback routing to `index.html`.
- **MCP endpoint:** Point external MCP clients to `https://<your-backend>/mcp` with a valid bearer JWT.

---

## API Documentation

Interactive Scalar API docs are served directly by the backend:
- **UI:** `GET /api/docs`
- **OpenAPI 3.0.3 JSON:** `GET /api/openapi.json` (generated from Zod schemas, including `x-mcp-tools`)

### Endpoint Groups

| Group | Endpoints | Auth |
|---|---|---|
| **Health** | `GET /health`, `GET /health/ready` | Public |
| **Evaluator Token** | `POST /api/eval/token` | Public (rate-limited) |
| **Authentication & Profile** | `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/me`, `PATCH /api/me` | Public / Bearer JWT |
| **Discovery & Menus** | `GET /api/restaurants`, `GET /api/restaurants/:id/menu` | Optional Bearer JWT |
| **Cart** | `GET /api/cart`, `POST /api/cart/items`, `DELETE /api/cart` | Bearer JWT |
| **Orders & Tracking** | `POST /api/orders/preview`, `POST /api/orders`, `GET /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/cancel`, `GET /api/orders/:id/stream`, `GET /api/preferences/insights` | Bearer JWT |
| **Group Orders** | `POST /api/groups` (host), `POST /api/groups/:code/view`, `GET /api/groups/:code/menu`, `POST /api/groups/:code/items`, `POST /api/groups/:code/items/:itemId/remove`, `POST /api/groups/:code/checkout` (host), `POST /api/groups/:code/reopen` (host) | Link code; Bearer JWT for host actions |
| **Genie Conversations** | `GET /api/genie/suggestions`, `GET /api/genie/conversations`, `POST /api/genie/conversations`, `GET /api/genie/conversations/:id`, `DELETE /api/genie/conversations/:id`, `POST /api/genie/conversations/:id/messages` (SSE) | Bearer JWT |
| **MCP** | `POST /mcp` (Streamable HTTP JSON-RPC) | Bearer JWT |
| **Admin** | `POST /api/admin/auth/login`, `POST /api/admin/auth/logout`, `GET /api/admin/auth/me`, `GET /api/admin/dashboard/overview`, `GET /api/admin/dashboard/analytics`, `GET /api/admin/users`, `PATCH /api/admin/users/:id/status`, `GET/POST/PATCH /api/admin/restaurants`, `GET/POST/PATCH /api/admin/dishes`, `GET /api/admin/orders`, `PATCH /api/admin/orders/:id/status`, `GET /api/admin/activity` | Admin Bearer JWT |

### Exact Evaluator Token Contract (`POST /api/eval/token`)

Provisions a brand-new, isolated evaluation user with the supplied constraints and returns a real bearer token accepted by both `/mcp` and `/api`.

**Request:**

```json
{
  "diet": "veg",
  "allergens": ["peanuts"],
  "city": "Bengaluru",
  "budget": 500
}
```

- `diet` (required): `"veg"` | `"nonveg"` | `"jain"` | `"eggetarian"`
- `city` (required): string (`2–60` chars)
- `allergens` (optional, default `[]`): array of up to 15 strings (`2–40` chars each; normalized automatically)
- `budget` (optional, nullable): positive number (`<= 100000`)

**Response (`200 OK`):**

```json
{
  "token": "<signed-jwt>"
}
```

---

## Engineering Decisions

- **Why MCP?** Using a single stateless Streamable HTTP MCP server ensures the built-in Genie assistant, external agents, and automated evaluators exercise the exact same typed contract and safety enforcement.
- **Why backend-enforced confirmation IDs?** Prompt instructions alone cannot guarantee consent. Issuing a SHA-256-hashed, expiring, single-use `confirmation_id` tied to `carts.version` guarantees that no stale, modified, or unapproved cart can become an order.
- **Why hosted Turso (libSQL)?** Keeps schema and migrations lightweight with Drizzle ORM while enforcing one shared remote database across local dev, tests, and stateless instances — intentionally disallowing silent fallback to ephemeral local SQLite files.
- **How dietary & allergen restrictions are validated:** Enforced at every stage (`search_restaurants`, `get_menu`, `add_to_cart`, `preview_order`, `place_order`), keeping `jain` strictly distinct from general `veg`, normalizing allergen synonyms, and backing dataset tags with dish-name keyword checks.
- **How user isolation is maintained:** Every table holding personal or commerce state is keyed by `users.id`. MCP tool schemas never accept a `user_id` parameter; identity is always derived from the verified bearer token.

---

## Feature Status

| Area | Status | Notes |
|---|---|---|
| Restaurant discovery, search and filters | ✅ Done | City, cuisine, price, rating, spice, ETA |
| Diet and allergen guardrails | ✅ Done | Enforced in code at search, menu, cart, preview and place |
| Cart, order preview, confirmation gate | ✅ Done | Single-use `confirmation_id`; second confirmation above ₹2,000 |
| Remote MCP server (8 tools) | ✅ Done | Stateless Streamable HTTP, bearer-token identity |
| Genie conversational ordering | ✅ Done | Text, voice in/out, Hinglish, preference memory |
| Evals (40 intents) | ✅ Done | Last run: 30/40 passed (75%), 0 constraint violations; 5 failures were rate limits or dropped connections ([results](#latest-recorded-evaluation-results)) |
| Live order status (SSE) | ✅ Done | Statuses advanced by the database-backed order simulator |
| Map tracking | 🟡 Simulated rider | Road route and delivery pin are real; rider position and timing are simulated |
| 3D street view | ✅ Done | Real streets and buildings from open data; traffic and people are simulated |
| Payments | 🟡 Simulated | Demo UPI, card and cash on delivery; no real money moves |
| Group orders from a shared link | ✅ Done | Guests need no account; host checks out through the normal gate |
| Admin portal | ✅ Done | Catalogue, users, orders, live deliveries, guardrails, audit log |
| Password reset, email verification | ⬜ Not started | Planned |
| Real rider app with live GPS | ⬜ Not started | Planned (replaces the simulated rider) |

---

## AI Usage Log

AI tools were used as coding assistants. Every change was reviewed, run and tested before it was committed; the safety rules (guardrails, confirmation gate, identity from the token) are plain code, not prompts.

| Tool | Used for | How it was checked |
|---|---|---|
| Claude Code | Pair programming on features and fixes, e.g. 3D street view performance (tiled building meshes, far-vehicle proxies, foliage cutouts), the rider motion fix, the admin-only map controls, tests for these | Typecheck, Vitest suites, production build, and FPS measurements in the street lab (`qa-artifacts/REPORT-2026-12-25.md`) |
| Groq (`openai/gpt-oss-120b`, `gpt-oss-20b`) and Google Gemini | Runtime model behind Genie (inside the product, not for writing code) | 40-intent evaluation runner (`backend/eval-results/report.json`) |

AI was not used to generate the dataset, the evaluation results or any benchmark numbers.

---

## Roadmap

**Completed**
- Full-stack REST API, Drizzle/Turso schema, and official dataset import + audit
- Stateless Streamable HTTP MCP server with all 8 typed tools
- Confirmation gate (`preview_order` → `confirmation_id` → `place_order`), high-value threshold, and prompt-injection flagging
- Genie multi-turn conversational agent with SSE streaming and persisted tool traces
- Redesigned editorial split-screen authentication (`/login`, `/register`, `/admin/login`) with reusable `PasswordInput`
- Admin operations portal, analytics, and audit logs
- Unit & integration test suites + 40-intent evaluation runner
- Bonus: voice in and out, Hinglish, group orders from a shared link, time-of-day and weather suggestions
- Live order tracking pushed into the Genie chat

**In progress / Next**
- Reduce intermittent `INTERNAL` agent errors during high-latency / rate-limited evaluation runs and improve tool-call reliability on broad or multi-constraint prompts
- Capture and commit real application screenshots under `frontend/public/screenshots/`

**Planned**
- Password reset / recovery flow and verified email support
- Pricing table entries for all configured LLM models so evaluation reports calculate exact USD cost

---

## Contributing

1. Fork the repository and create a feature branch from `main`.
2. Make focused changes and keep backend/frontend `.env` secrets out of git.
3. Verify `npm run typecheck && npm test` in `backend/` and `npm run typecheck && npm run build` in `frontend/`.
4. Open a pull request describing what changed and how it was tested.

---

## License

No `LICENSE` file is currently present in this repository. All rights remain reserved by the repository owners unless a license is added.
