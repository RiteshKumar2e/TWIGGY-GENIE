// The REAL tracking page of an existing order, in Street view (3D), recorded until delivered.
// Demo login through the UI, open /orders/<id>/track, click "Street view (3D)". Every 2 s: the
// engine's rider line (state · stop reason · speed · next signal), the page's status text and the
// server's tracking state; screenshots on stop-reason / signal / state changes and every 60 s.
// Usage: node street3d-e2e.cjs <outDir> <appUrl> <apiUrl> <orderId> [maxMinutes] [width height]   (STALL_BUILDINGS=<s>)
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const [out, app, api, orderId, maxMin = '30', W = '1280', H = '720'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const log = (...a) => { const s = `[${new Date().toISOString().slice(11, 19)}] ${a.join(' ')}`; console.log(s); fs.appendFileSync(path.join(out, 'log.txt'), s + '\n'); };
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
  const size = { width: Number(W), height: Number(H) };
  const ctx = await browser.newContext({ viewport: size, recordVideo: { dir: out, size } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push({ t: Date.now(), kind: 'pageerror', msg: String(e) }));
  page.on('console', (m) => { if (m.type() === 'error') errors.push({ t: Date.now(), kind: 'console', msg: m.text() }); });
  page.on('requestfailed', (r) => { if (!/stream/.test(r.url())) errors.push({ t: Date.now(), kind: 'requestfailed', msg: `${r.method()} ${r.url()} ${r.failure()?.errorText}` }); });
  // STALL_BUILDINGS=<seconds>: building tiles hang for that long, then load normally: reproduces a
  // slow / dropped network at load time (the scene must open with the roads, then add the buildings).
  const stall = Number(process.env.STALL_BUILDINGS || 0);
  if (stall > 0) {
    const t0 = Date.now();
    await ctx.route(/buildings\.pmtiles/, async (r) => {
      const wait = t0 + stall * 1000 - Date.now();
      if (wait > 0) await new Promise((res) => setTimeout(res, wait));
      await r.continue().catch(() => {});
    });
    log('stalling building tiles for', stall, 's');
  }
  await page.goto(`${app}/login`);
  await page.getByRole('button', { name: 'Explore Demo Account' }).click();
  await page.waitForURL(/dashboard/, { timeout: 60000 });
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('twiggy-auth') || '{}').state?.token);
  const call = (p) => page.evaluate(async ([u, token]) => { const r = await fetch(u, { headers: { authorization: `Bearer ${token}` } }); return r.json(); }, [`${api}${p}`, token]);
  await page.goto(`${app}/orders/${orderId}/track?streetdebug`);
  // The label is "Street view (3D)" before the ride and "Follow rider in 3D" during it.
  await page.waitForTimeout(8000);
  await page.screenshot({ path: path.join(out, 'opened.png') });
  const btn = page.getByRole('button', { name: /Street view \(3D\)|Follow rider in 3D/ });
  if (await btn.count()) await btn.first().click();
  else log('no street-view button; buttons:', JSON.stringify(await page.getByRole('button').allInnerTexts()).slice(0, 600));
  await page.waitForTimeout(3000);
  log('street view', (await page.evaluate(() => Boolean(window.__street))) ? 'running' : 'NOT running');
  const samples = [];
  let last = '';
  let n = 0;
  let lastShot = 0;
  let deliveredAt = null;
  const end = Date.now() + Number(maxMin) * 60000;
  while (Date.now() < end) {
    await page.waitForTimeout(2000);
    const ui = await page.evaluate(() => {
      const s = window.__street;
      const text = document.body.innerText;
      return {
        rider: s && typeof s.rider === 'string' ? s.rider.replace(/\n/g, ' | ') : null,
        fps: s?.fps ?? null, tris: s?.triangles ?? null, draws: s?.drawCalls ?? null,
        status: text.match(/(Waiting at a red light|Waiting in traffic|On the way|Rider at your door|Order delivered|At the restaurant)/)?.[0] ?? null,
      };
    }).catch(() => ({}));
    const t = await call(`/api/orders/${orderId}/tracking`).catch(() => ({}));
    const s = { at: new Date().toISOString(), state: t.state, remaining_km: t.remaining_distance_km, handover: t.handover?.phase ?? null, ...ui };
    samples.push(s);
    const r = ui.rider || '';
    const stop = (r.match(/stop (\w+)/) || [])[1] || '-';
    const sig = r.match(/signal #(\d+) (\w+) in ([\d.]+) m/);
    const near = sig && Number(sig[3]) < 40 ? `sig${sig[1]}-${sig[2]}` : '';
    const key = `${t.state}|${stop}|${near}|${ui.status}|${s.handover}`;
    if (key !== last || Date.now() - lastShot > 60000) {
      n++;
      const f = `f${String(n).padStart(3, '0')}-${t.state}-${stop}${near ? '-' + near : ''}.png`;
      await page.screenshot({ path: path.join(out, f) });
      lastShot = Date.now();
      if (key !== last) log('change', key, 'fps', ui.fps, '→', f);
      last = key;
    }
    if (t.state === 'delivered' && !deliveredAt) deliveredAt = Date.now();
    if (deliveredAt && Date.now() - deliveredAt > 20000) break;
  }
  await page.screenshot({ path: path.join(out, 'final.png') });
  fs.writeFileSync(path.join(out, 'samples.json'), JSON.stringify(samples, null, 1));
  fs.writeFileSync(path.join(out, 'errors.json'), JSON.stringify(errors, null, 1));
  const v = page.video();
  await ctx.close();
  if (v) fs.renameSync(await v.path(), path.join(out, 'street3d.webm'));
  await browser.close();
  log('done; errors', errors.length, 'delivered', Boolean(deliveredAt));
})().catch((e) => { log('FAILED', e.stack || e); process.exit(1); });
