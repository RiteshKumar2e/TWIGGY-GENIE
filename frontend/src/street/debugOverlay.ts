/**
 * Dev-only debug overlays for the street scene. Nothing here is drawn unless the page URL carries
 * `?streetdebug=overlay` (all layers) or `?streetdebug=overlay:roads,lanes,…` (some layers). With a
 * plain `?streetdebug` the overlay is built hidden and can be toggled from the console:
 *   __streetDebug.show('lanes')   __streetDebug.hide('all')   __streetDebug.audit()
 * Without `streetdebug` attachDebugOverlay returns immediately and builds nothing (production).
 *
 * Layers (colour):
 *   centrelines (yellow)  mapped road centrelines (OpenStreetMap)
 *   corridor    (orange)  drivable carriageway edges (width estimated from the road class)
 *   lanes       (cyan)    traffic lane paths, keep-left
 *   footprints  (magenta) building footprints at ground level (Overture)
 *   colliders   (red)     SolidGrid colliders: footprint at roof height + vertical corner posts
 *   sidewalks   (white)   sidewalk / walkway centrelines pedestrians follow
 *   junctions   (green)   intersection zones (mouth radius), signalised ones brighter
 *   crossings   (lime)    zebra crossings, kerb to kerb
 *   access      (blue)    restaurant / customer entrances, kerb-to-door walking paths
 *   props       (brown)   scatter blockers (trees, poles, carts) as small rings
 *   trajectory  (red)     the route the rider follows, plus the rider's sampled trail
 */
import * as THREE from 'three';
import type { Network, V2 } from './network';
import { accessPath, type BuildingsResult } from './buildings';
import { SolidGrid } from './scatter';

const param = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('streetdebug') : null;
/** True when the page runs with ?streetdebug (any value). */
export const debugOn = param !== null;

export const LAYERS = ['centrelines', 'corridor', 'lanes', 'footprints', 'colliders', 'sidewalks', 'junctions', 'crossings', 'access', 'props', 'trajectory'] as const;
export type LayerName = (typeof LAYERS)[number];

export interface DebugInput {
  net: Network;
  bld: BuildingsResult;
  route: V2[];
  rider?: THREE.Object3D;
  /** Scatter blockers: x, z, radius. */
  blockers?: Array<[number, number, number]>;
  /** Extra access points (e.g. the engine's parking spots). */
  access?: Array<{ x: number; z: number; label: string }>;
  /** For `__streetDebug.shot()`: render one still from any viewpoint (QA screenshots). */
  view?: { renderer: THREE.WebGLRenderer; camera: THREE.PerspectiveCamera };
  /** Street vendors placed by the scatter (for QA to find them). */
  vendors?: Array<{ kind: string; x: number; z: number; rot: number }>;
}

export interface DebugOverlay {
  group: THREE.Group;
  show: (name: LayerName | 'all', on?: boolean) => void;
  audit: () => Record<string, unknown>;
  /** Render one frame from (px,py,pz) looking at (tx,ty,tz) and return it as a JPEG data URL. */
  shot: (px: number, py: number, pz: number, tx: number, ty: number, tz: number) => string | null;
  dispose: () => void;
}

function initialLayers(): Set<LayerName> {
  if (!param || !param.startsWith('overlay')) return new Set();
  const list = param.split(':')[1];
  if (!list) return new Set(LAYERS);
  return new Set(list.split(',').filter((n): n is LayerName => (LAYERS as readonly string[]).includes(n)));
}

class Lines {
  pos: number[] = [];
  seg(ax: number, ay: number, az: number, bx: number, by: number, bz: number) {
    this.pos.push(ax, ay, az, bx, by, bz);
  }
  poly(pts: V2[], y: number, closed = false) {
    for (let i = 0; i + 1 < pts.length; i++) this.seg(pts[i]![0], y, pts[i]![1], pts[i + 1]![0], y, pts[i + 1]![1]);
    if (closed && pts.length > 2) this.seg(pts.at(-1)![0], y, pts.at(-1)![1], pts[0]![0], y, pts[0]![1]);
  }
  circle(x: number, z: number, r: number, y: number, n = 16) {
    const pts: V2[] = [];
    for (let i = 0; i < n; i++) pts.push([x + Math.cos((i / n) * Math.PI * 2) * r, z + Math.sin((i / n) * Math.PI * 2) * r]);
    this.poly(pts, y, true);
  }
  mesh(color: number, name: string): THREE.LineSegments {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    const m = new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.9 });
    const l = new THREE.LineSegments(g, m);
    l.name = `debug:${name}`;
    l.renderOrder = 10;
    l.frustumCulled = false;
    return l;
  }
}

const offsetPts = (pts: V2[], d: number): V2[] =>
  pts.map((p, i) => {
    const a = pts[Math.max(0, i - 1)]!;
    const b = pts[Math.min(pts.length - 1, i + 1)]!;
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [p[0] + ((b[1] - a[1]) / l) * d, p[1] - ((b[0] - a[0]) / l) * d];
  });

/** Build the overlay (hidden unless ?streetdebug=overlay) and add it to `parent`. No-op without ?streetdebug. */
export function attachDebugOverlay(parent: THREE.Object3D, d: DebugInput): DebugOverlay | null {
  if (!debugOn) return null;
  const group = new THREE.Group();
  group.name = 'debug-overlay';
  const { net, bld } = d;
  const L = Object.fromEntries(LAYERS.map((n) => [n, new Lines()])) as Record<LayerName, Lines>;

  for (const r of net.roads) {
    L.centrelines.poly(r.pts, 0.25);
    L.corridor.poly(offsetPts(r.pts, r.hw), 0.22);
    L.corridor.poly(offsetPts(r.pts, -r.hw), 0.22);
  }
  for (const l of net.lanes) L.lanes.poly(l.pts, 0.3);
  for (const s of bld.solids) {
    L.footprints.poly(s.ring, 0.05, true);
    L.colliders.poly(s.ring, s.top, true);
    for (const [x, z] of s.ring) L.colliders.seg(x, 0, z, x, s.top, z);
  }
  for (const w of net.walkways) L.sidewalks.poly(w.pts, 0.4);
  for (const j of net.junctions) {
    const r = Math.max(4, ...j.arms.map((a) => a.r));
    L.junctions.circle(j.x, j.z, r, 0.28, 24);
    if (j.signal) L.junctions.circle(j.x, j.z, r + 0.4, 0.28, 24);
  }
  for (const c of net.crossings) {
    L.crossings.seg(c.a[0], 0.35, c.a[1], c.b[0], 0.35, c.b[1]);
    L.crossings.circle(c.a[0], c.a[1], 0.5, 0.35, 8);
    L.crossings.circle(c.b[0], c.b[1], 0.5, 0.35, 8);
  }
  const doors = [bld.door, bld.pickupDoor].filter((x): x is NonNullable<typeof x> => !!x);
  // Kerb-to-door walking paths as the engine computes them (from the parking spot / the route start).
  const grid = new SolidGrid(bld.solids);
  const park = d.access?.find((a) => a.label === 'park');
  const kerbFor = (dr: (typeof doors)[number]): V2 | null => (dr === bld.door ? (park ? [park.x, park.z] : null) : d.route[0] ?? null);
  for (const dr of doors) {
    L.access.circle(dr.x, dr.z, 0.6, 0.5, 12);
    L.access.seg(dr.x, 0.5, dr.z, dr.x + dr.nx * 2, 0.5, dr.z + dr.nz * 2);
    L.access.seg(dr.x, 0, dr.z, dr.x, 3, dr.z);
    const kerb = kerbFor(dr);
    if (kerb) dr.path ??= accessPath(kerb, [dr.x + dr.nx * 1.1, dr.z + dr.nz * 1.1], [dr.nx, dr.nz], grid);
    if (dr.path) L.access.poly(dr.path, 0.55);
  }
  for (const a of d.access ?? []) L.access.circle(a.x, a.z, 0.9, 0.5, 12);
  for (const [x, z, r] of d.blockers ?? []) L.props.circle(x, z, Math.max(0.3, r), 0.45, 8);
  L.trajectory.poly(d.route, 0.6);

  const COLORS: Record<LayerName, number> = {
    centrelines: 0xffe600, corridor: 0xff8a00, lanes: 0x00e5ff, footprints: 0xff00c8, colliders: 0xff2a2a, sidewalks: 0xffffff,
    junctions: 0x22c55e, crossings: 0xa3e635, access: 0x2563eb, props: 0x8b5a2b, trajectory: 0xff0000,
  };
  const meshes = new Map<LayerName, THREE.LineSegments>();
  const on = initialLayers();
  for (const n of LAYERS) {
    const m = L[n].mesh(COLORS[n], n);
    m.visible = on.has(n);
    meshes.set(n, m);
    group.add(m);
  }
  // Rider trail: sampled 5 times a second while the overlay exists.
  const trail = new Float32Array(3 * 2 * 600);
  const trailGeo = new THREE.BufferGeometry();
  trailGeo.setAttribute('position', new THREE.BufferAttribute(trail, 3));
  trailGeo.setDrawRange(0, 0);
  const trailLine = new THREE.LineSegments(trailGeo, new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false }));
  trailLine.renderOrder = 11;
  trailLine.frustumCulled = false;
  trailLine.visible = on.has('trajectory');
  group.add(trailLine);
  let nSeg = 0;
  let last: THREE.Vector3 | null = null;
  const timer = d.rider
    ? setInterval(() => {
        const p = d.rider!.position;
        if (last && last.distanceTo(p) < 0.3) return;
        if (last) {
          const i = (nSeg % 600) * 6;
          trail.set([last.x, 0.7, last.z, p.x, 0.7, p.z], i);
          nSeg++;
          trailGeo.setDrawRange(0, Math.min(nSeg, 600) * 2);
          trailGeo.attributes.position!.needsUpdate = true;
        }
        last = p.clone();
      }, 200)
    : null;
  parent.add(group);

  const show: DebugOverlay['show'] = (name, v = true) => {
    for (const [n, m] of meshes) if (name === 'all' || name === n) m.visible = v;
    if (name === 'all' || name === 'trajectory') trailLine.visible = v;
  };

  /** Problems an eye would look for: things in the carriageway, walkways inside buildings. */
  const audit = () => {
    const insideRoad = (x: number, z: number, margin = 0) => net.roadClearance(x, z) < -margin;
    let footprintVertsInCarriageway = 0;
    const buildingsInCarriageway: number[] = [];
    bld.solids.forEach((s, i) => {
      let hit = 0;
      for (const [x, z] of s.ring) if (insideRoad(x, z, 0.3)) hit++;
      footprintVertsInCarriageway += hit;
      if (hit) buildingsInCarriageway.push(i);
    });
    let walkwaySamples = 0;
    let walkwayInBuilding = 0;
    const inSolid = (x: number, z: number) => bld.solids.some((s) => x > s.minX && x < s.maxX && z > s.minZ && z < s.maxZ && pointIn(s.ring, x, z));
    for (const w of net.walkways)
      for (let k = 0; k < w.pts.length; k++) {
        walkwaySamples++;
        if (inSolid(w.pts[k]![0], w.pts[k]![1])) walkwayInBuilding++;
      }
    const propsInRoad = (d.blockers ?? []).filter(([x, z, r]) => insideRoad(x, z, -r)).length;
    const doorsInside = doors.map((dr) => ({ x: +dr.x.toFixed(1), z: +dr.z.toFixed(1), estimated: dr.estimated ?? null, frontInsideBuilding: inSolid(dr.x + dr.nx * 0.6, dr.z + dr.nz * 0.6), pathPoints: dr.path?.length ?? 0, pathClear: dr.path ? dr.path.every((p, i) => i === 0 || segClear(grid, dr.path![i - 1]!, p)) : null }));
    // Live entities: pedestrians in a carriageway (crossing at a zebra is allowed), anything floating.
    const scene = parent.parent ?? parent;
    const peds = scene.getObjectByName('pedestrians');
    let pedsVisible = 0;
    let pedsInCarriageway = 0;
    let pedsInBuilding = 0;
    for (const c of peds?.children ?? []) {
      if (!c.visible) continue;
      pedsVisible++;
      const onZebra = net.crossings.some((cr) => segD(c.position.x, c.position.z, cr.a, cr.b) < 1.8);
      if (insideRoad(c.position.x, c.position.z, 0.2) && !onZebra) pedsInCarriageway++;
      if (inSolid(c.position.x, c.position.z)) pedsInBuilding++;
    }
    return { buildings: bld.solids.length, buildingsInCarriageway: buildingsInCarriageway.length, footprintVertsInCarriageway, walkwaySamples, walkwayInBuilding, propsInRoad, doors: doorsInside, pedsVisible, pedsInCarriageway, pedsInBuilding };
  };

  const shot: DebugOverlay['shot'] = (px, py, pz, tx, ty, tz) => {
    if (!d.view) return null;
    const cam = d.view.camera.clone();
    cam.position.set(px, py, pz);
    cam.lookAt(tx, ty, tz);
    cam.updateMatrixWorld();
    let root: THREE.Object3D = parent;
    while (root.parent) root = root.parent;
    d.view.renderer.render(root as THREE.Scene, cam);
    return d.view.renderer.domElement.toDataURL('image/jpeg', 0.9);
  };
  /** Where to look during QA: shop fronts, entrances, signalised junctions, crossings, vendors. */
  const info = {
    shopFronts: bld.shopFronts,
    door: bld.door,
    pickupDoor: bld.pickupDoor,
    junctions: net.junctions.map((j) => ({ x: j.x, z: j.z, signal: j.signal, arms: j.arms.length })),
    crossings: net.crossings.map((c) => ({ a: c.a, b: c.b })),
    walkways: net.walkways.map((w) => w.pts),
    vendors: d.vendors ?? [],
    stats: bld.stats,
  };
  const api = { group, show, audit, shot, info, dispose: () => {
    if (timer) clearInterval(timer);
    group.removeFromParent();
    group.traverse((o) => {
      const m = o as THREE.LineSegments;
      if (m.geometry) m.geometry.dispose();
      if (m.material) (m.material as THREE.Material).dispose();
    });
  } };
  (window as unknown as { __streetDebug?: unknown }).__streetDebug = api;
  return api;
}

function pointIn(r: V2[], x: number, z: number) {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, zi] = r[i]!;
    const [xj, zj] = r[j]!;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi || 1e-9) + xi) c = !c;
  }
  return c;
}
function segD(x: number, z: number, a: V2, b: V2) {
  const ex = b[0] - a[0];
  const ez = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((x - a[0]) * ex + (z - a[1]) * ez) / (ex * ex + ez * ez || 1)));
  return Math.hypot(a[0] + t * ex - x, a[1] + t * ez - z);
}
function segClear(grid: SolidGrid, a: V2, b: V2) {
  const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.4));
  for (let i = 0; i <= n; i++) if (grid.hit(a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n, 0.1) !== null) return false;
  return true;
}
