import { streamText, tool, jsonSchema, stepCountIs, type ModelMessage, type ToolSet } from 'ai';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { getProfile } from '../services/user.service.js';
import { preferenceInsights } from '../services/insights.service.js';
import { acknowledgeHighValueOrder } from '../services/order.service.js';
import { appendMessage, loadConversation, messageJson, saveState, type MessageRow } from '../services/conversation.service.js';
import { decide, type GenieState } from './confirmGate.js';
import { compactForModel, summarizeInput, summarizeOutput } from './compact.js';
import { coolingDown, estimateCostUsd, getFallbackModels, getModel, noteLimited, type ModelHandle } from './llm.js';
import { knownNumbers, replyFromSearch, ungroundedAmounts, ungroundedNames } from './grounding.js';
import { systemPrompt } from './prompt.js';
import { ambientFor } from '../services/ambient.service.js';

export type GenieEvent =
  | { type: 'meta'; conversation_id: string; turn: number }
  | { type: 'text'; delta: string }
  | { type: 'tool'; id: string; name: string; status: 'running' | 'completed' | 'failed' | 'blocked' | 'awaiting_confirmation'; input?: string; output?: string }
  | { type: 'preview'; preview: unknown }
  | { type: 'cart'; cart: unknown }
  | { type: 'order'; order: unknown }
  | { type: 'done'; message: unknown; usage: TurnUsage }
  | { type: 'error'; code: string; message: string };

export interface TurnUsage {
  provider: string | null;
  model: string | null;
  input_tokens: number;
  output_tokens: number;
  estimated_cost_usd: number | null;
  tool_calls: number;
  latency_ms: number;
}

interface TraceEntry {
  id: string;
  name: string;
  status: 'completed' | 'failed' | 'blocked' | 'awaiting_confirmation';
  input: string;
  output: string;
  ms: number;
}

const HISTORY_ROWS = 16;
const GREETING = /^\s*(hi+|hello|hey+|namaste|good (morning|afternoon|evening))\s*(genie|there)?[\s!.?]*$/i;

// On Vercel there is no loopback server, so Genie calls this deployment's public production domain.
const mcpUrl = () =>
  env.INTERNAL_MCP_URL ??
  (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}/mcp` : `http://127.0.0.1:${env.PORT}/mcp`);

/** Genie talks to Twiggy exclusively through the MCP server, with the user's own bearer token. */
async function connectMcp(accessToken: string): Promise<Client> {
  const client = new Client({ name: 'genie', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl()), {
    requestInit: { headers: { Authorization: `Bearer ${accessToken}`, 'X-Twiggy-Client': 'genie' } },
  });
  await client.connect(transport);
  return client;
}

async function callMcp(client: Client, name: string, args: Record<string, unknown>): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await client.callTool({ name, arguments: args });
  let data = (res.structuredContent as Record<string, unknown> | undefined) ?? undefined;
  if (!data) {
    const first = Array.isArray(res.content) ? (res.content[0] as { type?: string; text?: string } | undefined) : undefined;
    try {
      data = first?.type === 'text' && first.text ? (JSON.parse(first.text) as Record<string, unknown>) : {};
    } catch {
      data = { ok: false, error: { code: 'INTERNAL', message: first?.text ?? 'Unreadable tool result.' } };
    }
  }
  return { ok: res.isError !== true, data };
}

function historyMessages(rows: MessageRow[]): ModelMessage[] {
  let window = rows.slice(-HISTORY_ROWS);
  const firstUser = window.findIndex((r) => r.role === 'user');
  window = firstUser > 0 ? window.slice(firstUser) : window;
  const out: ModelMessage[] = [];
  for (const r of window) {
    if (r.role === 'user') {
      out.push({ role: 'user', content: r.content });
      continue;
    }
    let replayed = false;
    if (r.modelMessagesJson) {
      try {
        const msgs = JSON.parse(r.modelMessagesJson) as ModelMessage[];
        if (Array.isArray(msgs) && msgs.length) {
          out.push(...msgs);
          replayed = true;
        }
      } catch {
        /* fall through to plain text */
      }
    }
    if (!replayed && r.content) out.push({ role: 'assistant', content: r.content });
  }
  return out;
}

const titleFrom = (text: string) => {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > 48 ? `${t.slice(0, 45)}…` : t || 'New conversation';
};

/**
 * Runs one user turn. Emits streaming events and persists the turn.
 * The order-placement decision is made by `decide()` (deterministic), never by the model.
 */
export async function runGenieTurn(params: {
  userId: string;
  accessToken: string;
  conversationId: string;
  text: string;
  emit: (e: GenieEvent) => void;
  signal?: AbortSignal;
}): Promise<void> {
  const { userId, accessToken, conversationId, text, emit } = params;
  const started = Date.now();
  const { conv, messages: rows, state: loadedState } = await loadConversation(userId, conversationId);
  const state: GenieState = { ...loadedState };
  const turn = rows.filter((r) => r.role === 'user').length + 1;
  const isFirstTurn = turn === 1;
  const usage: TurnUsage = { provider: null, model: null, input_tokens: 0, output_tokens: 0, estimated_cost_usd: null, tool_calls: 0, latency_ms: 0 };
  const trace: TraceEntry[] = [];
  let preview: unknown = null;
  // Raw tool results of this turn: the only source the reply may quote prices from (besides history).
  const toolData: string[] = [];
  let lastSearch: Record<string, unknown> | null = null;

  emit({ type: 'meta', conversation_id: conversationId, turn });
  await appendMessage(conversationId, { role: 'user', content: text }, started);

  const client = await connectMcp(accessToken);
  try {
    const finish = async (content: string, modelMessages?: unknown) => {
      usage.latency_ms = Date.now() - started;
      // State first: if the message insert fails, a preview the user already saw must still be approvable.
      await saveState(userId, conversationId, state, isFirstTurn ? titleFrom(text) : undefined);
      const row = await appendMessage(conversationId, { role: 'assistant', content, modelMessages, toolTrace: trace, preview });
      emit({ type: 'done', message: messageJson(row), usage });
    };

    const traced = async (name: string, args: Record<string, unknown>) => {
      const id = `t${trace.length + 1}`;
      const t0 = Date.now();
      emit({ type: 'tool', id, name, status: 'running', input: summarizeInput(name, args) });
      usage.tool_calls++;
      const res = await callMcp(client, name, args);
      toolData.push(JSON.stringify(res.data));
      if (name === 'search_restaurants' && res.ok) lastSearch = res.data;
      const status: TraceEntry['status'] = !res.ok ? 'failed' : name === 'preview_order' ? 'awaiting_confirmation' : 'completed';
      const entry: TraceEntry = { id, name, status, input: summarizeInput(name, args), output: summarizeOutput(name, res.data), ms: Date.now() - t0 };
      trace.push(entry);
      emit({ type: 'tool', id, name, status, input: entry.input, output: entry.output });
      return res;
    };

    // ---- 1. Deterministic confirmation gate (before any model call) ----
    const decision = decide(state, text, turn);
    let serverNote: string | null = null;

    // Anything other than an approval ("make it ten", "raise my budget?", a question) retires the
    // displayed preview. If the cart change then fails, there is no stale preview left for a later
    // "yes" to place; Genie must show a fresh preview first.
    if (decision.action === 'none' && state.pending) {
      state.pending = null;
      state.highValueFirstAckTurn = null;
      serverNote = 'The user replied to the last preview with something other than an approval, so that preview is cancelled and cannot be placed. If the cart is still what they want after this turn, call preview_order again and ask them to confirm the new preview.';
    }

    if (decision.action === 'need_second_ack') {
      await acknowledgeHighValueOrder(userId, decision.confirmationId);
      state.highValueFirstAckTurn = turn;
      usage.estimated_cost_usd = 0;
      const msg = `Just to double-check: this order comes to **₹${decision.total}**, which is above ₹${env.HIGH_VALUE_THRESHOLD_INR}. Reply **yes** once more to place it, or tell me what to change.`;
      emit({ type: 'text', delta: msg });
      await finish(msg);
      return;
    }
    if (decision.action === 'expired') {
      state.pending = null;
      serverNote = 'The previous order preview expired before the user approved it. Call preview_order again, summarise it, and ask the user to confirm.';
    }
    if (decision.action === 'place') {
      const res = await traced('place_order', { confirmation_id: decision.confirmationId });
      state.pending = null;
      state.highValueFirstAckTurn = null;
      if (res.ok) {
        usage.estimated_cost_usd = 0;
        const order = res.data;
        state.lastOrderId = String(order.order_id);
        emit({ type: 'order', order });
        const items = Array.isArray(order.items) ? (order.items as Array<{ name: string; quantity: number }>) : [];
        const r = order.restaurant as { name?: string } | null;
        const pay = order.payment as { method_label?: string; status_message?: string } | null | undefined;
        const msg =
          `Your order is placed! 🎉\n\n**${items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}** from **${r?.name ?? 'the restaurant'}**, total **₹${order.total}**` +
          (order.eta_minutes ? `, arriving in about **${order.eta_minutes} min**.` : '.') +
          (pay?.method_label ? `\n\nPayment: **${pay.method_label}**. ${pay.status_message ?? ''}` : '') +
          `\n\nYou can track it live from the order card, or just ask me "where's my order?".`;
        emit({ type: 'text', delta: msg });
        await finish(msg);
        return;
      }
      const err = (res.data.error ?? {}) as { code?: string; message?: string };
      serverNote = `The user approved the order, but Twiggy rejected placement: ${err.code}: ${err.message}. Explain briefly; if the cart is still valid, call preview_order again and ask the user to confirm the new preview.`;
    }

    // ---- 2. A plain greeting needs no model call: nothing to invent, no tokens spent ----
    if (decision.action === 'none' && !serverNote && GREETING.test(text)) {
      usage.estimated_cost_usd = 0;
      const msg = "Hi! What are you in the mood for? Tell me a dish, a cuisine or a budget (for example \"spicy paneer under 300\") and I'll search Twiggy's live menu for you.";
      emit({ type: 'text', delta: msg });
      await finish(msg);
      return;
    }

    // ---- 3. Model turn with MCP tools ----
    // The primary model, then the fallbacks; models still rate-limited from an earlier turn are skipped.
    const chain: ModelHandle[] = [getModel(), ...getFallbackModels()];
    let handle: ModelHandle = chain.find((h) => !coolingDown(h.modelId)) ?? chain[0]!;
    const tried = new Set<ModelHandle>([handle]);
    usage.provider = handle.provider;
    usage.model = handle.modelId;

    const { tools: mcpTools } = await client.listTools();
    const MUTATING_TOOLS = new Set(['add_to_cart', 'place_order', 'cancel_order']);
    // Cart and order changes that already ran in an earlier attempt of this turn. When a provider
    // error forces a retry, an identical call replays its stored result instead of running again,
    // so a rate limit after "add 1 biryani" can never turn into 2 biryanis.
    const doneMutations = new Map<string, unknown>();
    let attemptMutations: Array<{ key: string; input: string; result: unknown }> = [];
    const mutationKey = (name: string, args: Record<string, unknown>) =>
      `${name}:${JSON.stringify(Object.keys(args).sort().map((k) => [k, args[k]]))}`;
    const tools: ToolSet = {};
    for (const t of mcpTools) {
      tools[t.name] = tool({
        description: t.description ?? t.name,
        inputSchema: jsonSchema(t.inputSchema as Parameters<typeof jsonSchema>[0]),
        execute: async (rawArgs: unknown) => {
          const args = (rawArgs ?? {}) as Record<string, unknown>;
          if (t.name === 'place_order') {
            // The model may never place an order on its own judgement.
            const id = `t${trace.length + 1}`;
            const entry: TraceEntry = { id, name: t.name, status: 'blocked', input: summarizeInput(t.name, args), output: 'Blocked: waiting for the user to approve the preview.', ms: 0 };
            trace.push(entry);
            usage.tool_calls++;
            emit({ type: 'tool', id, name: t.name, status: 'blocked', input: entry.input, output: entry.output });
            return { ok: false, error: { code: 'USER_CONFIRMATION_REQUIRED', message: 'Only the user can approve an order. Show the preview and ask them to reply "yes"; Twiggy places it when they do.' } };
          }
          const key = MUTATING_TOOLS.has(t.name) ? mutationKey(t.name, args) : null;
          if (key && doneMutations.has(key)) return doneMutations.get(key);
          const res = await traced(t.name, args);
          if (res.ok) {
            if (t.name === 'preview_order') {
              const p = res.data;
              const pv = p.preview as { total: number; restaurant: { name?: string } | null };
              state.pending = {
                confirmationId: String(p.confirmation_id),
                total: pv.total,
                highValue: p.requires_high_value_ack === true,
                restaurantName: pv.restaurant?.name ?? null,
                shownInTurn: turn,
                expiresAt: String(p.expires_at),
              };
              state.highValueFirstAckTurn = null;
              // The UI receives the preview without the confirmation id: approval happens by message.
              preview = { ...(p.preview as object), requires_high_value_ack: p.requires_high_value_ack, expires_at: p.expires_at };
              emit({ type: 'preview', preview });
            } else if (t.name === 'add_to_cart') {
              state.pending = null; // any cart change invalidates the displayed preview
              preview = null;
              emit({ type: 'cart', cart: res.data.cart });
            } else if (t.name === 'view_cart') {
              emit({ type: 'cart', cart: res.data });
            } else if (t.name === 'cancel_order' || t.name === 'track_order') {
              emit({ type: 'order', order: res.data });
            }
          }
          const out = compactForModel(t.name, res.data);
          if (key && res.ok) attemptMutations.push({ key, input: `${t.name}(${summarizeInput(t.name, args)})`, result: out });
          return out;
        },
      });
    }

    const profile = await getProfile(userId);
    const favs = await preferenceInsights(userId).catch((error: unknown) => {
      logger.warn('genie.preference_insights_failed', {
        userId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    });
    const ambient = await ambientFor(profile.city).catch(() => null);
    let system = systemPrompt(profile, state, favs, env.HIGH_VALUE_THRESHOLD_INR, ambient);
    if (serverNote) system += `\n\nSERVER EVENT THIS TURN (trusted): ${serverNote}`;

    const history = historyMessages(rows);
    const isTransientError = (err: unknown): boolean => {
      const msg = err instanceof Error ? err.message : String(err);
      return /429|rate[_ -]?limit|too many requests|quota|overloaded|timeout|timed out|ECONNRESET|ETIMEDOUT|503|502|500|fetch failed/i.test(msg);
    };

    let full = '';
    let streamError: unknown = null;
    let finalMessages: unknown = undefined;

    const maxAttempts = Math.min(chain.length + 1, 4);
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      attemptMutations = [];
      full = '';
      streamError = null;
      finalMessages = undefined;

      const result = streamText({
        model: handle.model,
        system,
        messages: [...history, { role: 'user', content: text }],
        tools,
        stopWhen: stepCountIs(env.AGENT_MAX_STEPS),
        temperature: 0.2,
        maxRetries: 1,
        abortSignal: params.signal,
      });

      for await (const part of result.fullStream) {
        if (part.type === 'text-delta') {
          full += part.text;
          emit({ type: 'text', delta: part.text });
        } else if (part.type === 'finish') {
          usage.input_tokens += part.totalUsage.inputTokens ?? 0;
          usage.output_tokens += part.totalUsage.outputTokens ?? 0;
        } else if (part.type === 'error') {
          streamError = part.error;
        }
      }

      if (!streamError) {
        const response = await result.response;
        finalMessages = response.messages;
        break;
      }

      // Retry transient provider errors only when no partial text reached the user. Cart changes that
      // already ran are kept, replayed (not repeated) on the retry, and named to the model so it resumes
      // from there (usually with preview_order) instead of failing the whole turn.
      if (attempt < maxAttempts - 1 && !full && isTransientError(streamError) && !params.signal?.aborted) {
        if (attemptMutations.length) {
          for (const m of attemptMutations) doneMutations.set(m.key, m.result);
          system += `\n\nRESUMING THIS TURN (trusted): the AI service failed after these changes had already been applied: ${attemptMutations.map((m) => m.input).join('; ')}. They are done and stay done; do not repeat them. Continue from there (call preview_order if the cart is ready) and answer the user.`;
        }
        // A rate-limited model stays limited for a while: move to the next model in the chain
        // (Groq's smaller model has its own limits, then the other provider). With none left,
        // wait briefly and try the same model once more.
        const errMsg = streamError instanceof Error ? streamError.message : String(streamError);
        if (/rate[_ -]?limit|429|quota|too many requests/i.test(errMsg)) noteLimited(handle.modelId, errMsg);
        const other = chain.find((h) => !tried.has(h) && !coolingDown(h.modelId)) ?? null;
        logger.warn('genie.retrying_transient_error', { conversationId, attempt: attempt + 1, from: handle.modelId, to: other?.modelId ?? handle.modelId, error: errMsg.slice(0, 300) });
        if (other) {
          tried.add(other);
          handle = other;
          usage.provider = handle.provider;
          usage.model = handle.modelId;
        } else {
          await new Promise((r) => setTimeout(r, 2500));
        }
        continue;
      }
      break;
    }

    if (streamError) {
      const errMsg = streamError instanceof Error ? streamError.message : String(streamError);
      logger.error('genie.stream_error', { conversationId, error: errMsg });
      usage.estimated_cost_usd = estimateCostUsd(handle.modelId, usage.input_tokens, usage.output_tokens);
      const isRateLimit = /429|rate[_ -]?limit|too many requests|quota|overloaded/i.test(errMsg);
      const code = isRateLimit ? 'RATE_LIMITED' : 'SERVICE_UNAVAILABLE';
      const userMessage = isRateLimit
        ? 'The AI service is temporarily rate-limited. Please try again in a few seconds.'
        : 'Sorry, I hit a problem talking to the AI service. Please try again in a moment.';
      emit({ type: 'error', code, message: userMessage });
      // A reply cut off mid-stream is not kept: it may name dishes before any search came back.
      await finish(userMessage);
      return;
    }
    usage.estimated_cost_usd = estimateCostUsd(handle.modelId, usage.input_tokens, usage.output_tokens);
    // Grounding: every rupee amount in the reply must come from Twiggy (tool results now or earlier),
    // the user, or the trusted prompt. Otherwise the reply is replaced by one built from real results.
    // No forced tool call: Groq's gpt-oss ignores tool_choice "required" and the SDK then fails the
    // whole turn. Grounding is enforced on the output instead.
    const trusted = [...toolData, text, system, ...rows.map((r) => `${r.content} ${r.modelMessagesJson ?? ''}`)];
    const invented = ungroundedAmounts(full, knownNumbers(trusted));
    const inventedNames = ungroundedNames(full, trusted);
    // Dish names: with no catalogue data anywhere in the conversation, the reply cannot suggest
    // dishes at all, so a list or bolded names mean the model is quoting from memory.
    const hasCatalogData = toolData.length > 0 || rows.some((r) => (r.modelMessagesJson ?? '').includes('"tool-result"'));
    const suggestsItems = /(^|\n)\s*([-*•]|\d+[.)])\s+\S|\*\*[^*\n]{3,}\*\*/.test(full);
    if (invented.length || inventedNames.length || (!hasCatalogData && suggestsItems)) {
      logger.warn('genie.ungrounded_reply', { conversationId, amounts: invented, names: inventedNames, no_catalog_data: !hasCatalogData });
      // With a preview on screen, the card itself carries the real items and total.
      full = preview && state.pending
        ? `Your order preview is ready: **₹${state.pending.total}** in total, including fees. Please check the items on the card and reply **yes** to place it, or tell me what to change.`
        : replyFromSearch(lastSearch);
      finalMessages = undefined;
    }
    if (!full.trim()) {
      full = state.pending ? 'Here is your order preview. Reply **yes** to place it, or tell me what to change.' : 'Done.';
      emit({ type: 'text', delta: full });
    }
    await finish(full, finalMessages);
  } finally {
    void conv;
    await client.close().catch((error: unknown) => {
      logger.warn('genie.mcp_close_failed', {
        conversationId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
}

export function assertGenieConfigured(): void {
  try {
    getModel();
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new AppError('SERVICE_UNAVAILABLE', 'Genie is not configured.');
  }
}
