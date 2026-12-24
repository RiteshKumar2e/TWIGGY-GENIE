import { useAuth } from '../store/auth';
import { useAdminAuth } from '../store/admin';

export const API_URL = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ?? 'http://localhost:8787';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const token = useAuth.getState().token;
  const headers = new Headers(init.headers);
  if (init.json !== undefined) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { ...init, headers, body: init.json !== undefined ? JSON.stringify(init.json) : init.body });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Could not reach Twiggy. Check your connection.');
  }
  if (res.status === 204) return undefined as T;
  const body = (await res.json().catch(() => ({}))) as { error?: { code: string; message: string; details?: unknown } };
  if (!res.ok) {
    // 401: token invalid or revoked. 403 FORBIDDEN on a token-bearing request: the server refuses this
    // account on the customer API (an administrator, or a suspended account). Either way the session is dead.
    if (token && (res.status === 401 || (res.status === 403 && body.error?.code === 'FORBIDDEN'))) useAuth.getState().setToken(null);
    throw new ApiError(res.status, body.error?.code ?? 'ERROR', body.error?.message ?? `Request failed (${res.status})`, body.error?.details);
  }
  return body as T;
}

export async function adminApi<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const token = useAdminAuth.getState().token;
  const headers = new Headers(init.headers);
  if (init.json !== undefined) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { ...init, headers, body: init.json !== undefined ? JSON.stringify(init.json) : init.body });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Could not reach Twiggy.');
  }
  if (res.status === 204) return undefined as T;
  const body = (await res.json().catch(() => ({}))) as { error?: { code: string; message: string; details?: unknown } };
  if (!res.ok) {
    if (res.status === 401) useAdminAuth.getState().setToken(null);
    throw new ApiError(res.status, body.error?.code ?? 'ERROR', body.error?.message ?? `Request failed (${res.status})`, body.error?.details);
  }
  return body as T;
}

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');

/**
 * Reads a text/event-stream response with fetch (not EventSource), so the bearer token
 * travels in a header rather than in the URL.
 */
export async function streamSse(
  path: string,
  opts: { method?: 'GET' | 'POST'; json?: unknown; signal?: AbortSignal; onEvent: (event: string, data: unknown) => void; /** [ux] any bytes received, keep-alive comments included (liveness watchdog). */ onActivity?: () => void },
): Promise<void> {
  const token = useAuth.getState().token;
  const res = await fetch(`${API_URL}${path}`, {
    method: opts.method ?? 'GET',
    headers: { Accept: 'text/event-stream', ...(opts.json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: opts.json !== undefined ? JSON.stringify(opts.json) : undefined,
    signal: opts.signal,
  });
  if (!res.ok || !res.body) {
    const body = (await res.json().catch(() => ({}))) as { error?: { code: string; message: string } };
    throw new ApiError(res.status, body.error?.code ?? 'ERROR', body.error?.message ?? `Request failed (${res.status})`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    opts.onActivity?.();
    buffer += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      const raw = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      let event = 'message';
      const data: string[] = [];
      for (const line of raw.split('\n')) {
        if (line.startsWith('event: ')) event = line.slice(7).trim();
        else if (line.startsWith('data: ')) data.push(line.slice(6));
      }
      if (data.length) {
        try {
          opts.onEvent(event, JSON.parse(data.join('\n')));
        } catch {
          /* ignore malformed frame */
        }
      }
    }
  }
}
