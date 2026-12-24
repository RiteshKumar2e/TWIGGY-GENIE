/**
 * Network helpers shared by the street-data loader (main thread) and its worker: a fetch with a
 * per-attempt timeout, bounded retries with exponential backoff plus jitter, and cancellation.
 * Only transient failures are retried (network errors, timeouts, 408/425/429/5xx); a 4xx answer or
 * a cancelled request fails at once. Offline fails fast too: the caller recovers on `online`.
 */
export interface RetryOptions {
  /** Deadline for one attempt, ms. */
  timeoutMs: number;
  /** Extra attempts after the first (so 2 = up to 3 tries). */
  retries: number;
  /** First backoff, ms; doubles per retry, capped at `maxBackoffMs`, with ±50 % jitter. */
  backoffMs?: number;
  maxBackoffMs?: number;
  signal?: AbortSignal;
  init?: RequestInit;
}

export class HttpError extends Error {
  constructor(readonly status: number, url: string) {
    super(`HTTP ${status} for ${url.replace(/\?.*$/, '')}`);
  }
}

const TRANSIENT = new Set([408, 425, 429, 500, 502, 503, 504]);

/** Waits `ms`, or rejects early when `signal` aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Backoff before retry `attempt` (1-based): base·2^(attempt−1), capped, jittered to 50–100 %. */
export const backoff = (attempt: number, base = 400, cap = 6000) => Math.min(cap, base * 2 ** (attempt - 1)) * (0.5 + Math.random() * 0.5);

const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

/**
 * Runs `attempt(signal)` with a timeout per try and bounded retries. `attempt` gets a signal that
 * fires on timeout or when the caller cancels. Non-transient errors (HttpError 4xx, abort by the
 * caller) are thrown straight away.
 */
export async function withRetry<T>(attempt: (signal: AbortSignal) => Promise<T>, o: Omit<RetryOptions, 'init'>): Promise<T> {
  let last: unknown;
  for (let i = 0; i <= o.retries; i++) {
    if (o.signal?.aborted) throw o.signal.reason ?? new DOMException('Aborted', 'AbortError');
    if (i > 0) {
      if (offline()) break; // no point burning retries offline
      await sleep(backoff(i, o.backoffMs, o.maxBackoffMs), o.signal);
    }
    const ctl = new AbortController();
    const onAbort = () => ctl.abort(o.signal?.reason);
    o.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => ctl.abort(new DOMException('Timed out', 'TimeoutError')), o.timeoutMs);
    try {
      return await attempt(ctl.signal);
    } catch (err) {
      last = err;
      if (o.signal?.aborted) throw err;
      if (err instanceof HttpError && !TRANSIENT.has(err.status)) throw err;
    } finally {
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onAbort);
    }
  }
  throw last instanceof Error ? last : new Error(String(last ?? 'request failed'));
}

/** fetch() with timeout, retries and backoff. Resolves with an OK (or 204/404) response. */
export function fetchRetry(url: string, o: RetryOptions): Promise<Response> {
  return withRetry(async (signal) => {
    const r = await fetch(url, { ...o.init, signal });
    if (!r.ok && r.status !== 204 && r.status !== 404) throw new HttpError(r.status, url);
    return r;
  }, o);
}

/** Runs `tasks` with at most `limit` in flight, in the given order (callers sort by priority). */
export async function pool<T>(items: T[], limit: number, run: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const i = next++;
      await run(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
}
