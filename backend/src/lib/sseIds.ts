/**
 * SSE event ids for one stream: strictly increasing, based on server time (ms) so they are also
 * comparable across reconnects and serverless instances, and always above the Last-Event-ID a
 * reconnecting client sent. Pure apart from the default clock.
 */
export function parseLastEventId(header: unknown, query?: unknown): number {
  for (const v of [header, query]) {
    const n = typeof v === 'string' && /^\d{1,16}$/.test(v.trim()) ? Number(v.trim()) : NaN;
    if (Number.isSafeInteger(n) && n > 0) return n;
  }
  return 0;
}

export function createIdSequence(lastEventId = 0): (at?: number) => number {
  let last = lastEventId;
  return (at = Date.now()) => (last = Math.max(Math.floor(at), last + 1));
}
