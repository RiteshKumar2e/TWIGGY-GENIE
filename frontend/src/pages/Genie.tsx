import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUp, CheckCircle2, Clock, CloudRain, MessageSquarePlus, Mic, PanelLeft, Radio, ShoppingBag, Sun, Trash2, Volume2, VolumeX, X } from 'lucide-react';
import { LogoMark } from '../brand/Logo';
import { useReveal } from '../animations/hooks/useReveal';
import { api, ApiError, errorMessage, streamSse } from '../lib/api';
import { qk, useCart, useProfile } from '../lib/queries';
import type { Cart, Conversation, GenieMessage, GenieSuggestions, Order, ToolTrace as Trace } from '../lib/types';
import { allergenLabel, DIET_LABEL, inr, STATUS_FLOW, STATUS_LABEL, time } from '../lib/format';
import { useLiveOrder } from '../lib/useLiveOrder';
import { Markdown } from '../components/Markdown';
import { ToolTrace } from '../components/ToolTrace';
import { PreviewCard } from '../components/PreviewCard';
import { CartSummary } from '../components/CartSummary';
import { Badge, Button, ErrorNote } from '../components/ui';

interface ConversationDetail {
  id: string;
  title: string;
  awaiting_confirmation: { total: number; high_value: boolean; expires_at: string } | null;
  messages: GenieMessage[];
}

interface Draft {
  user: string;
  text: string;
  traces: Trace[];
  preview: GenieMessage['preview'];
  error: string | null;
}

const SUGGESTIONS = [
  'Something spicy under ₹300 that arrives within 30 minutes',
  'A light Jain lunch',
  'Chicken biryani for two',
  'Kuch meetha chahiye, ₹200 ke andar',
];

const placedOrderId = (traces: Trace[]) => {
  const t = traces.find((x) => x.name === 'place_order' && x.status === 'completed');
  return t?.output ? /Order (ord_[a-f0-9]+)/.exec(t.output)?.[1] ?? null : null;
};

/** Voice out: replies read aloud with the browser's speech synthesis, Indian English voice when available. */
const canSpeak = typeof window !== 'undefined' && 'speechSynthesis' in window;
const VOICE_PREF = 'twiggy-genie-voice';
const speakable = (md: string) =>
  md
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_#`>|]/g, '')
    .replace(/₹\s?([\d,]+)/g, '$1 rupees')
    .replace(/\s+/g, ' ')
    .trim();
function speak(text: string) {
  if (!canSpeak || !text.trim()) return;
  const synth = window.speechSynthesis;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(speakable(text));
  const voices = synth.getVoices();
  const voice = voices.find((v) => v.lang === 'en-IN') ?? voices.find((v) => v.lang === 'hi-IN') ?? voices.find((v) => v.lang.startsWith('en'));
  if (voice) u.voice = voice;
  u.lang = voice?.lang ?? 'en-IN';
  u.rate = 1.02;
  synth.speak(u);
}

type SpeechRec = { lang: string; interimResults: boolean; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onend: (() => void) | null; start: () => void; stop: () => void };
const SpeechRecognitionCtor = (window as unknown as { SpeechRecognition?: new () => SpeechRec; webkitSpeechRecognition?: new () => SpeechRec }).SpeechRecognition
  ?? (window as unknown as { webkitSpeechRecognition?: new () => SpeechRec }).webkitSpeechRecognition;

export function GeniePage() {
  const { conversationId } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const profile = useProfile();
  const cart = useCart();
  const conversations = useQuery({ queryKey: qk.conversations, queryFn: () => api<{ conversations: Conversation[] }>('/api/genie/conversations') });
  const detail = useQuery({
    queryKey: qk.conversation(conversationId ?? ''),
    queryFn: () => api<ConversationDetail>(`/api/genie/conversations/${conversationId}`),
    enabled: Boolean(conversationId),
  });
  // A prompt chosen on the dashboard arrives as ?q=… and only fills the box: nothing is sent until
  // the user presses send, so an example can never place or even start an order on its own.
  const [searchParams, setSearchParams] = useSearchParams();
  const [input, setInput] = useState(() => (searchParams.get('q') ?? '').slice(0, 500));
  useEffect(() => {
    if (searchParams.has('q')) setSearchParams((p) => { p.delete('q'); return p; }, { replace: true });
  }, [searchParams, setSearchParams]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [showList, setShowList] = useState(false);
  const [showCart, setShowCart] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceOn, setVoiceOn] = useState(() => canSpeak && localStorage.getItem(VOICE_PREF) === 'on');
  // Speech in → speech out: a message dictated with the mic gets its reply read aloud.
  const dictatedRef = useRef(false);
  const voiceOnRef = useRef(voiceOn);
  voiceOnRef.current = voiceOn;
  const toggleVoice = () => {
    const next = !voiceOn;
    setVoiceOn(next);
    localStorage.setItem(VOICE_PREF, next ? 'on' : 'off');
    if (!next && canSpeak) window.speechSynthesis.cancel();
  };
  useEffect(() => () => { if (canSpeak) window.speechSynthesis.cancel(); }, []);
  const ambient = useQuery({ queryKey: ['genie-suggestions'], queryFn: () => api<GenieSuggestions>('/api/genie/suggestions'), staleTime: 10 * 60_000, retry: false });
  const suggestions = ambient.data?.suggestions.length ? ambient.data.suggestions : SUGGESTIONS;
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const busy = draft !== null && !draft.error;
  // New messages slide in gently; the hook only animates elements it has not seen yet.
  const revealRef = useReveal([conversationId, detail.data?.messages.length, draft?.user, Boolean(draft?.text), draft?.preview]);

  const messages = conversationId ? (detail.data?.messages ?? []) : [];

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages.length, draft?.text, draft?.traces.length, draft?.preview]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const send = useCallback(
    async (textRaw: string) => {
      const text = textRaw.trim();
      if (!text || busy) return;
      setInput('');
      const readAloud = voiceOnRef.current || dictatedRef.current;
      dictatedRef.current = false;
      if (canSpeak) window.speechSynthesis.cancel();
      let id = conversationId;
      if (!id) {
        const c = await api<Conversation>('/api/genie/conversations', { method: 'POST', json: {} });
        id = c.id;
        qc.setQueryData(qk.conversation(id), { id, title: c.title, awaiting_confirmation: null, messages: [] } satisfies ConversationDetail);
        nav(`/genie/${id}`, { replace: true });
      }
      const convId = id;
      setDraft({ user: text, text: '', traces: [], preview: null, error: null });
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      try {
        await streamSse(`/api/genie/conversations/${convId}/messages`, {
          method: 'POST',
          json: { text },
          signal: ctrl.signal,
          onEvent: (event, raw) => {
            const e = raw as Record<string, unknown>;
            if (event === 'text') setDraft((d) => d && { ...d, text: d.text + String(e.delta) });
            else if (event === 'tool') {
              const t = e as unknown as Trace;
              setDraft((d) => d && { ...d, traces: d.traces.some((x) => x.id === t.id) ? d.traces.map((x) => (x.id === t.id ? t : x)) : [...d.traces, t] });
            } else if (event === 'preview') setDraft((d) => d && { ...d, preview: e.preview as GenieMessage['preview'] });
            else if (event === 'cart') qc.setQueryData(qk.cart, e.cart as Cart);
            else if (event === 'order') {
              void qc.invalidateQueries({ queryKey: qk.cart });
              void qc.invalidateQueries({ queryKey: qk.orders });
            } else if (event === 'error') setDraft((d) => d && { ...d, error: String(e.message) });
            else if (event === 'done') {
              const msg = e.message as GenieMessage;
              qc.setQueryData<ConversationDetail>(qk.conversation(convId), (old) => {
                const base = old ?? { id: convId, title: 'Conversation', awaiting_confirmation: null, messages: [] };
                const userMsg: GenieMessage = { id: `local-${msg.id}`, role: 'user', content: text, tool_trace: [], preview: null, created_at: msg.created_at };
                return { ...base, messages: [...base.messages, userMsg, msg] };
              });
              setDraft(null);
              if (readAloud) speak(msg.content);
            }
          },
        });
      } catch (err) {
        if (!ctrl.signal.aborted) setDraft((d) => (d ? { ...d, error: errorMessage(err) } : d));
      } finally {
        void qc.invalidateQueries({ queryKey: qk.conversation(convId) });
        void qc.invalidateQueries({ queryKey: qk.conversations });
        void qc.invalidateQueries({ queryKey: qk.cart });
      }
    },
    [busy, conversationId, nav, qc],
  );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void send(input);
  };

  // Delete removes the row at once (no second click on a row that is already going), treats
  // "already deleted" as done, and puts the row back with a message only if the delete failed.
  const removing = useRef(new Set<string>());
  const [listError, setListError] = useState<string | null>(null);
  const remove = async (id: string) => {
    if (removing.current.has(id)) return;
    removing.current.add(id);
    setListError(null);
    type List = { conversations: Conversation[] };
    const before = qc.getQueryData<List>(qk.conversations);
    qc.setQueryData<List>(qk.conversations, (d) => (d ? { ...d, conversations: d.conversations.filter((c) => c.id !== id) } : d));
    if (id === conversationId) nav('/genie');
    try {
      await api(`/api/genie/conversations/${id}`, { method: 'DELETE' });
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) {
        if (before) qc.setQueryData(qk.conversations, before);
        setListError(`Could not delete the conversation: ${errorMessage(e)}`);
      }
    } finally {
      removing.current.delete(id);
      void qc.invalidateQueries({ queryKey: qk.conversations });
    }
  };

  const listen = () => {
    if (!SpeechRecognitionCtor || listening) return;
    const rec = new SpeechRecognitionCtor();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.onresult = (ev) => { dictatedRef.current = true; setInput((v) => `${v ? `${v} ` : ''}${ev.results[0]?.[0]?.transcript ?? ''}`); };
    rec.onend = () => setListening(false);
    setListening(true);
    rec.start();
  };

  const lastPreviewIdx = messages.map((m) => Boolean(m.preview)).lastIndexOf(true);
  const previewActive = (i: number) => i === lastPreviewIdx && Boolean(detail.data?.awaiting_confirmation) && !draft;
  const p = profile.data;

  const ConversationList = (
    <div className="flex h-full flex-col">
      <div className="p-3">
        <Button variant="secondary" className="w-full justify-start" onClick={() => { setDraft(null); setShowList(false); nav('/genie'); }}>
          <MessageSquarePlus className="size-4" />New conversation
        </Button>
      </div>
      <div className="eyebrow px-4 pb-2">Recent</div>
      <ul className="flex-1 space-y-0.5 overflow-y-auto px-2 pb-4">
        {conversations.data?.conversations.map((c) => (
          <li key={c.id} className="group relative">
            <Link to={`/genie/${c.id}`} onClick={() => setShowList(false)} className={`block truncate rounded-lg py-2 pl-3 pr-8 text-sm ${c.id === conversationId ? 'bg-subtle font-medium text-brand' : 'text-ink-soft hover:bg-subtle/60'}`}>{c.title}</Link>
            <button onClick={() => void remove(c.id)} aria-label={`Delete ${c.title}`} className="touch-visible absolute right-1.5 top-1/2 hidden -translate-y-1/2 rounded p-1 text-muted hover:text-danger group-hover:block max-lg:p-2"><Trash2 className="size-3.5" /></button>
          </li>
        ))}
        {conversations.data?.conversations.length === 0 && <li className="px-3 text-xs text-muted">No conversations yet.</li>}
      </ul>
      {listError && <p role="alert" className="mx-3 mb-3 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger">{listError}</p>}
    </div>
  );

  const CartPanel = (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <div className="flex items-center gap-2"><ShoppingBag className="size-4 text-brand" /><span className="font-medium">Live cart</span></div>
        {cart.data && cart.data.items.length > 0 && (cart.data.valid ? <Badge tone="success"><CheckCircle2 className="size-3" />Valid</Badge> : <Badge tone="danger">Needs attention</Badge>)}
      </div>
      <div className="flex-1 overflow-y-auto p-4">
        {cart.data && cart.data.items.length > 0 ? (
          <CartSummary cart={cart.data} />
        ) : (
          <div className="space-y-2 py-8 text-center">
            <ShoppingBag className="mx-auto size-7 text-sage" />
            <p className="text-sm text-muted">Your cart is empty. Ask Genie for something and it will appear here.</p>
          </div>
        )}
      </div>
      {cart.data && cart.data.items.length > 0 && (
        <div className="border-t border-line p-3 text-xs text-muted">
          <Link to="/cart" className="font-medium text-brand hover:underline">Open full cart</Link> · Genie keeps this in sync
        </div>
      )}
    </div>
  );

  return (
    <div className="mx-auto flex h-[calc(100dvh-4rem)] max-w-[1440px] max-lg:h-[calc(100dvh-4rem-var(--shell-banner,0px))]">
      {/* Left: conversations */}
      <aside className="hidden w-64 shrink-0 border-r border-line bg-surface/60 lg:block">{ConversationList}</aside>

      {/* Center: chat */}
      <section className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
          <button className="rounded-lg p-1.5 text-ink-soft hover:bg-subtle lg:hidden max-lg:p-2" onClick={() => setShowList(true)} aria-label="Conversations"><PanelLeft className="size-5" /></button>
          <h1 className="truncate font-sans text-sm font-medium text-ink">{detail.data?.title ?? 'New conversation'}</h1>
          {p && (
            <div className="ml-auto hidden items-center gap-1.5 sm:flex">
              <Badge tone="success">{DIET_LABEL[p.diet]}</Badge>
              {p.allergens.map((a) => <Badge key={a} tone="danger">No {allergenLabel(a)}</Badge>)}
              {p.budget != null && <Badge tone="warning">≤ {inr(p.budget)}</Badge>}
            </div>
          )}
          {canSpeak && (
            <button onClick={toggleVoice} aria-pressed={voiceOn} aria-label={voiceOn ? 'Stop reading replies aloud' : 'Read replies aloud'} title={voiceOn ? 'Voice replies on' : 'Voice replies off'} className={`ml-auto rounded-lg p-1.5 hover:bg-subtle sm:ml-2 max-lg:p-2 ${voiceOn ? 'text-brand' : 'text-ink-soft'}`}>
              {voiceOn ? <Volume2 className="size-5" /> : <VolumeX className="size-5" />}
            </button>
          )}
          <button className={`rounded-lg p-1.5 text-ink-soft hover:bg-subtle xl:hidden max-lg:p-2 ${canSpeak ? 'ml-1' : 'ml-auto sm:ml-2'}`} onClick={() => setShowCart(true)} aria-label="Cart">
            <span className="relative block"><ShoppingBag className="size-5" />{(cart.data?.item_count ?? 0) > 0 && <span className="absolute -right-1.5 -top-1.5 grid min-w-4 place-items-center rounded-full bg-brand px-1 text-[10px] text-surface">{cart.data?.item_count}</span>}</span>
          </button>
        </div>

        <div ref={scrollRef} className="flex-1 overflow-y-auto">
          <div ref={revealRef} className="mx-auto max-w-3xl space-y-6 px-4 py-6">
            {!conversationId && !draft && (
              <div className="space-y-6 pt-8 text-center md:pt-16">
                <LogoMark size={44} className="mx-auto" />
                <div>
                  <h2 className="text-xl text-ink md:text-2xl">What are you in the mood for{p?.name ? `, ${p.name.split(' ')[0]}` : ''}?</h2>
                  <p className="mt-2 text-sm text-muted">Genie searches real menus in {p?.city ?? 'your city'}, respects your diet and allergies, and only orders when you say yes.</p>
                  {ambient.data && (
                    <p className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-subtle px-3 py-1 text-xs text-ink-soft">
                      {ambient.data.weather?.kind === 'rain' ? <CloudRain className="size-3.5" /> : <Sun className="size-3.5" />}
                      {ambient.data.local_time.replace(/^\w+ /, '')} · {ambient.data.moment}{ambient.data.weather ? ` · ${ambient.data.weather.summary} in ${ambient.data.weather.city}` : ''}
                    </p>
                  )}
                </div>
                <div className="mx-auto grid max-w-xl gap-2 sm:grid-cols-2">
                  {suggestions.map((s) => (
                    <button key={s} onClick={() => void send(s)} className="rounded-lg border border-line bg-surface px-4 py-3 text-left text-sm text-ink-soft transition-colors hover:border-brand/40 hover:text-ink">{s}</button>
                  ))}
                </div>
              </div>
            )}
            {conversationId && detail.isLoading && <div className="py-10 text-center text-sm text-muted">Loading conversation…</div>}
            {detail.error && <ErrorNote>{errorMessage(detail.error)}</ErrorNote>}

            {messages.map((m, i) =>
              m.role === 'user' ? (
                <UserBubble key={m.id} text={m.content} />
              ) : (
                <div key={m.id} className="space-y-3">
                  {m.tool_trace.length > 0 && <ToolTrace traces={m.tool_trace} />}
                  {m.content && <AgentText text={m.content} onSpeak={canSpeak ? () => speak(m.content) : undefined} />}
                  {m.preview && <PreviewCard preview={m.preview} active={previewActive(i)} onConfirm={() => void send('Yes, place my order.')} onChange={() => inputRef.current?.focus()} />}
                  {placedOrderId(m.tool_trace) && <LiveOrderCard id={placedOrderId(m.tool_trace)!} />}
                </div>
              ),
            )}

            {draft && (
              <>
                <UserBubble text={draft.user} />
                <div className="space-y-3">
                  {draft.traces.length > 0 && <ToolTrace traces={draft.traces} defaultOpen />}
                  {draft.text ? <AgentText text={draft.text} streaming /> : !draft.error && <Thinking />}
                  {draft.preview && <PreviewCard preview={draft.preview} active={false} onConfirm={() => undefined} onChange={() => undefined} />}
                  {placedOrderId(draft.traces) && <LiveOrderCard id={placedOrderId(draft.traces)!} />}
                  {draft.error && <ErrorNote>{draft.error} <button className="underline" onClick={() => { const t = draft.user; setDraft(null); void send(t); }}>Retry</button></ErrorNote>}
                </div>
              </>
            )}
          </div>
        </div>

        <form onSubmit={submit} className="border-t border-line bg-surface px-4 py-3 max-lg:px-3 max-lg:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="mx-auto flex max-w-3xl items-end gap-2 rounded-xl border border-line bg-surface p-2 shadow-[var(--shadow-soft)] focus-within:border-brand/50">
            <textarea
              ref={inputRef}
              rows={1}
              value={input}
              maxLength={1000}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(input); } }}
              placeholder={detail.data?.awaiting_confirmation ? 'Reply "yes" to place the order, or ask for changes…' : 'Ask for anything, e.g. "paneer under ₹250, mild"'}
              className="max-h-40 min-h-[2.25rem] flex-1 resize-none bg-transparent px-2 py-1.5 text-[15px] outline-none placeholder:text-muted"
              aria-label="Message Genie"
            />
            {SpeechRecognitionCtor && (
              <button type="button" onClick={listen} aria-label="Speak your order" className={`grid size-9 place-items-center rounded-lg ${listening ? 'bg-danger-soft text-danger' : 'text-muted hover:bg-subtle hover:text-ink'}`}><Mic className="size-4" /></button>
            )}
            <button type="submit" disabled={!input.trim() || busy} aria-label="Send" className="grid size-9 place-items-center rounded-lg bg-brand text-surface transition-colors hover:bg-brand-deep disabled:opacity-40"><ArrowUp className="size-4" /></button>
          </div>
          <p className="mx-auto mt-1.5 max-w-3xl text-center text-[11px] text-muted">Genie never places an order without your explicit confirmation. Safety rules are enforced by Twiggy's servers.</p>
        </form>
      </section>

      {/* Right: live cart */}
      <aside className="hidden w-80 shrink-0 border-l border-line bg-surface/60 xl:block">{CartPanel}</aside>

      {/* Mobile drawers */}
      {showList && (
        <Drawer side="left" onClose={() => setShowList(false)} title="Conversations">{ConversationList}</Drawer>
      )}
      {showCart && (
        <Drawer side="right" onClose={() => setShowCart(false)} title="Cart">{CartPanel}</Drawer>
      )}
    </div>
  );
}

function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end" data-reveal>
      <div className="max-w-[85%] whitespace-pre-wrap rounded-lg rounded-br-sm border border-sage-light bg-brand-soft px-4 py-2.5 text-[15px] text-ink">{text}</div>
    </div>
  );
}

function AgentText({ text, streaming, onSpeak }: { text: string; streaming?: boolean; onSpeak?: () => void }) {
  return (
    <div data-reveal>
      <div className="mb-1 flex items-center gap-1 text-xs font-medium text-brand-deep">
        Genie
        {onSpeak && <button type="button" onClick={onSpeak} aria-label="Read this reply aloud" className="grid size-7 place-items-center rounded text-muted hover:bg-subtle hover:text-ink"><Volume2 className="size-3.5" /></button>}
      </div>
      <div className="text-[15px] leading-relaxed text-ink-soft">
        <Markdown text={text} />
        {streaming && <span className="ml-0.5 inline-block h-4 w-px translate-y-0.5 bg-brand" aria-hidden />}
      </div>
    </div>
  );
}

function Thinking() {
  return (
    <div className="text-sm text-muted" role="status" data-reveal>
      <div className="mb-1 text-xs font-medium text-brand-deep">Genie</div>
      Looking through menus…
    </div>
  );
}

/** G3: the order's live status, pushed over SSE straight into the chat. */
function LiveOrderCard({ id }: { id: string }) {
  const { order, live, tracking } = useLiveOrder(id, { tracking: true });
  const qc = useQueryClient();
  const o = order.data;
  const t = tracking.data;
  // Chat-style updates, one per real status event (deduped by status), plus 'approaching' from the simulation.
  const updates: Array<{ key: string; at: string; text: string }> = (o?.events ?? []).filter((e, i, all) => all.findIndex((x) => x.status === e.status) === i && GENIE_UPDATE[e.status]).map((e) => ({ key: e.status, at: e.at, text: GENIE_UPDATE[e.status]! }));
  if (t?.state === 'arriving' || (t?.state === 'in_transit' && t.remaining_distance_km != null && t.remaining_distance_km < 0.5)) {
    const dIdx = updates.findIndex((u) => u.key === 'DELIVERED');
    const msg = { key: 'APPROACHING', at: t.computed_at, text: 'Your rider is almost there. Keep your phone handy.' };
    if (dIdx === -1) updates.push(msg);
  }
  if (t?.state === 'at_door' && !updates.some((u) => u.key === 'DELIVERED')) {
    updates.push({ key: 'AT_DOOR', at: t.handover?.arrived_at ?? t.computed_at, text: 'Your rider is at your door with the order.' });
  }
  // Cancelling is a plain API call, so it works even when the AI service is down.
  const cancel = useMutation({
    mutationFn: () => api<Order>(`/api/orders/${id}/cancel`, { method: 'POST', json: {} }),
    onSuccess: (next) => { qc.setQueryData(qk.order(id), next); void qc.invalidateQueries({ queryKey: qk.orders }); },
  });
  const step = o ? STATUS_FLOW.indexOf(o.status as (typeof STATUS_FLOW)[number]) : -1;
  const finished = o?.status === 'DELIVERED' || o?.status === 'CANCELLED';
  return (
    <div className="card space-y-3 p-4" data-reveal>
      <div className="flex items-center gap-2">
        <Clock className={`size-4 ${o?.status === 'CANCELLED' ? 'text-danger' : 'text-success'}`} />
        <span className="flex-1 text-sm font-medium text-ink">{o ? STATUS_LABEL[o.status] : 'Order placed'}</span>
        {live && !finished && <span className="inline-flex items-center gap-1 text-xs text-success"><Radio className="size-3.5" />Live</span>}
      </div>
      {o && o.status !== 'CANCELLED' && (
        <ol className="flex gap-1" aria-label="Order progress">
          {STATUS_FLOW.map((st, i) => (
            <li key={st} title={STATUS_LABEL[st]} className={`h-1.5 flex-1 rounded-full transition-colors duration-500 ${i <= step ? 'bg-success' : 'bg-line'}`} />
          ))}
        </ol>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
        <span>{o?.restaurant?.name}{!finished && t?.eta_minutes != null ? ` · about ${t.eta_minutes} min away` : o?.estimated_delivery_at && !finished ? ` · arriving around ${time(o.estimated_delivery_at)}` : ''}</span>
        <span className="flex items-center gap-3">
          {o?.cancellable && (
            <button type="button" onClick={() => { if (confirm('Cancel this order?')) cancel.mutate(); }} disabled={cancel.isPending} className="font-medium text-danger hover:underline disabled:opacity-50">
              {cancel.isPending ? 'Cancelling…' : 'Cancel order'}
            </button>
          )}
          {o && o.status !== 'CANCELLED' && <Link to={`/orders/${id}/track`} className="font-medium text-brand hover:underline">{o.status === 'DELIVERED' ? 'View route' : 'Track on map'}</Link>}
          <Link to={`/orders/${id}`} className="font-medium text-brand hover:underline">Order details →</Link>
        </span>
      </div>
      {updates.length > 0 && (
        <ul className="space-y-1 border-t border-line pt-2 text-xs text-ink-soft" aria-live="polite" aria-label="Order updates">
          {updates.map((u) => <li key={u.key}><span className="text-muted tabular-nums">{time(u.at)}</span> · {u.text}</li>)}
        </ul>
      )}
      {cancel.error && <ErrorNote>{errorMessage(cancel.error)}</ErrorNote>}
    </div>
  );
}

const GENIE_UPDATE: Partial<Record<Order['status'], string>> = {
  ACCEPTED: 'The restaurant accepted your order.',
  PREPARING: 'Your food is being prepared.',
  OUT_FOR_DELIVERY: 'Your order is out for delivery. Track the rider on the map.',
  DELIVERED: 'Delivered. Enjoy your meal!',
  CANCELLED: 'This order was cancelled.',
};

function Drawer({ side, title, onClose, children }: { side: 'left' | 'right'; title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-40" role="dialog" aria-modal="true" aria-label={title}>
      <div className="absolute inset-0 bg-ink/30" onClick={onClose} />
      <div className={`absolute inset-y-0 ${side === 'left' ? 'left-0' : 'right-0'} flex w-[85%] max-w-sm flex-col bg-surface shadow-[var(--shadow-lift)]`}>
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <span className="font-medium">{title}</span>
          <button onClick={onClose} aria-label="Close" className="rounded p-1 text-muted hover:text-ink"><X className="size-5" /></button>
        </div>
        <div className="min-h-0 flex-1">{children}</div>
      </div>
    </div>
  );
}
