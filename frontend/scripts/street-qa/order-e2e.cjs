// End-to-end: the REAL app (not the lab). Demo login through the UI, a fresh pay-at-door order
// through the real API (cart → preview → checkout), then the tracking page recorded until DELIVERED.
// Every 5 s: the server's tracking snapshot + the page's status text; a screenshot on every change.
// Usage: node order-e2e.cjs <outDir> <appUrl> <apiUrl> [maxMinutes] [width height]   (PLACE_ONLY=1: place and exit)
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const [out, app, api, maxMin = '25', W = '1280', H = '720'] = process.argv.slice(2);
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
  page.on('requestfailed', (r) => { if (!/sse|stream/.test(r.url())) errors.push({ t: Date.now(), kind: 'requestfailed', msg: `${r.method()} ${r.url()} ${r.failure()?.errorText}` }); });
  page.on('response', (r) => { if (r.status() >= 400 && r.url().startsWith(api)) errors.push({ t: Date.now(), kind: 'http', msg: `${r.status()} ${r.request().method()} ${r.url()}` }); });

  // 1. Demo login through the UI.
  await page.goto(`${app}/login`);
  await page.getByRole('button', { name: 'Explore Demo Account' }).click();
  await page.waitForURL(/dashboard/, { timeout: 60000 });
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('twiggy-auth') || '{}').state?.token);
  if (!token) throw new Error('no token after demo login');
  log('demo login ok');
  const call = (p, init = {}) => page.evaluate(async ([u, init, token]) => {
    const r = await fetch(u, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` } });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null };
  }, [`${api}${p}`, init, token]);

  // 2. A fresh order: the first open restaurant with an orderable dish.
  const rs = await call('/api/restaurants');
  const list = (rs.body.results ?? []).filter((r) => r.is_open !== false && r.accepting_orders !== false);
  log('restaurants', list.length, 'open in', rs.body.city);
  let placed = null;
  for (const r of list.slice(0, 12)) {
    const menu = await call(`/api/restaurants/${r.restaurant_id}/menu`);
    if (menu.body.accepting_orders === false) continue;
    const dish = (menu.body.dishes ?? []).find((d) => d.eligible !== false);
    if (!dish) continue;
    const add = await call('/api/cart/items', { method: 'POST', body: JSON.stringify({ dish_id: dish.dish_id, quantity: 1, replace_cart: true }) });
    if (add.status >= 400) { log('add failed', r.name, add.status, JSON.stringify(add.body).slice(0, 200)); continue; }
    const pv = await call('/api/orders/preview', { method: 'POST', body: '{}' });
    if (pv.status >= 400) { log('preview failed', r.name, pv.status, JSON.stringify(pv.body).slice(0, 200)); continue; }
    const confirmation = pv.body.confirmation_id ?? pv.body.confirmation?.id;
    const total = pv.body.preview?.total ?? pv.body.total;
    if (!confirmation || typeof total !== 'number') { log('preview shape', JSON.stringify(pv.body).slice(0, 600)); continue; }
    const co = await call('/api/checkout/place', { method: 'POST', body: JSON.stringify({ confirmation_id: confirmation, payment_method: 'cod_demo', expected_total: total, idempotency_key: `qa_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`, high_value_confirmed: true }) });
    if (co.status >= 400) { log('checkout failed', r.name, co.status, JSON.stringify(co.body).slice(0, 300)); continue; }
    placed = { restaurant: r.name, dish: dish.name, total, order: co.body.order ?? co.body };
    break;
  }
  if (!placed) throw new Error('could not place an order');
  const orderId = placed.order.id ?? placed.order.order_id;
  log('order placed', orderId, placed.restaurant, placed.dish, 'total', placed.total);
  fs.writeFileSync(path.join(out, 'order.json'), JSON.stringify(placed, null, 1));
  // PLACE_ONLY=1: just place the order (e.g. to record it with street3d-e2e.cjs) and stop.
  if (process.env.PLACE_ONLY === '1') { log('placed only', orderId); await ctx.close(); await browser.close(); return; }

  // 3. Tracking page, recorded until delivered.
  await page.goto(`${app}/orders/${orderId}/track?streetdebug`);
  const snaps = [];
  let lastKey = '';
  let shot = 0;
  const end = Date.now() + Number(maxMin) * 60000;
  let deliveredAt = null;
  while (Date.now() < end) {
    await page.waitForTimeout(5000);
    const tr = await call(`/api/orders/${orderId}/tracking`);
    const o = await call(`/api/orders/${orderId}`);
    const t = tr.body || {};
    const ui = await page.evaluate(() => {
      const s = window.__street;
      return { status: document.body.innerText.match(/(Waiting at a red light|Waiting in traffic|On the way|Arriving|Rider at your door|Order delivered|At the restaurant|Delivered|Arrived)/)?.[0] ?? null, rider: s && typeof s.rider === 'string' ? s.rider.split('\n')[0] : null, fps: s?.fps ?? null };
    }).catch(() => ({}));
    const snap = { at: new Date().toISOString(), order_status: o.body?.status ?? o.body?.order?.status, payment: o.body?.payment_status ?? o.body?.payment?.status ?? o.body?.order?.payment_status, state: t.state, remaining_km: t.remaining_distance_km, progress: t.rider?.progress, handover: t.handover?.phase ?? null, ui };
    snaps.push(snap);
    const key = `${snap.order_status}|${snap.state}|${snap.handover}|${snap.ui.status}`;
    if (key !== lastKey) {
      shot++;
      const f = `s${String(shot).padStart(2, '0')}-${snap.state}-${(snap.ui.status || 'none').replace(/\W+/g, '_')}.png`;
      await page.screenshot({ path: path.join(out, f) });
      log('change', key, 'remaining', snap.remaining_km, 'pay', snap.payment, '→', f);
      lastKey = key;
    }
    if (snap.order_status === 'DELIVERED' && !deliveredAt) deliveredAt = Date.now();
    if (deliveredAt && Date.now() - deliveredAt > 20000) break;
  }
  await page.screenshot({ path: path.join(out, 'final.png') });
  fs.writeFileSync(path.join(out, 'snapshots.json'), JSON.stringify(snaps, null, 1));
  fs.writeFileSync(path.join(out, 'errors.json'), JSON.stringify(errors, null, 1));
  const v = page.video();
  await ctx.close();
  if (v) fs.renameSync(await v.path(), path.join(out, 'order.webm'));
  await browser.close();
  log('done; errors', errors.length, 'delivered', Boolean(deliveredAt));
})().catch((e) => { log('FAILED', e.stack || e); process.exit(1); });
