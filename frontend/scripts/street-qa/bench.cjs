// Controlled A/B frame-time benchmark of the street lab: same timeline point, lab clock paused,
// frame times from requestAnimationFrame. Usage: node bench.js <label=url> ... [--reps 2]
const { chromium } = require('playwright-core');
const args = process.argv.slice(2);
const reps = Number((args.find((a) => a.startsWith('--reps=')) || '--reps=2').split('=')[1]);
const targets = args.filter((a) => a.includes('=') && !a.startsWith('--')).map((a) => { const i = a.indexOf('='); return [a.slice(0, i), a.slice(i + 1)]; });
const scenes = ['ride', 'mid'];
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
  const rows = [];
  for (let rep = 0; rep < reps; rep++) {
    for (const scene of scenes) {
      for (const [label, base] of targets) {
        const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
        await p.goto(`${base}?streetlab&start=${scene}&speed=1&streetdebug`);
        await p.waitForFunction(() => window.__street && window.__street.buildings > 0, null, { timeout: 90000 });
        await p.waitForTimeout(12000);
        await p.getByRole('button', { name: 'Pause' }).click().catch(() => {});
        await p.waitForTimeout(3000);
        const r = await p.evaluate(() => new Promise((res) => {
          const d = []; let last = performance.now(); const end = last + 8000;
          const f = (t) => { d.push(t - last); last = t; if (t < end) requestAnimationFrame(f); else res(d); };
          requestAnimationFrame((t) => { last = t; requestAnimationFrame(f); });
        }));
        const s = await p.evaluate(() => ({ tris: window.__street.triangles, draws: window.__street.drawCalls, quality: window.__street.quality ?? null, heap: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : null }));
        r.sort((a, c) => a - c);
        const mean = r.reduce((a, c) => a + c, 0) / r.length;
        const row = { rep, scene, label, fps: +(1000 / mean).toFixed(1), medMs: +r[Math.floor(r.length / 2)].toFixed(1), p95Ms: +r[Math.floor(r.length * 0.95)].toFixed(1), frames: r.length, ...s };
        rows.push(row);
        console.log(JSON.stringify(row));
        await p.close();
      }
    }
  }
  const agg = {};
  for (const r of rows) { const k = `${r.scene} ${r.label}`; (agg[k] = agg[k] || []).push(r); }
  console.log('\nscene/build            fps(mean of reps)  median ms  p95 ms   tris      draws');
  for (const [k, v] of Object.entries(agg)) {
    const m = (f) => v.reduce((a, r) => a + r[f], 0) / v.length;
    console.log(`${k.padEnd(22)} ${m('fps').toFixed(1).padStart(8)}        ${m('medMs').toFixed(1).padStart(6)}   ${m('p95Ms').toFixed(1).padStart(6)}  ${Math.round(m('tris')).toString().padStart(8)}  ${Math.round(m('draws')).toString().padStart(5)}`);
  }
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
