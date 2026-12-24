# Street scene QA tools (development only)

Browser recording, frame-time benchmarks and lamp stills for the 3D street scene, plus the foliage
LOD generator used for `public/models/city/*_lod1.glb`. None of this is part of the app bundle.

They drive the dev-only street lab (`?streetlab`, see `src/street/lab/StreetLab.tsx`): the real
street engine on a recorded Bengaluru route (OSRM on OpenStreetMap data, `src/street/fixtures/labRoute.json`).

## One-time setup (not saved to package.json)

```sh
cd frontend
npm i --no-save playwright-core@1.49.1
npx playwright-core install ffmpeg        # only needed for video recording (record.cjs)
# for lodgen.mjs only:
npm i --no-save @gltf-transform/core@4.1.1 @gltf-transform/extensions@4.1.1 @gltf-transform/functions@4.1.1 meshoptimizer@0.22.0
```

The scripts use an installed Chrome (`CHROME_PATH`, default `C:/Program Files/Google/Chrome/Application/chrome.exe`),
so no browser download is needed. Use a real GPU: check `chrome://gpu`; numbers from SwiftShader are meaningless.

## Build and serve the lab as production code

Profile a production build, not `vite dev` (unminified three.js and React dev mode distort the numbers).
`vite preview` refuses to start while `vite dev` runs in the same project, hence `serve.cjs`.

```sh
VITE_STREET_LAB=1 npx vite build --outDir ../qa-artifacts/lab-dist --emptyOutDir
node scripts/street-qa/serve.cjs ../qa-artifacts/lab-dist 4173
```

## Scripts

| Script | What it does |
|---|---|
| `record.cjs <outDir> [url] [seconds]` | Records a WebM of the lab, samples `window.__street` once a second (`samples.json`), screenshots every 15 s and whenever a signal ahead is within 45 m (`signal-<id>-<state>-t<sec>.png`), logs page errors. |
| `bench.cjs base=<url> new=<url> [--reps=2]` | A/B frame-time benchmark: same timeline points (`start=ride`, `start=mid`), lab clock paused, frame times from `requestAnimationFrame` (mean fps, median, p95), triangles and draw calls. |
| `lamps.cjs <outDir> [url]` | Close-up stills of the nearest signal heads through the real renderer (tone mapping, fog, sun), saved per lit colour. |
| `busmaterials.mjs <in.glb> <out.glb>` | Names and colours the bus model's parts (paint-lower, glass, grille, trim, lights, paint-upper, tyre); the app varies the livery per bus by these names. |
| `lodgen.mjs <in.glb> <out.glb> <materialRegex>=<keep>[:<minWholeTris>] …` | Foliage LOD: keeps a deterministic fraction of small disconnected pieces (leaf cards, twigs, leaf clusters), scales each kept piece about its centre by 1/√keep, keeps pieces of ≥ minWholeTris whole, strips textures but keeps the UVs (the app shares the full model's materials by name). `<re>=simplify:<ratio>:<error>` welds and simplifies a primitive instead. |

The LOD files in `public/models/city` were made with:

```sh
M=public/models/city
for t in 01 02; do
  node scripts/street-qa/lodgen.mjs $M/island_tree_$t.glb $M/island_tree_${t}_lod1.glb "_leaves$=0.3" "_branches$=0.35:8"
  # LOD2 (beyond 110 m): thin hard, then simplify the remaining limbs and the trunk
  node scripts/street-qa/lodgen.mjs $M/island_tree_$t.glb lod2-pass1.glb "_leaves$=0.05" "_branches$=0.1:40"
  node scripts/street-qa/lodgen.mjs lod2-pass1.glb $M/island_tree_${t}_lod2.glb "_branches$=simplify:0.2:0.1" "^island_tree_$t\$=simplify:0.3:0.02"
done
node scripts/street-qa/lodgen.mjs $M/shrub_02.glb $M/shrub_02_lod1.glb "^shrub_02$=0.4"
# hard-surface props: plain mesh simplification
node scripts/street-qa/lodgen.mjs $M/street_lamp_01.glb $M/street_lamp_01_lod1.glb ".*=simplify:0.2:0.02"
node scripts/street-qa/lodgen.mjs $M/modular_electricity_poles.glb $M/modular_electricity_poles_lod1.glb ".*=simplify:0.5:0.02"
```

Do not use plain `simplify` on foliage: it collapses the leaf cards and far trees turn into bare branches.

Outputs belong in `qa-artifacts/` (git-ignored).
