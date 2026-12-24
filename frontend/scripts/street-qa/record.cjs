// Records the real street engine (dev ?streetlab) with video + stat samples + screenshots.
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const out = process.argv[2];
const url = process.argv[3] || 'http://localhost:5173/?streetlab&start=ride&speed=1&streetdebug';
const seconds = Number(process.argv[4] || 75);
fs.mkdirSync(out, { recursive: true });
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
  });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, recordVideo: { dir: out, size: { width: 1280, height: 720 } } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const samples = [];
  const seen = new Set(); let shotN = 0, prevReason = null, sawRedStop = false, sawRestart = false;
  for (let t = 0; t < seconds; t++) {
    await page.waitForTimeout(1000);
    const s = await page.evaluate(() => {
      const st = window.__street; const e = window.__streetEngine;
      if (!st) return null;
      const pick = {};
      for (const k of Object.keys(st)) { const v = st[k]; if (typeof v !== 'object' || v === null) pick[k] = v; }
      if (st.rider) pick.rider = st.rider;
      if (st.signal) pick.signal = st.signal;
      return pick;
    }).catch(() => null);
    samples.push({ t, s });
    const rs = s && typeof s.rider === 'string' ? s.rider : '';
    const reason = (rs.match(/stop (\w+)/) || [])[1] || null;
    const sig = rs.match(/signal #(\d+) (\w+) in ([\d.]+) m/);
    if (sig && Number(sig[3]) < 45) { const key = sig[1] + sig[2]; if (!seen.has(key)) { seen.add(key); await page.screenshot({ path: path.join(out, 'signal-' + sig[1] + '-' + sig[2] + '-t' + t + '.png') }); } }
    if (t % 15 === 5 || t === seconds - 1) await page.screenshot({ path: path.join(out, `t${String(t).padStart(3, '0')}.png`) });
    if (reason === 'signal' && prevReason !== 'signal' && !sawRedStop) { await page.waitForTimeout(1500); await page.screenshot({ path: path.join(out, 'red-stop.png') }); sawRedStop = true; }
    if (sawRedStop && prevReason === 'signal' && reason !== 'signal' && !sawRestart) { await page.screenshot({ path: path.join(out, 'green-restart.png') }); sawRestart = true; }
    prevReason = reason;
  }
  fs.writeFileSync(path.join(out, 'samples.json'), JSON.stringify(samples, null, 1));
  fs.writeFileSync(path.join(out, 'errors.json'), JSON.stringify(errors, null, 1));
  const v = page.video();
  await ctx.close();
  if (v) { const p = await v.path(); fs.renameSync(p, path.join(out, 'tracking.webm')); }
  await browser.close();
  console.log('samples', samples.length, 'errors', errors.length, 'redStopShot', sawRedStop, 'restartShot', sawRestart);
})().catch((e) => { console.error(e); process.exit(1); });
