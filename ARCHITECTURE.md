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
