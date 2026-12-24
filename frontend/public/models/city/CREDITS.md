# Street scene assets: sources and licences

Every file in `models/city/` and `textures/city/` is a CC0 1.0 (public domain) asset. Each was optimised for the web
(meshopt geometry, WebP textures at 256–512 px, heavy meshes simplified with gltf-transform) and is hosted with the app.
Nothing is hotlinked. CC0 needs no attribution; we credit the authors anyway. `manifest.json` lists every file with its source URL,
licence, authors, size, triangle count and real-world dimensions.

| Asset | Files | Source | Licence |
|---|---|---|---|
| Trees, shrubs, grass, street lamp, electricity poles, bin, crate, planter (photo-scanned) | `island_tree_0*.glb`, `shrub_0*.glb`, `grass_medium_01.glb`, `street_lamp_01.glb`, `modular_electricity_poles.glb`, `metal_trash_can.glb`, `plastic_crate_01.glb`, `planter_box_01.glb` | Poly Haven, https://polyhaven.com/models | CC0 |
| PBR textures: asphalt, pavers, kerb, plaster, brick, concrete, shutter, roof, grass, soil | `textures/city/*.webp` | Poly Haven, https://polyhaven.com/textures | CC0 |
| Cars, SUV, taxi, van, trucks | `car-*.glb` | Kenney Car Kit 3.1, https://kenney.nl/assets/car-kit (mirror https://opengameart.org/content/car-kit) | CC0 |
| City bus | `bus.glb` | Quaternius LowPoly Public Transport, https://opengameart.org/content/lowpoly-public-transport | CC0 |
| Traffic light, street light | `traffic-light.glb`, `streetlight.glb` | Quaternius LowPoly Modular Street Pack, https://opengameart.org/content/lowpoly-modular-street-pack | CC0 |

The `*_lod1.glb` files (trees, shrub, street lamp, electricity poles) and `*_lod2.glb` files (trees) are far-distance levels of detail derived
from the same CC0 models in this repository (foliage thinned, hard-surface meshes simplified; no textures, the app
reuses the full model's materials). How they were made: `frontend/scripts/street-qa/README.md`.

`bus.glb` had lost its materials in optimisation (one grey material on every part); its parts were re-coloured
with `frontend/scripts/street-qa/busmaterials.mjs` (geometry unchanged).

People (pedestrians, rider, customer) are the Microsoft Rocketbox avatars already in `models/people/` (MIT, see
`models/people/LICENSE-Rocketbox.md`).

## Not available under a free licence (reported, not faked)

- **Motorcycle, scooter, auto-rickshaw**: no suitable CC0 model was found. A re-check on 2026-12-24 found only paid
  "royalty free" listings (CGTrader, Fab, RenderHub) and Poly Pizza's Google Poly scooters (CC-BY 3.0, stylised, wrong
  scale, no attachment points); there was no rickshaw. The delivery scooter is therefore original procedural geometry,
  `frontend/src/street/scooter.ts`. It is an Indian step-through scooter (Activa-class proportions: 1.26 m wheelbase,
  12"/10" wheels, footboard, leg shield, handlebar cowl with headlight and mirrors, centre stand, delivery box with a
  hinged lid). It has no licence terms and uses no files. Traffic two-wheelers and autos are still the older
  procedural shapes in `vehicles.ts`.
- **Market stall canopies and produce**: none suitable. Markets are shown as shop fronts with shutters, glass, signboards,
  awnings and crates.
