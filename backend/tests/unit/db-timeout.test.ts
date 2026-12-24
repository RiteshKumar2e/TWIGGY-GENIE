import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { timedFetch } from '../../src/db/client.js';

/** A database endpoint that accepts the request and never answers (a dropped network, seen live). */
let server: Server;
let url = '';
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/fast') res.end('ok');
    // '/hang': never answers
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

describe('timedFetch (deadline for every Turso request)', () => {
  it('fails a request that never answers at the deadline instead of hanging', async () => {
    const f = timedFetch(300)!;
    const t = Date.now();
    await expect(f(new Request(`${url}/hang`, { method: 'POST', body: '{}' }))).rejects.toThrow();
    expect(Date.now() - t).toBeLessThan(2_000);
  });

  it('passes a timely answer through unchanged', async () => {
    const r = await timedFetch(2_000)!(new Request(`${url}/fast`));
    expect(await r.text()).toBe('ok');
  });

  it('keeps a cancel signal the request already carries', async () => {
    const ctl = new AbortController();
    const p = timedFetch(10_000)!(new Request(`${url}/hang`, { signal: ctl.signal }));
    ctl.abort();
    await expect(p).rejects.toThrow();
  });

  it('can be switched off (0 = the plain fetch)', () => {
    expect(timedFetch(0)).toBeUndefined();
  });
});
