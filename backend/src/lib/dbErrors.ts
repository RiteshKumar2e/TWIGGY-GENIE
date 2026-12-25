/**
 * Telling a database that is briefly unreachable apart from a real bug. The query layer wraps the
 * driver's error ("Failed query: …"), so the reason is down the `cause` chain: a request deadline
 * (DB_REQUEST_TIMEOUT_MS, db/client.ts), a dropped connection, a DNS failure. Those are worth a retry
 * (503 + Retry-After); a constraint violation or a bad query is not.
 */
const TRANSIENT_NAMES = new Set(['TimeoutError', 'AbortError', 'ConnectTimeoutError', 'HeadersTimeoutError', 'BodyTimeoutError', 'SocketError']);
const TRANSIENT_CODES = /^(ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|UND_ERR_\w+|SERVER_ERROR|HRANA_WEBSOCKET_ERROR|STREAM_EXPIRED)$/;
const TRANSIENT_MESSAGES = /fetch failed|socket hang up|network ?error|timed? ?out|aborted|getaddrinfo|other side closed|terminated|503|502|504|service unavailable|bad gateway|gateway time-?out/i;

/** The error and its causes, outermost first (at most 8 levels; cycles stop it). */
export function causeChain(err: unknown): unknown[] {
  const out: unknown[] = [];
  let e: unknown = err;
  while (e && out.length < 8 && !out.includes(e)) {
    out.push(e);
    e = (e as { cause?: unknown }).cause;
  }
  return out;
}

/** True when the failure is the database (or the way to it) being briefly unavailable. */
export function isTransientDbError(err: unknown): boolean {
  const chain = causeChain(err);
  // A real query problem anywhere in the chain is not transient, whatever else it says.
  if (chain.some((e) => /SQLITE_(CONSTRAINT|ERROR|MISMATCH|RANGE|TOOBIG)|no such (table|column)|syntax error/i.test(`${(e as { code?: string }).code ?? ''} ${(e as Error).message ?? ''}`))) return false;
  // The wrapper's own message quotes the query and its parameters (user text): judge only the causes.
  const levels = chain.filter((e, i) => !(i === 0 && e instanceof Error && /^Failed query/.test(e.message)));
  return levels.some((e) => {
    const x = e as { name?: string; code?: string; message?: string };
    return TRANSIENT_NAMES.has(x.name ?? '') || TRANSIENT_CODES.test(x.code ?? '') || TRANSIENT_MESSAGES.test(x.message ?? '');
  });
}

/** One line per level for the log: name, code and message. */
export function describeCauses(err: unknown): string[] {
  return causeChain(err).map((e) => {
    const x = e as { name?: string; code?: string; message?: string };
    return [x.name, x.code, (x.message ?? String(e)).split('\n')[0]?.slice(0, 200)].filter(Boolean).join(': ');
  });
}
