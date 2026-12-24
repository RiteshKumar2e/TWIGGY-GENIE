// Close-up stills of signal heads (same renderer pipeline: tone mapping, fog, sun) to check lamp colours.
const { chromium } = require('playwright-core'); const fs = require('fs');
const out = process.argv[2]; const base = process.argv[3] || 'http://localhost:4173/'; fs.mkdirSync(out, { recursive: true });
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
  const p = await b.newPage({ viewport: { width: 960, height: 540 } });
  await p.goto(`${base}?streetlab&start=ride&speed=1&streetdebug`);
  await p.waitForFunction(() => window.__street && window.__street.signals > 0 && window.__streetDebug, null, { timeout: 90000 });
  await p.waitForTimeout(6000);
  const got = { red: 0, amber: 0, green: 0 };
  for (let round = 0; round < 8 && (got.red < 2 || got.amber < 1 || got.green < 1); round++) {
    const shots = await p.evaluate(() => {
      const sig = window.__streetScene.getObjectByName('signals'); const res = [];
      const rider = window.__streetScene.getObjectByName('rider'); const rp = rider.getWorldPosition(rider.position.clone());
      const heads = [...sig.children].sort((a, c) => a.position.distanceTo(rp) - c.position.distanceTo(rp)).slice(0, 6);
      for (const h of heads) {
        let lit = null;
        h.traverse((o) => { const m = o.material; if (m && m.toneMapped === false && m.emissive && (m.emissive.r + m.emissive.g + m.emissive.b) > 0.5) lit = /red/i.test(m.name) ? 'red' : /yellow/i.test(m.name) ? 'amber' : 'green'; });
        const ry = h.rotation.y; const dx = Math.cos(ry), dz = -Math.sin(ry);
        const url = window.__streetDebug.shot(h.position.x + dx * 6, h.position.y + 2.6, h.position.z + dz * 6, h.position.x, h.position.y + 2.9, h.position.z);
        res.push({ lit, url });
      }
      return res;
    });
    for (const s of shots) { if (!s.lit || !s.url || got[s.lit] >= 2) continue; got[s.lit]++; fs.writeFileSync(`${out}/lamp-${s.lit}-${got[s.lit]}.jpg`, Buffer.from(s.url.split(',')[1], 'base64')); }
    await p.waitForTimeout(4000);
  }
  console.log(JSON.stringify(got));
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
