// Give bus.glb its materials back. The optimised file had every part on one grey material, so
// the bus was drawn plain white-grey. Its body mesh is still split into the original six material
// slots; this names and colours them (the app varies the livery per bus by these names; traffic.ts).
// Slot order, identified by colouring each primitive: 0 lower body, 1 windows, 2 front grille,
// 3 trim (bumpers, side stripes, mirrors, door handle), 4 head- and tail-lights, 5 upper body and roof.
// Usage: node busmaterials.mjs <in.glb> <out.glb>   (needs the lodgen.mjs packages; see README)
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { prune, meshopt } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
await MeshoptDecoder.ready; await MeshoptEncoder.ready;
const [inp, out] = process.argv.slice(2);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(inp);
const srgb = (hex) => [0, 8, 16].map((s) => (((hex >> (16 - s)) & 255) / 255) ** 2.2);
const make = (name, hex, roughness, metalness = 0, emissive = null) => {
  const m = doc.createMaterial(name).setBaseColorFactor([...srgb(hex), 1]).setRoughnessFactor(roughness).setMetallicFactor(metalness);
  if (emissive !== null) m.setEmissiveFactor(srgb(emissive).map((v) => v * 0.6));
  return m;
};
const slots = [
  make('paint-lower', 0x2f7d4f, 0.55),
  make('glass', 0x1d2a33, 0.15, 0.3),
  make('grille', 0x2a2c2e, 0.7),
  make('trim', 0xb4b8bc, 0.4, 0.6),
  make('lights', 0xf3ead2, 0.3, 0, 0xfff2c8),
  make('paint-upper', 0xe7dcc0, 0.55),
];
const tyre = make('tyre', 0x1c1c1c, 0.9);
for (const node of doc.getRoot().listNodes()) {
  const mesh = node.getMesh();
  if (!mesh) continue;
  const prims = mesh.listPrimitives();
  if (/^Bus/.test(node.getName())) {
    if (prims.length !== slots.length) throw new Error(`expected ${slots.length} body primitives, found ${prims.length}`);
    prims.forEach((p, i) => p.setMaterial(slots[i]));
  } else if (/Wheels/.test(node.getName())) prims.forEach((p) => p.setMaterial(tyre));
}
await doc.transform(prune({ keepAttributes: true }), meshopt({ encoder: MeshoptEncoder }));
await io.write(out, doc);
console.log('materials:', doc.getRoot().listMaterials().map((m) => m.getName()).join(', '));
