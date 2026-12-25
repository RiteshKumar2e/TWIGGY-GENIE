/**
 * The street-level delivery scene: a dedicated three.js renderer (not a MapLibre layer) that follows the
 * rider at street level through the real streets of the route.
 *
 *   data.worker   OpenStreetMap roads + businesses (OpenFreeMap) and Overture building footprints
 *   network       carriageways, junctions, sidewalks, lanes, signals
 *   roads         asphalt, kerbs, sidewalks, markings          (Poly Haven CC0 textures)
 *   buildings     real footprints/heights, simulated façades, shops, signboards, roofs
 *   scatter       trees, bushes, poles, lamps, crates           (Poly Haven CC0 models)
 *   traffic       lane-following vehicles obeying signals       (Kenney / Quaternius CC0 models)
 *   signals       signal heads driven by the same state machine
 *   pedestrians   Rocketbox people on the sidewalks             (MIT)
 *   rider         the app's scooter + Rocketbox delivery partner, at the server's position
 *
 * The rider's position comes from the same server clock and route maths as the overview map
 * (lib/route liveProgress + timeProfile), so switching views never moves the rider.
 */
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { Tracking } from '../lib/types';
import { along } from '../lib/route';
import { handoverClock } from '../lib/handover';
import { PICKUP_SECONDS, pickupClock } from '../lib/pickup';
import { buildRider } from '../components/riderModel';
import { customerHumanId, loadHuman, warmUp, type Human } from '../components/humans';
import type { DataResult } from './data.worker';
import { CORRIDOR, loadStreetData } from './streetData';
import { approachPhaseA, at, buildNetwork, redLeft, signalState, type Junction, type Lane, type Network, type V2 } from './network';
import { buildRoads, KERB } from './roads';
import { accessPath, buildBuildings, pathLeg, type BuildingsResult } from './buildings'; // [city] accessPath, pathLeg
import { addScatter, planScatter, SolidGrid } from './scatter';
import { buildTraffic, type Traffic } from './traffic';
import { buildSignals, type Signals } from './signals';
import { buildPedestrians, type Pedestrians } from './pedestrians';
import { pbr, disposeTextures } from './materials';
import { disposeAssets } from './assets';
import { angleDelta, damp } from './coords';
import { buildRiderPath, buildRouteModel, stationMap, type RiderPath } from './riderRoute';
import { B_COMF, FRONT, RiderMotion, V_CATCH, type LeadInfo, type MotionEnv } from './riderMotion';
import { SimClock } from './simClock';
import { CameraRig, type CameraMode, type CameraState } from './camera';
import { attachDebugOverlay, debugOn } from './debugOverlay'; // [city]
import { initialQuality, stepQuality } from './quality';

export type { CameraMode, CameraState } from './camera';
export interface StreetStats {
  fps: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  vehiclesVisible: number;
  pedestriansVisible: number;
  roads: number;
  buildings: number;
  junctions: number;
  signals: number;
  loadMs: number | null;
  missing: string[];
  phase: string;
  /** Displayed rider (one line): state, stop reason, speed / target / pace, distance, next signal, server gap. */
  rider: string;
  /** Current adaptive quality (quality.ts): pixel ratio and shadow map size. */
  quality: string;
}
export interface StreetOptions {
  el: HTMLElement;
  tracking: () => Tracking;
  offsetMs: () => number;
  customerKind: 'man' | 'woman' | 'neutral';
  onStatus: (s: { status: 'loading' | 'ready' | 'error'; message?: string; notice?: string }) => void;
  onStats?: (s: StreetStats) => void;
  /**
   * The displayed rider, about ten times a second: the one position the route overview and the 3D
   * view share (it stops at a red light together with the scooter, never runs on with the server).
   */
  onRider?: (r: RiderFix) => void;
  /** Dev street lab only: simulation speed (0 = paused). Production never passes it (always 1). */
  timeScale?: () => number;
}
/** The displayed rider's motion, for the dev lab and debug probes (?streetdebug). */
export interface MotionSnapshot {
  t: number;
  l: number;
  v: number;
  a: number;
  lAuth: number;
  vAuth: number;
  lag: number;
  budget: number;
  tRem: number | null;
  state: string;
  stopReason: string | null;
  vPace: number;
  vTarget: number;
  split: number;
  filtering: boolean;
  simulated: boolean;
  x: number;
  z: number;
  heading: number;
  len: number;
  camera: CameraState;
  stats: RiderMotion['stats'];
}
export interface StreetEngine {
  /** Camera intent: 'follow' (automatic: follow / pickup / arrival / completed) or 'free' (orbit). */
  setCameraMode: (m: CameraMode) => void;
  /** The camera's current state (follow, pickup, arrival, manual, free, completed). */
  getCameraMode: () => CameraState;
  /** Back to the automatic follow view, offsets cleared. */
  recenter: () => void;
  /** Deprecated alias of setCameraMode (kept for StreetScene). */
  setMode: (m: CameraMode) => void;
  /** The displayed rider's motion state (cheap; for the lab and probes). */
  motion: () => MotionSnapshot | null;
  dispose: () => void;
}

/** Duck-typed extras a richer rider rig may offer (rider agent): used only when present. */
/** Where the displayed rider is, for the route overview and the dev debug overlay. */
export interface RiderFix {
  lng: number;
  lat: number;
  /** Share of the route behind the rider (0..1), along the same path the scooter rides. */
  frac: number;
  /** Metres of road left to the door. */
  remainingM: number;
  /** m/s */
  speed: number;
  /** Motion state (idle, cruise, curve, follow, signal, filter, arrive, parked, real). */
  state: string;
  /** Why the rider is (about to be) stationary: signal, traffic, destination, not_started, or null. */
  stopReason: string | null;
  /** The rider's planned open-road pace and its current target speed (m/s). */
  paceMps: number;
  targetMps: number;
  /** The displayed rider's own doorstep scene has played out (the street view may close). */
  sceneDone: boolean;
  /** Next signal-controlled stop line on the rider's path. */
  signal: { id: number; state: 'green' | 'amber' | 'red'; distM: number } | null;
}

type RiderExtras = Partial<{
  update: (dt: number, s: { speed: number; steer: number; lean: number; braking: boolean }) => void;
  boxAnchor: () => THREE.Object3D | THREE.Vector3;
  setPose: (state: 'riding' | 'stopped' | 'mounting' | 'dismounting', opts?: { progress?: number; t?: number }) => void;
  sideSpot: () => { position: THREE.Vector3; heading: number };
}>;
/** Optional traffic API (traffic agent): nearest vehicle ahead on a lane. */
type TrafficLead = Partial<{ lead: (lane: Lane, s: number, range: number) => LeadInfo | null }>;


function skyTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 256;
  const g = c.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#7fa6cf');
  grad.addColorStop(0.55, '#b8cfe2');
  grad.addColorStop(1, '#dde5ea');
  g.fillStyle = grad;
  g.fillRect(0, 0, 4, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.mapping = THREE.EquirectangularReflectionMapping;
  return t;
}

/** A takeaway bag: kraft paper with a folded top, rope handles and the Twiggy label. */
/**
 * A small takeaway counter with the restaurant's name, for a pickup where no mapped building stands
 * near the start of the route. Its open front faces the road (along -n), at `d`.
 */
function takeawayCounter(d: { x: number; z: number; nx: number; nz: number }, name: string): THREE.Group {
  const g = new THREE.Group();
  g.position.set(d.x - d.nx * 1.4, 0, d.z - d.nz * 1.4);
  g.rotation.y = Math.atan2(d.nx, d.nz); // local +Z faces the road
  const wall = new THREE.MeshStandardMaterial({ color: 0xe8dcc6, roughness: 0.9 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x3b2f2a, roughness: 0.7 });
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
    return m;
  };
  add(new THREE.BoxGeometry(3.6, 3, 0.2), wall, 0, 1.5, -1.3); // back wall
  add(new THREE.BoxGeometry(0.2, 3, 2.6), wall, -1.8, 1.5, 0); // side walls
  add(new THREE.BoxGeometry(0.2, 3, 2.6), wall, 1.8, 1.5, 0);
  add(new THREE.BoxGeometry(3.8, 0.15, 2.8), dark, 0, 3.05, 0); // roof
  add(new THREE.BoxGeometry(3.4, 1.05, 0.5), dark, 0, 0.52, 1.05); // counter
  const board = nameBoard(name, 3.6);
  board.position.set(0, 3.45, 1.26);
  g.add(board);
  return g;
}

/** A shop signboard with the restaurant's name, facing +Z, centred on its origin. */
function nameBoard(name: string, width: number): THREE.Group {
  const g = new THREE.Group();
  const cv = document.createElement('canvas');
  cv.width = 512;
  cv.height = 96;
  const c = cv.getContext('2d')!;
  c.fillStyle = '#b3261e';
  c.fillRect(0, 0, 512, 96);
  c.strokeStyle = '#f2c230';
  c.lineWidth = 6;
  c.strokeRect(5, 5, 502, 86);
  c.fillStyle = '#fff8e7';
  c.font = 'bold 44px system-ui, sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(name.slice(0, 24), 256, 50, 480);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const h = width * (96 / 512);
  const face = new THREE.Mesh(new THREE.PlaneGeometry(width, h), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 }));
  face.position.z = 0.04;
  const back = new THREE.Mesh(new THREE.BoxGeometry(width, h + 0.04, 0.06), new THREE.MeshStandardMaterial({ color: 0x3b2f2a, roughness: 0.7 }));
  back.castShadow = true;
  g.add(face, back);
  return g;
}

function foodBag(): THREE.Group {
  const g = new THREE.Group();
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const x = c.getContext('2d')!;
  x.fillStyle = '#b98b57';
  x.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 40; i++) {
    x.fillStyle = `rgba(90,60,30,${0.05 + (i % 5) * 0.01})`;
    x.fillRect(0, i * 3.2, 128, 1);
  }
  x.fillStyle = '#2f6f57';
  x.fillRect(22, 40, 84, 50);
  x.fillStyle = '#fff';
  x.font = '700 24px system-ui, sans-serif';
  x.textAlign = 'center';
  x.fillText('twiggy', 64, 72);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const paper = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.3, 0.16, 1, 4, 1), paper);
  // Slight bulge and a crimped top edge, so it reads as a filled paper bag, not a box.
  const pos = body.geometry.attributes.position!;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const k = 1 + 0.06 * Math.cos((y / 0.3) * Math.PI);
    pos.setX(i, pos.getX(i) * k);
    pos.setZ(i, pos.getZ(i) * k);
  }
  body.geometry.computeVertexNormals();
  body.position.y = -0.17;
  body.castShadow = true;
  g.add(body);
  const rope = new THREE.MeshStandardMaterial({ color: '#d8c7a6', roughness: 0.8 });
  for (const sx of [-0.05, 0.05]) {
    const h = new THREE.Mesh(new THREE.TorusGeometry(0.045, 0.006, 6, 16, Math.PI), rope);
    h.position.set(sx, -0.02, 0);
    h.rotation.y = Math.PI / 2;
    g.add(h);
  }
  return g;
}

export function startStreet(o: StreetOptions): StreetEngine {
  const el = o.el;
  const lite = matchMedia('(max-width: 768px)').matches || (navigator.hardwareConcurrency ?? 8) <= 4;
  let alive = true;
  const isAlive = () => alive;
  const t0 = performance.now();
  const missing: string[] = [];

  // ── Renderer, camera, light ──
  const renderer = new THREE.WebGLRenderer({ antialias: !lite, powerPreference: 'high-performance' });
  let pixelRatio = Math.min(devicePixelRatio, lite ? 1.25 : 1.75);
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(el.clientWidth, el.clientHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  el.appendChild(renderer.domElement);
  renderer.domElement.setAttribute('aria-label', 'Street-level 3D view of the delivery');
  renderer.domElement.style.touchAction = 'none';
  const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());

  const scene = new THREE.Scene();
  if (new URLSearchParams(location.search).has('streetdebug')) Object.assign(window, { __streetScene: scene, __streetRenderer: renderer });
  const sky = skyTexture();
  scene.background = sky;
  const fogEnd = lite ? 380 : 560;
  scene.fog = new THREE.Fog('#d3dde5', 140, fogEnd);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = envTex;
  scene.environmentIntensity = 0.35;
  const hemi = new THREE.HemisphereLight(0xdfe9f3, 0x8a7d6a, 1.1);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff0dc, 2.6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(lite ? 1024 : 2048, lite ? 1024 : 2048);
  const sc = sun.shadow.camera;
  sc.left = sc.bottom = -55;
  sc.right = sc.top = 55;
  sc.near = 1;
  sc.far = 260;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  scene.add(sun, sun.target);
  const SUN_DIR = new THREE.Vector3(-0.45, 0.8, -0.38).normalize();

  const camera = new THREE.PerspectiveCamera(55, el.clientWidth / Math.max(1, el.clientHeight), 0.15, fogEnd + 20);
  // Nothing past the fog's end is visible, so it is not drawn either.
  camera.position.set(0, 30, 30);

  // ── Route: the same OSRM geometry as the overview map, in local metres (coords.ts) ──
  const t = o.tracking();
  // [city] + [motion] one route model on the shared WGS84 frame (geo.ts via coords.ts), as data.worker.ts uses.
  const rm = buildRouteModel(t);
  const routeLL = rm.ll;
  const origin = rm.frame.origin;
  const local = rm.frame.toLocal;
  const routeLocal = rm.local;
  if (debugOn) (window as unknown as { __streetGeo?: unknown }).__streetGeo = rm.frame;

  // ── World (filled in once the data arrives) ──
  const world = new THREE.Group();
  scene.add(world);
  let net: Network | null = null;
  let solids: SolidGrid | null = null;
  let bld: BuildingsResult | null = null;
  let traffic: Traffic | null = null;
  let signals: Signals | null = null;
  let peds: Pedestrians | null = null;
  let riderLane: Lane | null = null;
  // The rider's drivable path (stations ℓ in metres), its signal stop lines, and the motion controller.
  let path: RiderPath | null = null;
  let pathStops: Array<{ l: number; junction: Junction; phaseA: boolean; id: number }> = [];
  let laneMap: ReturnType<typeof stationMap> | null = null;
  const motion = new RiderMotion();
  let signalsTuned = false;
  let scatterLayer: { update: (c: THREE.Vector3, focus?: THREE.Vector3) => void } | null = null;
  const disposers: Array<() => void> = [];

  // Rider and the people of the hand-over.
  const rider = buildRider();
  rider.ring.visible = false;
  rider.root.traverse((m) => {
    if ((m as THREE.Mesh).isMesh) m.castShadow = true;
  });
  rider.root.name = 'rider';
  scene.add(rider.root);
  let walkerPartner: Human | null = null;
  let customer: Human | null = null;
  const bag = foodBag();
  bag.visible = false;
  scene.add(bag);
  const warm = (hs: Human[]) => warmUp(renderer, scene, hs);
  loadHuman('partner')
    .then(async (h) => {
      if (!alive) return h.dispose();
      await warm([h]);
      rider.seat(h);
    })
    .catch(() => missing.push('rider person'));
  loadHuman('partner')
    .then(async (h) => {
      if (!alive) return h.dispose();
      await warm([h]);
      h.root.visible = false;
      scene.add(h.root);
      walkerPartner = h;
    })
    .catch(() => {});
  // Restaurant staff for the pickup.
  let staff: Human | null = null;
  loadHuman('walker2')
    .then(async (h) => {
      if (!alive) return h.dispose();
      await warm([h]);
      h.root.visible = false;
      scene.add(h.root);
      staff = h;
    })
    .catch(() => missing.push('restaurant staff'));
  loadHuman(customerHumanId(o.customerKind))
    .then(async (h) => {
      if (!alive) return h.dispose();
      await warm([h]);
      h.root.visible = false;
      scene.add(h.root);
      customer = h;
    })
    .catch(() => missing.push('customer person'));

  // ── Data → scene ── (usually already downloaded: the tracking page starts it in the background)
  const timing: Record<string, number> = {};
  let got = false;
  const data = loadStreetData(routeLL, (p) => {
    if (!got) o.onStatus({ status: 'loading', message: p });
  });
  void data.promise.then((d) => {
    data.unlisten();
    if (!alive || got) return;
    got = true;
    timing.data = Math.round(performance.now() - t0);
    o.onStatus({ status: 'loading', message: 'Building the street…' });
    setTimeout(() => build(d), 40); // let the message paint before the synchronous build
  });
  disposers.push(data.unlisten);

  let loadMs: number | null = null;
  let door: { x: number; z: number; nx: number; nz: number } | null = null;
  let setDoorOpen: ((o: number) => void) | null = null;
  let pickupDoor: { x: number; z: number; nx: number; nz: number } | null = null;

  function build(d: DataResult) {
    if (!alive) return;
    try {
      net = buildNetwork(d.roads, routeLocal);
      const roads = buildRoads(net, anisotropy);
      world.add(roads.group);
      const dest = routeLocal.at(-1) ?? [0, 0];
      bld = buildBuildings(d.buildings, net, d.shops, dest, anisotropy, routeLocal[0]);
      if (new URLSearchParams(location.search).has('streetdebug')) (window as unknown as { __streetData: unknown }).__streetData = { timing, d, dest, solids: bld.solids, origin, route: routeLL };
      world.add(bld.group);
      disposers.push(bld.dispose);
      solids = new SolidGrid(bld.solids);

      // Ground: dry verge soil and patchy grass, below everything.
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const [x, z] of routeLocal) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z);
        maxZ = Math.max(maxZ, z);
      }
      const pad = CORRIDOR + 300;
      const gw = maxX - minX + pad * 2;
      const gd = maxZ - minZ + pad * 2;
      const groundGeo = new THREE.PlaneGeometry(gw, gd);
      groundGeo.rotateX(-Math.PI / 2);
      const uv = groundGeo.attributes.uv!;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * gw) / 6, (uv.getY(i) * gd) / 6);
      const ground = new THREE.Mesh(groundGeo, pbr('red_laterite_soil_stones', anisotropy, { color: 0xb9a58d, normalScale: 0.8 }));
      ground.position.set((minX + maxX) / 2, roads.groundY, (minZ + maxZ) / 2);
      ground.receiveShadow = true;
      world.add(ground);

      // The rider keeps left in the route's lane; at the address they pull in to the kerb.
      riderLane = net.lanes.find((l) => l.road === net!.route && l.dir === 1) ?? null;
      const route = net.route;
      const endP = at(route.pts, route.cum, route.len);
      const lx = endP.dz;
      const lz = -endP.dx;
      // The restaurant entrance; where no building stands near the start, a small takeaway counter.
      {
        const sp = at(route.pts, route.cum, 0);
        const slx = sp.dz;
        const slz = -sp.dx;
        pickupDoor = bld.pickupDoor;
        const restaurantName = o.tracking().restaurant?.name ?? 'Restaurant';
        if (pickupDoor) {
          // The restaurant's own name above its entrance (over the generic shop sign).
          const board = nameBoard(restaurantName, 4.2);
          board.position.set(pickupDoor.x + pickupDoor.nx * 0.2, 3.75, pickupDoor.z + pickupDoor.nz * 0.2);
          board.rotation.y = Math.atan2(pickupDoor.nx, pickupDoor.nz);
          world.add(board);
        } else {
          const off = route.hw + route.sw + 2.6;
          pickupDoor = { x: sp.x + slx * off + sp.dx * 3, z: sp.z + slz * off + sp.dz * 3, nx: -slx, nz: -slz };
          world.add(takeawayCounter(pickupDoor, restaurantName));
          // The counter is solid for the camera (and scatter) like any building: 3.8 × 2.8 m, 3.1 m tall.
          const pd = pickupDoor;
          const cx = pd.x - pd.nx * 1.4;
          const cz = pd.z - pd.nz * 1.4;
          const ring = ([[-1.9, -1.4], [1.9, -1.4], [1.9, 1.4], [-1.9, 1.4]] as const).map(([u, v]) => [cx + pd.nz * u + pd.nx * v, cz - pd.nx * u + pd.nz * v] as [number, number]);
          bld.solids.push({ ring, top: 3.15, minX: Math.min(...ring.map((p) => p[0])), maxX: Math.max(...ring.map((p) => p[0])), minZ: Math.min(...ring.map((p) => p[1])), maxZ: Math.max(...ring.map((p) => p[1])) });
          solids = new SolidGrid(bld.solids);
        }
      }
      setDoorOpen = bld.door ? bld.setDoorOpen : null;
      door = bld.door ?? { x: endP.x + lx * (route.hw + route.sw + 3), z: endP.z + lz * (route.hw + route.sw + 3), nx: -lx, nz: -lz };

      // The rider's path along the left lane of the route road, and its stop lines in path stations.
      // Road cap = V_CATCH (55 km/h), not the 40 km/h average: the server's pace already averages in
      // signals, bends and traffic, so a 40 km/h cap kept the rider permanently behind it (it could
      // never make up a red light). Cruising still targets the server's pace; only catching up goes faster.
      path = buildRiderPath(route.pts, route.hw, V_CATCH);
      if (riderLane) {
        // Lane ↔ path stations by local projection (not one global ratio: that drifts metres on curves
        // and parked the scooter on the zebra); the stop lines and the lead car use the same map.
        laneMap = stationMap(riderLane.pts, riderLane.cum, path);
        pathStops = riderLane.stops.map((st, i) => ({ l: laneMap!.toPath(st.s), junction: st.junction, phaseA: st.phaseA, id: i }));
      }
      const tr = o.tracking();
      signalsTuned = tuneSignals(tr);
      if (new URLSearchParams(location.search).has('streetdebug'))
        Object.assign((window as unknown as { __streetData: object }).__streetData, { path, pathStops: pathStops.map((p, i) => ({ l: p.l, j: p.junction.id, lOldRatio: riderLane ? riderLane.stops[i]!.s * (path!.len / Math.max(1, riderLane.len)) : null })), crossings: net.crossings.filter((c) => c.road === net!.route).map((c) => ({ j: c.junction.id, a: c.a, b: c.b })), routeModel: { version: rm.version, len: rm.len, totalKm: rm.totalKm, turns: rm.turns, bounds: rm.bounds } });

      const seed = hashStr(tr.order_id);
      const plan = planScatter(net, bld, solids, seed, lite);
      // [city] dev-only overlays (?streetdebug=overlay); builds nothing without ?streetdebug.
      const dbg = attachDebugOverlay(world, { net, bld, route: routeLocal, rider: rider.root, blockers: plan.blockers, access: routeLocal.length ? [{ x: routeLocal[routeLocal.length - 1]![0], z: routeLocal[routeLocal.length - 1]![1], label: 'route end' }] : [], view: { renderer, camera }, vendors: plan.vendors });
      if (dbg) disposers.push(dbg.dispose);
      addScatter(plan, world, isAlive, lite).then((layer) => {
        missing.push(...layer.missing);
        scatterLayer = layer;
      });
      buildSignals(net)
        .then((s) => {
          if (!alive) return s.dispose();
          signals = s;
          world.add(s.group);
          disposers.push(s.dispose);
        })
        .catch(() => missing.push('traffic-light'));
      buildTraffic(net, seed, lite, isAlive)
        .then((tf) => {
          if (!alive) return tf.dispose();
          traffic = tf;
          world.add(tf.group);
          disposers.push(tf.dispose);
        })
        .catch(() => missing.push('vehicles'));
      buildPedestrians(net, bld, seed, lite, isAlive, warm)
        .then((p) => {
          if (!alive) return p.dispose();
          peds = p;
          world.add(p.group);
          disposers.push(p.dispose);
        })
        .catch(() => missing.push('pedestrians'));

      loadMs = Math.round(performance.now() - t0);
      timing.built = loadMs;
      const thin = d.roads.length === 0 ? 'Street data could not be loaded; showing the route only.' : d.buildings.length === 0 ? 'Building data could not be loaded; showing roads only.' : undefined;
      o.onStatus({ status: 'ready', notice: thin });
    } catch (err) {
      o.onStatus({ status: 'error', message: `The street scene could not be built (${String(err).slice(0, 120)}).` });
    }
  }

  /**
   * Simulated signal timing on the route (open data rarely maps signal timing here). Half of the
   * route's signals are green when the server's rider reaches them; the other half are red with 6–10 s
   * left, so the displayed rider visibly stops and waits a little, without falling far behind the
   * server. Deterministic per route and junction.
   */
  function tuneSignals(tr: Tracking): boolean {
    if (!net) return false;
    const start = tr.ride_starts_at ?? tr.dispatched_at;
    const arr = rm.arrivalMs(tr);
    if (!start || arr === null || !Number.isFinite(arr)) return false;
    const t0 = Date.parse(start);
    const riding = { ...tr, state: 'in_transit' as const, rider: null };
    for (const j of net.junctions) {
      if (!j.signal) continue;
      const arm = j.arms.find((a) => a.road === net!.route);
      if (!arm) continue;
      const f = arm.s / Math.max(1, net.route.len);
      let lo = t0;
      let hi = arr;
      for (let k = 0; k < 40; k++) {
        const mid = (lo + hi) / 2;
        if ((rm.fracAt(riding, 0, mid) ?? 0) < f) lo = mid;
        else hi = mid;
      }
      const tArr = lo / 1000;
      // No red in the last 75 s of the server's ride: a wait there could not be made up within a
      // scooter's limits before the server's rider reaches the door (and the hand-over starts).
      const red = hashStr(`${j.id}:${rm.version}`) % 2 === 0 && arr / 1000 - tArr > 75;
      // The rider's approach (route leg from its lower-s side) may run in phase A or B (network.approachPhaseA).
      const pa = approachPhaseA(j, net.route, arm.s, arm.r, -1);
      const u = (red ? 40 - (6 + ((j.id * 7) % 5)) : 5) + (pa ? 0 : 20);
      j.offset = u - (((tArr % 40) + 40) % 40);
    }
    return true;
  }

  // ── Camera (camera.ts) and the one simulation clock (simClock.ts) ──
  const cam = new CameraRig(camera, renderer.domElement);
  const clock = new SimClock(o.timeScale);
  const debug = new URLSearchParams(location.search).has('streetdebug');

  // ── Frame loop ──
  let lean = 0;
  let heading = 0;
  let headingInit = false;
  let raf = 0;
  let fps = 60;
  let quality = initialQuality(pixelRatio, sun.shadow.mapSize.x);
  let statsAt = 0;
  let riderAt = 0;
  let phase = '';
  let snap: MotionSnapshot | null = null;
  let logAt = 0;
  const motionLog: Array<[number, number, number, number, string]> = [];
  if (debug) (window as unknown as { __streetMotionLog?: unknown }).__streetMotionLog = motionLog;
  const focus = new THREE.Vector3();
  const ahead = new THREE.Vector3();
  const hand = new THREE.Vector3();
  const subjectPos = new THREE.Vector3();
  const rx = rider as typeof rider & RiderExtras;
  let stillFor = 0;
  let doorLate = -1;
  let rodeIntoDoor = false;
  const tl = () => traffic as (Traffic & TrafficLead) | null;

  const walk = (h: Human, from: V2, to: V2, u: number, metresBase = 0) => {
    const k = Math.max(0, Math.min(1, u));
    const x = from[0] + (to[0] - from[0]) * k;
    const z = from[1] + (to[1] - from[1]) * k;
    const len = Math.hypot(to[0] - from[0], to[1] - from[1]);
    h.root.position.set(x, KERB, z);
    if (len > 0.01) h.root.rotation.y = Math.atan2(to[0] - from[0], to[1] - from[1]);
    if (k > 0 && k < 1) h.pose([{ clip: 'walk_neutral', time: h.walkTime('walk_neutral', metresBase + len * k), weight: 1 }]);
    else h.pose([{ clip: 'idle_neutral', time: performance.now() / 1000, weight: 1 }]);
  };
  // [city] walk the kerb-to-door path around buildings (buildings.accessPath); `back` walks it door → kerb.
  const walkPath = (h: Human, kerb: V2, doorFront: V2, n: V2, u: number, back = false) => {
    const path = solids ? accessPath(kerb, doorFront, n, solids) : [kerb, doorFront];
    const leg = pathLeg(back ? [...path].reverse() : path, u);
    walk(h, leg.from, leg.to, leg.k, leg.before);
  };

  /** Rider pose on the path at station l: lane centre + kerb pull-in at the ends + lane split. */
  const poseAt = (p: RiderPath, l: number, split: number) => {
    const c = p.pose(l);
    const end = p.endLat(l);
    const pull = p.kerbLat > 0 ? end / p.kerbLat : 0;
    const lat = end + p.splitLat * split * (1 - pull);
    return { x: c.x + c.dz * lat, z: c.z - c.dx * lat, dx: c.dx, dz: c.dz, k: c.k, lat };
  };
  const threeHeading = (dx: number, dz: number) => Math.atan2(-dx, -dz); // facing −Z

  const loop = () => {
    raf = requestAnimationFrame(loop);
    const tick = clock.tick();
    const now = performance.now();
    const realDt = Math.min(0.1, tick.realDt);
    const dt = tick.dt;
    if (tick.realDt > 0) fps += (1 / Math.max(1e-3, tick.realDt) - fps) * 0.05;
    const tr = o.tracking();
    const off = o.offsetMs();
    const nowMs = Date.now();
    const serverT = (nowMs + off) / 1000;
    const simulated = (tr as Tracking & { simulated?: boolean }).simulated !== false;
    // The ride has started (the displayed rider keeps riding to the door even after the server's own
    // timing has it there: the hand-over below waits for the scooter to actually park).
    const moving = tr.state === 'in_transit' || tr.state === 'arriving' || tr.state === 'at_door' || tr.state === 'delivered';
    if (!signalsTuned && net) signalsTuned = tuneSignals(tr);

    // ── The authority: where the server says the rider is (same maths as the overview map) ──
    const frac = rm.fracAt(tr, off, nowMs) ?? 0;
    const route = net?.route;
    let rxp: number;
    let rzp: number;
    let speed = 0;
    let curv = 0;
    if (route && path) {
      const p = path;
      const lAuth = frac * p.len;
      const f0 = rm.fracAt(tr, off, nowMs - 500) ?? frac;
      const f1 = rm.fracAt(tr, off, nowMs + 500) ?? frac;
      const vAuth = Math.max(0, (f1 - f0) * p.len);
      const arr = rm.arrivalMs(tr);
      const tRem = arr !== null && Number.isFinite(arr) ? (arr - nowMs - off) / 1000 : null;
      const lane = riderLane;
      const lm = laneMap;
      const trf = tl();
      const env: MotionEnv = {
        lAuth,
        vAuth,
        tRem,
        moving,
        simulated,
        len: p.len,
        vLimit: p.vLimit,
        stopAhead: (l) => {
          for (const st of pathStops) {
            if (st.l < l) continue;
            const state = signalState(st.junction, st.phaseA, serverT);
            return { l: st.l, state, redLeft: redLeft(st.junction, st.phaseA, serverT), id: st.id };
          }
          return null;
        },
        lead: trf && lane && typeof trf.lead === 'function' ? (lFront, range) => trf.lead!(lane, lm ? lm.toLane(lFront) : lFront, range) : undefined,
        busy: (l, fwd) => (trf && lane ? trf.laneBusy(lane, lm ? lm.toLane(l) : l, fwd) : false),
        canFilter: p.hw >= 3,
      };
      if (tick.gap) {
        // Background tab / sleep: jump forward to the server's position (never backwards), camera cut.
        motion.resync(Math.max(motion.l, lAuth), vAuth, p.len);
        cam.snap();
      } else motion.update(dt, tick.steps, env);

      const ps = poseAt(p, motion.l, motion.split);
      rxp = ps.x;
      rzp = ps.z;
      // Heading: path tangent, a short look-ahead, and the lateral drift (lane split, kerb pull-in),
      // so the scooter always points where it actually goes and never slides sideways.
      const la = Math.max(1, motion.v * 0.25);
      const pa = poseAt(p, Math.min(p.len, motion.l + la), motion.split);
      const pb = poseAt(p, Math.max(0, motion.l - 0.5), motion.split);
      let hx = pa.x - pb.x;
      let hz = pa.z - pb.z;
      const lateralRate = motion.latSlope * p.splitLat;
      hx += ps.dz * lateralRate * (la + 0.5);
      hz += -ps.dx * lateralRate * (la + 0.5);
      const hl = Math.hypot(hx, hz);
      if (hl > 1e-6) {
        hx /= hl;
        hz /= hl;
      } else {
        hx = ps.dx;
        hz = ps.dz;
      }
      const want = threeHeading(hx, hz);
      if (!headingInit || tick.gap) {
        heading = want;
        headingInit = true;
      } else heading += angleDelta(heading, want) * damp(12, dt);
      speed = motion.v;
      curv = ps.k;
      snap = {
        t: clock.time, l: motion.l, v: motion.v, a: motion.a, lAuth, vAuth, lag: motion.lag, budget: motion.budget, tRem,
        state: motion.state, stopReason: motion.stopReason, vPace: motion.vPace, vTarget: motion.vTarget, split: motion.split, filtering: motion.filtering, simulated, x: rxp, z: rzp, heading, len: p.len,
        camera: cam.state(), stats: motion.stats,
      };
      if (debug && clock.time - logAt >= 0.25) {
        logAt = clock.time;
        motionLog.push([Math.round(clock.time * 100) / 100, Math.round(motion.l * 10) / 10, Math.round(lAuth * 10) / 10, Math.round(motion.v * 100) / 100, motion.state]);
        if (motionLog.length > 6000) motionLog.splice(0, 1000);
      }
    } else {
      // Before the street is built: on the route line at the server's position.
      const p = along(routeLL, rm.cumKm, frac).point;
      [rxp, rzp] = local(p[0], p[1]);
      if (!headingInit) heading = 0;
    }
    // Lean into turns: tan(lean) = v²·κ / g, subtle, smoothed.
    const wantLean = THREE.MathUtils.clamp(Math.atan((speed * speed * curv) / 9.81), -0.3, 0.3);
    lean += (wantLean - lean) * damp(5, dt);
    // ── Hand-over clock, gated on the displayed scooter actually being parked at the door ──
    // The server's clock starts when ITS rider arrives; ours may still be riding (a red light, a
    // queue). The door scene then starts when the scooter parks, shifted by how late it was, so nobody
    // knocks while the scooter is still a street away. A page opened after the fact shows it as done.
    const hServer = handoverClock(tr, off);
    const atDoor = !path || motion.l >= path.len - 0.05;
    if (hServer === null) {
      doorLate = 0;
      rodeIntoDoor = false;
    } else if (!atDoor) rodeIntoDoor = true;
    else if (rodeIntoDoor && doorLate < 0) doorLate = Math.max(0, hServer);
    const hGate = hServer === null ? null : !atDoor ? null : rodeIntoDoor ? hServer - Math.max(0, doorLate) : hServer;
    if (hServer === null || !atDoor) doorLate = -1;
    rider.root.position.set(rxp, 0, rzp);
    rider.root.rotation.y = heading;
    rider.lean.rotation.z = -lean;
    if (typeof rx.update === 'function') {
      // Pose state on the same server clocks as the pickup / hand-over choreography below: get off
      // before the rider walks away (pickup 1–3 s, door 1–3 s), get on after they come back (pickup
      // 27–29.5 s, door 33.5–36 s), a foot on the road whenever the scooter stands still. While the
      // walking figure is out, the rig stays at the end of getting off (under `body`, hidden with it).
      if (typeof rx.setPose === 'function') {
        const pk0 = pickupClock(tr, off);
        const h0 = hGate;
        const atPickup = pk0 !== null && pk0 < PICKUP_SECONDS && tr.state === 'at_restaurant';
        stillFor = speed < 0.3 ? stillFor + dt : speed > 0.8 ? 0 : stillFor;
        const still = stillFor > 0.35 ? 'stopped' : 'riding';
        const t0 = now / 1000;
        if (atPickup && pk0 >= 1 && pk0 < 3) rx.setPose('dismounting', { progress: (pk0 - 1) / 2, t: t0 });
        else if (atPickup && pk0 >= 3 && pk0 < 27) rx.setPose('dismounting', { progress: 1, t: t0 });
        else if (atPickup && pk0 >= 27) rx.setPose('mounting', { progress: Math.min(1, (pk0 - 27) / 2.5), t: t0 });
        else if (!atPickup && h0 !== null && h0 >= 1 && h0 < 3) rx.setPose('dismounting', { progress: (h0 - 1) / 2, t: t0 });
        else if (!atPickup && h0 !== null && h0 >= 3 && h0 < 33.5) rx.setPose('dismounting', { progress: 1, t: t0 });
        else if (!atPickup && h0 !== null && h0 >= 33.5 && h0 < 36) rx.setPose('mounting', { progress: (h0 - 33.5) / 2.5, t: t0 });
        else rx.setPose(still, { t: t0 });
      }
      rx.update(dt, { speed, steer: Math.atan(1.3 * curv), lean, braking: motion.braking });
    } else {
      if (speed > 0) for (const w of rider.wheels) w.rotation.x -= (speed * dt) / 0.24;
      rider.poseSeated(now / 1000, true);
    }

    // ── Restaurant pickup, on the server's pickup clock ──
    const pk = pickupClock(tr, off);
    const pickingUp = pk !== null && pk < PICKUP_SECONDS && tr.state === 'at_restaurant';
    // ── Doorstep hand-over, on the server's hand-over clock ──
    const h = hGate;
    let walkTarget: THREE.Object3D | null = null;
    phase = tr.state;
    if (staff && !pickingUp) staff.root.visible = false;
    // The kerb side of the parked scooter, beside the delivery box (left of its heading: keep left).
    const kerbSide = (): V2 => {
      // Where the rider stands after getting off (the rig's side spot), so the walk starts where the dismount ended.
      const ss = rx.sideSpot?.();
      if (ss) return [ss.position.x, ss.position.z];
      const kx = rider.root.position.x;
      const kz = rider.root.position.z;
      return [kx + -Math.cos(heading) * 0.85 + Math.sin(heading) * 0.55, kz + Math.sin(heading) * 0.85 + Math.cos(heading) * 0.55];
    };
    const boxTop = () => {
      const b = rx.boxAnchor?.();
      if (b instanceof THREE.Vector3) return b.clone();
      if (b) return b.getWorldPosition(new THREE.Vector3());
      return rider.root.localToWorld(new THREE.Vector3(0, 1.2, 0.76));
    };
    if (pickingUp && pickupDoor && walkerPartner && route) {
      const pd = pickupDoor;
      const wp = walkerPartner;
      const entrance: V2 = [pd.x + pd.nx * 1.0, pd.z + pd.nz * 1.0];
      const counter: V2 = [pd.x + pd.nx * 0.35, pd.z + pd.nz * 0.35];
      const side = kerbSide();
      const faceDoor = Math.atan2(-pd.nx, -pd.nz);
      const onFoot = pk >= 3 && pk < 27;
      rider.body.visible = !onFoot;
      wp.root.visible = onFoot;
      if (staff) {
        staff.root.visible = pk >= 7 && pk < 21;
        staff.root.position.set(counter[0], KERB, counter[1]);
        staff.root.rotation.y = Math.atan2(pd.nx, pd.nz);
        staff.pose([{ clip: pk >= 10 && pk < 15 ? 'documents_take' : 'idle_neutral', time: pk >= 10 ? pk - 10 : pk, weight: 1 }]);
      }
      if (pk < 3) phase = 'arriving at the restaurant';
      else if (pk < 9) {
        phase = 'walking in';
        walkPath(wp, side, entrance, [pd.nx, pd.nz], (pk - 3.3) / 5.4); // [city]
      } else if (pk < 17) {
        phase = 'collecting the order';
        wp.root.position.set(entrance[0], KERB, entrance[1]);
        wp.root.rotation.y = faceDoor;
        wp.pose([{ clip: pk < 15 ? 'documents_take' : 'hold_bag_idle', time: pk - 9, weight: 1 }]);
      } else if (pk < 23) {
        phase = 'walking out with the order';
        walkPath(wp, side, entrance, [pd.nx, pd.nz], (pk - 17.3) / 5.4, true); // [city]
      } else {
        phase = pk < 27 ? 'loading the delivery box' : 'setting off';
        wp.root.position.set(side[0], KERB, side[1]);
        wp.root.rotation.y = heading + Math.PI / 2;
        wp.pose([{ clip: 'hold_bag_idle', time: pk - 23, weight: 1 }]);
      }
      // The bag: with the staff until they hand it over, then in the rider's hand, then into the box.
      bag.visible = pk >= 7 && pk < 26;
      if (bag.visible) {
        if (pk < 12.5 && staff) {
          staff.handR.getWorldPosition(hand);
          bag.position.copy(hand);
          bag.rotation.y = staff.root.rotation.y;
        } else if (pk < 23) {
          wp.handR.getWorldPosition(hand);
          bag.position.copy(hand);
          bag.rotation.y = wp.root.rotation.y;
        } else {
          wp.handR.getWorldPosition(hand);
          bag.position.copy(hand).lerp(boxTop(), THREE.MathUtils.smoothstep(pk, 23.5, 25.8));
          bag.rotation.y = heading;
        }
      }
      if (onFoot) walkTarget = wp.root;
      if (customer) customer.root.visible = false;
    } else if (h !== null && door && walkerPartner && route) {
      // Where each person stands: the customer on the step in the doorway; the rider beside it on the
      // handle side, clear of the leaf (which swings out on the hinge side) and of the customer.
      const tx = -door.nz;
      const tz = door.nx;
      const doorFront: V2 = [door.x + door.nx * 0.9 + tx * 0.65, door.z + door.nz * 0.9 + tz * 0.65];
      const inside: V2 = [door.x - door.nx * 0.6, door.z - door.nz * 0.6];
      const step: V2 = [door.x + door.nx * 0.45, door.z + door.nz * 0.45];
      const faceDoor = Math.atan2(door.x - doorFront[0], door.z - doorFront[1]);
      const faceCustomer = Math.atan2(step[0] - doorFront[0], step[1] - doorFront[1]);
      // From the scooter as it actually stands (it is parked at the kerb by now).
      const side = kerbSide();
      const wp = walkerPartner;
      // Off the scooter 1–3 s, walk 3–9.5, knock, the door opens 11–12.3 and the customer steps out;
      // hand-over 17–22; the customer goes back in and the door closes 27–28.8; the rider walks back
      // 29–33.5 and gets on 33.5–36 (the end of the server's schedule).
      const showPartner = h >= 3 && h < 33.5;
      rider.body.visible = !showPartner;
      wp.root.visible = showPartner;
      setDoorOpen?.(h < 11 ? 0 : h < 12.3 ? THREE.MathUtils.smoothstep(h, 11, 12.3) : h < 27 ? 1 : 1 - THREE.MathUtils.smoothstep(h, 27, 28.8));
      if (customer) customer.root.visible = h >= 12.1 && h < 27;
      bag.visible = h >= 3 && h < 27;
      if (h < 3) phase = 'parking';
      else if (h < 10) {
        phase = 'walking_to_door';
        walkPath(wp, side, doorFront, [door.nx, door.nz], (h - 3.5) / 6); // [city]
      } else if (h < 17) {
        phase = h < 11 ? 'at the door' : h < 12.3 ? 'door opening' : 'customer coming out';
        wp.root.position.set(doorFront[0], KERB, doorFront[1]);
        wp.root.rotation.y = h < 12.3 ? faceDoor : faceCustomer;
        wp.pose([{ clip: h < 11 ? 'knock_door' : 'hold_bag_idle', time: h - 10, weight: 1 }]);
      } else if (h < 22) {
        phase = 'handing over';
        wp.root.position.set(doorFront[0], KERB, doorFront[1]);
        wp.root.rotation.y = faceCustomer;
        wp.pose([{ clip: 'documents_take', time: h - 17, weight: 1 }]);
      } else if (h < 29) {
        phase = h < 27 ? 'order received' : 'door closing';
        wp.root.position.set(doorFront[0], KERB, doorFront[1]);
        wp.root.rotation.y = faceCustomer + Math.PI;
        wp.pose([{ clip: 'idle_neutral', time: h, weight: 1 }]);
      } else if (h < 33.5) {
        phase = 'rider leaving';
        walkPath(wp, side, doorFront, [door.nx, door.nz], (h - 29) / 4.5, true); // [city]
      }
      if (customer && customer.root.visible) {
        const c = customer;
        if (h < 17) walk(c, inside, step, (h - 12.1) / 3.6);
        else if (h < 22) {
          c.root.position.set(step[0], KERB, step[1]);
          c.root.rotation.y = Math.atan2(doorFront[0] - step[0], doorFront[1] - step[1]);
          c.pose([{ clip: 'documents_take', time: h - 17, weight: 1 }]);
        } else walk(c, step, inside, (h - 22.5) / 4);
      }
      // The bag: out of the box into the rider's right hand, then into the customer's.
      const holder = h < 19.5 ? wp : customer;
      if (holder && bag.visible) {
        holder.handR.getWorldPosition(hand);
        if (h < 4.2) bag.position.copy(boxTop()).lerp(hand, THREE.MathUtils.smoothstep(h, 3, 4.2));
        else bag.position.copy(hand);
        bag.rotation.y = holder.root.rotation.y;
      }
      if (showPartner) walkTarget = wp.root;
    } else {
      rider.body.visible = true;
      if (walkerPartner) walkerPartner.root.visible = false;
      if (customer) customer.root.visible = false;
      bag.visible = false;
    }

    // ── Simulation (one clock: the same dt, in bounded chunks, for traffic and people) ──
    const subject = walkTarget ?? rider.root;
    focus.copy(subject.position);
    if (path) {
      const p = path.pose(Math.min(path.len, motion.l + 90));
      ahead.set(p.x, 0, p.z);
    } else ahead.copy(focus);
    // The DISPLAYED rider (riding, or parked at the kerb for the pickup and hand-over) blocks their
    // lane: traffic queues behind rather than driving through the scooter, crossing traffic yields.
    const obstacle =
      riderLane && path
        ? {
            lane: riderLane,
            s: laneMap ? laneMap.toLane(motion.l) : motion.l * (riderLane.len / Math.max(1, path.len)),
            x: rider.root.position.x,
            z: rider.root.position.z,
            hx: -Math.sin(heading),
            hz: -Math.cos(heading),
            speed: Math.max(0, motion.v),
            parked: motion.v < 0.3 && (pickingUp || h !== null),
          }
        : null;
    if (tick.gap) {
      traffic?.update(0.016, serverT, focus, obstacle);
      peds?.update(0.016, focus, ahead, serverT);
    } else {
      for (let rem = dt; rem > 1e-6; rem -= 0.1) {
        const c = Math.min(0.1, rem);
        traffic?.update(c, serverT, focus, obstacle);
        peds?.update(c, focus, ahead, serverT);
      }
    }
    signals?.update(serverT);

    // ── Camera ──
    const walking = walkTarget !== null;
    subjectPos.copy(focus);
    let headingAhead = heading;
    if (path && !walking) {
      const pa = path.pose(Math.min(path.len, motion.l + 14 + speed * 1.2));
      headingAhead = threeHeading(pa.dx, pa.dz);
    }
    // Done when our own door scene has played out, or the server says delivered and our scooter is
    // parked with no scene to play (a page opened after the hand-over).
    const handoverDone = (h !== null && h >= 33.5) || (tr.state === 'delivered' && atDoor && (h === null || !rodeIntoDoor));
    cam.update(realDt, {
      subject: subjectPos,
      walking,
      heading: walking ? walkTarget!.rotation.y + Math.PI : heading, // rider faces −Z; people face +Z
      headingAhead: walking ? walkTarget!.rotation.y + Math.PI : headingAhead,
      speed,
      scene: handoverDone ? 'completed' : pickingUp ? 'pickup' : h !== null ? 'arrival' : 'ride',
      solidTop: solids ? (x, z, r) => solids!.hit(x, z, r) : undefined,
    });
    traffic?.occlude(camera.position, cam.focusPoint());
    scatterLayer?.update(camera.position, cam.focusPoint());

    // Sun shadows follow the subject.
    sun.target.position.copy(focus);
    sun.position.copy(focus).addScaledVector(SUN_DIR, 120);
    renderer.render(scene, camera);

    // Adaptive quality (quality.ts): step the cost down while the frame rate stays low.
    const q = stepQuality(quality, fps, realDt);
    if (q !== quality) {
      if (q.pixelRatio !== quality.pixelRatio) renderer.setPixelRatio(q.pixelRatio);
      if (q.shadowMap !== quality.shadowMap) {
        sun.shadow.mapSize.set(q.shadowMap, q.shadowMap);
        sun.shadow.map?.dispose();
        sun.shadow.map = null;
      }
      if (q.shadows !== quality.shadows) {
        renderer.shadowMap.enabled = q.shadows;
        scene.traverse((m) => {
          const mat = (m as THREE.Mesh).material;
          if (mat) for (const x of Array.isArray(mat) ? mat : [mat]) x.needsUpdate = true;
        });
      }
      if (q.pixelRatio !== quality.pixelRatio || q.shadowMap !== quality.shadowMap || q.shadows !== quality.shadows) {
        console.info(`[street] quality: pixel ratio ${q.pixelRatio}, shadow map ${q.shadowMap}, shadows ${q.shadows ? 'on' : 'off'} (${fps.toFixed(0)} fps)`);
      }
      quality = q;
    }

    if (o.onRider && now - riderAt > 100) {
      riderAt = now;
      const rp = rider.root.position;
      const ll = rm.frame.toLngLat(rp.x, rp.z);
      const len = path ? path.len : 0;
      const l = path ? motion.l : 0;
      let signal: RiderFix['signal'] = null;
      if (path) {
        const st = pathStops.find((p) => p.l >= l + FRONT - 1);
        if (st) signal = { id: st.junction.id, state: signalState(st.junction, st.phaseA, serverT), distM: st.l - (l + FRONT) };
      }
      o.onRider({
        lng: ll[0],
        lat: ll[1],
        frac: len > 0 ? Math.min(1, l / len) : frac,
        remainingM: len > 0 ? Math.max(0, len - l) : Math.max(0, (1 - frac) * rm.totalKm * 1000),
        speed,
        state: motion.state,
        stopReason: motion.stopReason,
        paceMps: motion.vPace,
        targetMps: motion.vTarget,
        sceneDone: handoverDone,
        signal,
      });
    }
    if (now - statsAt > 1000) {
      statsAt = now;
      const info = renderer.info;
      const stats: StreetStats = {
        fps: Math.round(fps),
        drawCalls: info.render.calls,
        triangles: info.render.triangles,
        geometries: info.memory.geometries,
        textures: info.memory.textures,
        vehiclesVisible: traffic?.count() ?? 0,
        pedestriansVisible: peds?.count() ?? 0,
        roads: net?.roads.length ?? 0,
        buildings: bld?.solids.length ?? 0,
        junctions: net?.junctions.length ?? 0,
        signals: net?.junctions.filter((j) => j.signal).length ?? 0,
        loadMs,
        missing: [...new Set(missing)],
        phase,
        quality: `${quality.pixelRatio}x · shadows ${quality.shadows ? quality.shadowMap : 'off'}`,
        rider: (() => {
          if (!path) return 'rider: street not built';
          const st = pathStops.find((q) => q.l >= motion.l + FRONT - 1);
          const sig = st ? `#${st.junction.id} ${signalState(st.junction, st.phaseA, (Date.now() + o.offsetMs()) / 1000)} in ${(st.l - motion.l - FRONT).toFixed(1)} m · brake ${((motion.v * motion.v) / (2 * B_COMF)).toFixed(1)} m` : 'none';
          return `rider ${motion.state} · stop ${motion.stopReason ?? 'none'} · ${(motion.v * 3.6).toFixed(0)}/${(motion.vTarget * 3.6).toFixed(0)} km/h (pace ${(motion.vPace * 3.6).toFixed(0)}) · a ${motion.a.toFixed(2)}
ℓ ${motion.l.toFixed(0)}/${path.len.toFixed(0)} m · lat ${motion.split.toFixed(2)} · server ahead ${motion.lag.toFixed(0)} m · reds ${motion.stats.redStops}
signal ${sig}`;
        })(),
      };
      (window as unknown as { __street?: StreetStats }).__street = stats;
      o.onStats?.(stats);
    }
  };
  raf = requestAnimationFrame(loop);

  const ro = new ResizeObserver(() => {
    camera.aspect = el.clientWidth / Math.max(1, el.clientHeight);
    camera.updateProjectionMatrix();
    renderer.setSize(el.clientWidth, el.clientHeight);
  });
  ro.observe(el);

  const api: StreetEngine = {
    setCameraMode: (m) => cam.setMode(m),
    getCameraMode: () => cam.state(),
    setMode: (m) => cam.setMode(m),
    recenter: () => cam.recenter(),
    motion: () => snap,
    dispose: () => {
      alive = false;
      cancelAnimationFrame(raf);
      ro.disconnect();
      cam.dispose();
      for (const d of disposers) d();
      rider.dispose();
      walkerPartner?.dispose();
      customer?.dispose();
      world.traverse((obj) => {
        const m = obj as THREE.Mesh;
        if (m.isMesh && !(m as unknown as THREE.InstancedMesh).isInstancedMesh) m.geometry?.dispose();
        if ((m as unknown as THREE.InstancedMesh).isInstancedMesh) (m as unknown as THREE.InstancedMesh).dispose();
      });
      bag.traverse((obj) => {
        const m = obj as THREE.Mesh;
        if (m.isMesh) {
          m.geometry.dispose();
          (m.material as THREE.MeshStandardMaterial).map?.dispose();
          (m.material as THREE.Material).dispose();
        }
      });
      disposeTextures();
      disposeAssets();
      sky.dispose();
      envTex.dispose();
      pmrem.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      if (debug) delete (window as unknown as { __streetEngine?: StreetEngine }).__streetEngine;
    },
  };
  if (debug) (window as unknown as { __streetEngine?: StreetEngine }).__streetEngine = api;
  return api;
}

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
