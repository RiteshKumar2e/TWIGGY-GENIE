// Foliage LOD: keep a deterministic fraction of the small disconnected pieces (leaf cards, twigs,
// leaf clusters) and scale each kept piece about its own centre by 1/sqrt(keep), so the canopy keeps
// its coverage and silhouette. Large pieces (trunk, limbs) are kept whole. Textures are removed (the
// app shares the full model's materials, matched by name).
// A rule `<materialRegex>=simplify:<ratio>:<error>` instead welds that primitive and simplifies it
// (meshoptimizer), for connected surfaces such as trunks and limbs.
// Usage: node lodgen.mjs <in.glb> <out.glb> <materialRegex>=<keep>[:<minWholeTris>] ...
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { prune, meshopt, weld, simplifyPrimitive } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
await MeshoptDecoder.ready; await MeshoptEncoder.ready; await MeshoptSimplifier.ready;
const [inp, out, ...specs] = process.argv.slice(2);
const rules = specs.map((s) => {
  const [re, v] = s.split('=');
  if (v.startsWith('simplify:')) { const [, ratio, error] = v.split(':').map(Number); return { re: new RegExp(re), simplify: { ratio, error } }; }
  const [keep, minWhole] = v.split(':').map(Number); return { re: new RegExp(re), keep, minWhole: minWhole || Infinity };
});
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(inp);
if (rules.some((r) => r.simplify)) await doc.transform(weld());
// Stable hash of a quantised position (mm): the same piece is kept on every run.
const hash = (x, y, z) => { let h = 2166136261; for (const v of [x, y, z]) { h ^= Math.round(v * 1000) | 0; h = Math.imul(h, 16777619); } h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15; return (h >>> 0) / 4294967296; };
for (const mesh of doc.getRoot().listMeshes()) for (const p of mesh.listPrimitives()) {
  const name = p.getMaterial()?.getName() ?? '';
  const rule = rules.find((r) => r.re.test(name));
  const idxAcc = p.getIndices(); const idx = idxAcc.getArray();
  if (!rule) { console.log(name, 'kept whole', idx.length / 3); continue; }
  if (rule.simplify) {
    simplifyPrimitive(p, { simplifier: MeshoptSimplifier, ...rule.simplify });
    console.log(name, `simplified, tris ${idx.length / 3} → ${p.getIndices().getCount() / 3}`);
    continue;
  }
  const posAcc = p.getAttribute('POSITION'); const pos = posAcc.getArray().slice(); const n = posAcc.getCount();
  const par = new Int32Array(n).map((_, i) => i); const find = (x) => { while (par[x] !== x) x = par[x] = par[par[x]]; return x; };
  for (let t = 0; t < idx.length; t += 3) { const a = find(idx[t]), b = find(idx[t + 1]), c = find(idx[t + 2]); par[b] = a; par[c] = a; }
  const tris = new Map(); const verts = new Map();
  for (let t = 0; t < idx.length; t += 3) { const r = find(idx[t]); (tris.get(r) || tris.set(r, []).get(r)).push(t); }
  for (let v = 0; v < n; v++) { const r = find(v); (verts.get(r) || verts.set(r, []).get(r)).push(v); }
  const s = 1 / Math.sqrt(rule.keep);
  const outIdx = []; let kept = 0, whole = 0;
  for (const [r, ts] of tris) {
    const vs = verts.get(r);
    let cx = 0, cy = 0, cz = 0; for (const v of vs) { cx += pos[v * 3]; cy += pos[v * 3 + 1]; cz += pos[v * 3 + 2]; } cx /= vs.length; cy /= vs.length; cz /= vs.length;
    if (ts.length >= rule.minWhole) { for (const t of ts) outIdx.push(idx[t], idx[t + 1], idx[t + 2]); whole++; continue; }
    if (hash(cx, cy, cz) >= rule.keep) continue;
    for (const v of vs) { pos[v * 3] = cx + (pos[v * 3] - cx) * s; pos[v * 3 + 1] = cy + (pos[v * 3 + 1] - cy) * s; pos[v * 3 + 2] = cz + (pos[v * 3 + 2] - cz) * s; }
    for (const t of ts) outIdx.push(idx[t], idx[t + 1], idx[t + 2]);
    kept++;
  }
  posAcc.setArray(pos);
  const Ctor = n > 65535 ? Uint32Array : Uint16Array;
  idxAcc.setArray(new Ctor(outIdx));
  console.log(name, `pieces ${tris.size} → ${kept} thinned + ${whole} whole, tris ${idx.length / 3} → ${outIdx.length / 3}`);
}
for (const m of doc.getRoot().listMaterials()) m.setBaseColorTexture(null).setNormalTexture(null).setMetallicRoughnessTexture(null).setOcclusionTexture(null).setEmissiveTexture(null);
for (const t of doc.getRoot().listTextures()) t.dispose();
// keepAttributes: the UVs stay although the textures are gone (the shared full-model materials sample them).
await doc.transform(prune({ keepAttributes: true }), meshopt({ encoder: MeshoptEncoder }));
await io.write(out, doc);
