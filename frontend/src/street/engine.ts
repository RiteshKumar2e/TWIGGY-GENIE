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
import { along, cumulativeKm, distanceAtProgress, liveProgress, timeProfile, type LngLat } from '../lib/route';
import { handoverClock } from '../lib/handover';
import { PICKUP_SECONDS, pickupClock } from '../lib/pickup';
import { buildRider } from '../components/riderModel';
import { customerHumanId, loadHuman, warmUp, type Human } from '../components/humans';
import type { DataResult } from './data.worker';
import { CORRIDOR, loadStreetData } from './streetData';
import { at, buildNetwork, type Lane, type Network, type V2 } from './network';
import { buildRoads, KERB } from './roads';
import { buildBuildings, type BuildingsResult } from './buildings';
import { addScatter, planScatter, SolidGrid } from './scatter';
import { buildTraffic, type Traffic } from './traffic';
import { buildSignals, type Signals } from './signals';
import { buildPedestrians, type Pedestrians } from './pedestrians';
import { pbr, disposeTextures } from './materials';
import { disposeAssets } from './assets';

export type CameraMode = 'follow' | 'free';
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
}
export interface StreetOptions {
  el: HTMLElement;
  tracking: () => Tracking;
  offsetMs: () => number;
  customerKind: 'man' | 'woman' | 'neutral';
  onStatus: (s: { status: 'loading' | 'ready' | 'error'; message?: string; notice?: string }) => void;
  onStats?: (s: StreetStats) => void;
}
export interface StreetEngine {
  setMode: (m: CameraMode) => void;
  recenter: () => void;
  dispose: () => void;
}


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
  if (new URLSearchParams(location.search).has('streetdebug')) (window as unknown as { __streetScene?: THREE.Scene }).__streetScene = scene;
  const sky = skyTexture();
  scene.background = sky;
  scene.fog = new THREE.Fog('#d3dde5', 140, lite ? 380 : 560);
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

  const camera = new THREE.PerspectiveCamera(55, el.clientWidth / Math.max(1, el.clientHeight), 0.15, 900);
  camera.position.set(0, 30, 30);

  // ── Route in local metres (origin at the delivery address) ──
  const t = o.tracking();
  const routeLL = (t.route?.coordinates ?? []) as LngLat[];
  const origin = routeLL.at(-1) ?? [t.destination?.lng ?? 0, t.destination?.lat ?? 0];
  const mx = 111320 * Math.cos((origin[1] * Math.PI) / 180);
  const mz = 110540;
  const local = (lng: number, lat: number): V2 => [(lng - origin[0]) * mx, -(lat - origin[1]) * mz];
  const routeLocal = routeLL.map(([a, b]) => local(a, b));
  const cumKm = cumulativeKm(routeLL);
  const profile = timeProfile(routeLL, cumKm);
  const totalKm = cumKm.at(-1) ?? 0;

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
  // Lane filtering: 0 in the lane centre, 1 on the lane line when passing slower traffic.
  let split = 0;
  let scatterLayer: { update: (c: THREE.Vector3) => void } | null = null;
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
  let park = { x: 0, z: 0, hx: 0, hz: -1, lx: 0, lz: 0 };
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
      const kerbLat = route.hw - 0.75;
      park = { x: endP.x + lx * kerbLat, z: endP.z + lz * kerbLat, hx: endP.dx, hz: endP.dz, lx, lz };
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
        }
      }
      door = bld.door ?? { x: endP.x + lx * (route.hw + route.sw + 3), z: endP.z + lz * (route.hw + route.sw + 3), nx: -lx, nz: -lz };

      // Signals on the route turn green for the rider's road as the rider arrives (the rider's timing is
      // the server's; it cannot wait at a red light without disagreeing with the map and the ETA).
      const tr = o.tracking();
      const rideStart = tr.ride_starts_at ?? tr.dispatched_at;
      const dispatched = rideStart ? Date.parse(rideStart) / 1000 : null;
      for (const j of net.junctions) {
        if (!j.signal) continue;
        const arm = j.arms.find((a) => a.road === route);
        if (!arm || dispatched === null || !tr.leg_seconds) continue;
        const km = (arm.s / Math.max(1, route.len)) * totalKm;
        let lo = 0;
        let hi = 1;
        for (let k = 0; k < 30; k++) {
          const mid = (lo + hi) / 2;
          if (distanceAtProgress(cumKm, profile, mid) < km) lo = mid;
          else hi = mid;
        }
        const tArr = dispatched + lo * tr.leg_seconds;
        j.offset = 5 - (((tArr % 40) + 40) % 40);
      }

      const seed = hashStr(tr.order_id);
      const plan = planScatter(net, bld, solids, seed, lite);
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

  // ── Camera control: follow by default; drag to look around, wheel/pinch to zoom ──
  let mode: CameraMode = 'follow';
  let yawOff = 0;
  let pitchOff = 0;
  let zoom = 3.4; // starts high and wide, then settles in behind the rider
  let lastInput = -1e9;
  const pointers = new Map<number, { x: number; y: number }>();
  let pinch = 0;
  const onDown = (e: PointerEvent) => {
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    renderer.domElement.setPointerCapture(e.pointerId);
    lastInput = performance.now();
  };
  const onMove = (e: PointerEvent) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const before = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      p.x = e.clientX;
      p.y = e.clientY;
      const [c, d] = [...pointers.values()];
      const after = Math.hypot(c!.x - d!.x, c!.y - d!.y);
      if (pinch && before > 0) zoom = Math.min(4, Math.max(0.45, zoom * (before / after)));
      pinch = after;
    } else {
      yawOff -= (e.clientX - p.x) * 0.006;
      pitchOff = Math.min(0.9, Math.max(-0.25, pitchOff + (e.clientY - p.y) * 0.004));
      p.x = e.clientX;
      p.y = e.clientY;
    }
    lastInput = performance.now();
  };
  const onUp = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = 0;
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    zoom = Math.min(4, Math.max(0.45, zoom * Math.exp(e.deltaY * 0.001)));
    lastInput = performance.now();
  };
  const cv = renderer.domElement;
  cv.addEventListener('pointerdown', onDown);
  cv.addEventListener('pointermove', onMove);
  cv.addEventListener('pointerup', onUp);
  cv.addEventListener('pointercancel', onUp);
  cv.addEventListener('wheel', onWheel, { passive: false });

  // ── Frame loop ──
  let progress = -1;
  let lastS = 0;
  let speed = 0;
  let lean = 0;
  let heading = 0;
  let headingInit = false;
  const camPos = new THREE.Vector3();
  const camLook = new THREE.Vector3();
  let camInit = false;
  let camHeading = 0;
  let last = performance.now();
  let raf = 0;
  let fps = 60;
  let slowFor = 0;
  let statsAt = 0;
  let phase = '';
  const focus = new THREE.Vector3();
  const ahead = new THREE.Vector3();
  const hand = new THREE.Vector3();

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

  const loop = () => {
    raf = requestAnimationFrame(loop);
    const now = performance.now();
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    fps += (1 / Math.max(1e-3, dt) - fps) * 0.05;
    const tr = o.tracking();
    const serverT = (Date.now() + o.offsetMs()) / 1000;

    // ── Rider on the route (same maths as the map) ──
    const target = liveProgress(tr, o.offsetMs()) ?? (tr.state === 'delivered' ? 1 : 0);
    progress = progress < 0 ? target : progress + (target - progress) * Math.min(1, dt * 3);
    const km = distanceAtProgress(cumKm, profile, progress);
    const frac = totalKm > 0 ? Math.min(1, Math.max(0, km / totalKm)) : 0;
    const route = net?.route;
    let rx: number;
    let rz: number;
    let hx: number;
    let hz: number;
    if (route) {
      const s = frac * route.len;
      // Two-wheelers filter past slower traffic: with a vehicle beside or just ahead in the rider's lane,
      // the scooter moves over to the lane line (traffic is told the rider is there, so nothing hits it).
      const busy = riderLane && traffic ? traffic.laneBusy(riderLane, (s / route.len) * riderLane.len, Math.max(14, speed * 1.4)) : false;
      split += ((busy ? 1 : 0) - split) * Math.min(1, dt * 3);
      const shift = Math.min(1.75, route.hw / 2 + 0.3);
      const lateralAt = (ss: number) => {
        const base = route.hw / 2;
        // At the kerb at both ends: pulling out from the restaurant, pulling in at the address.
        const pull = Math.max(THREE.MathUtils.smoothstep(ss, route.len - 28, route.len - 3), 1 - THREE.MathUtils.smoothstep(ss, 4, 26));
        return base + (route.hw - 0.75 - base) * pull - shift * split * (1 - pull);
      };
      const pAt = (ss: number): V2 => {
        const p = at(route.pts, route.cum, ss);
        const l = lateralAt(ss);
        return [p.x + p.dz * l, p.z - p.dx * l];
      };
      const p = pAt(s);
      const a = pAt(Math.max(0, s - 2));
      const b = pAt(Math.min(route.len, s + 2));
      rx = p[0];
      rz = p[1];
      const hl = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      hx = (b[0] - a[0]) / hl;
      hz = (b[1] - a[1]) / hl;
      const ds = s - lastS;
      lastS = s;
      speed += (ds / Math.max(1e-3, dt) - speed) * Math.min(1, dt * 4);
    } else {
      const p = along(routeLL, cumKm, frac).point;
      [rx, rz] = local(p[0], p[1]);
      hx = 0;
      hz = -1;
    }
    const want = Math.atan2(-hx, -hz);
    if (!headingInit) {
      heading = want;
      headingInit = true;
    }
    let dh = Math.atan2(Math.sin(want - heading), Math.cos(want - heading));
    const turnRate = dh / Math.max(1e-3, dt);
    heading += dh * Math.min(1, dt * 8);
    dh = 0;
    // Lean into turns: tan(lean) = v·ω / g, limited, smoothed.
    const wantLean = THREE.MathUtils.clamp(Math.atan((Math.max(0, speed) * turnRate * Math.min(1, dt * 8)) / 9.81), -0.32, 0.32);
    lean += (wantLean - lean) * Math.min(1, dt * 5);
    rider.root.position.set(rx, 0, rz);
    rider.root.rotation.y = heading;
    rider.lean.rotation.z = -lean;
    const moving = tr.state === 'in_transit' || tr.state === 'arriving';
    if (moving) for (const w of rider.wheels) w.rotation.x -= (Math.max(0, speed) * dt) / 0.24;
    rider.poseSeated(now / 1000, true);

    // ── Restaurant pickup, on the server's pickup clock ──
    const pk = pickupClock(tr, o.offsetMs());
    const pickingUp = pk !== null && pk < PICKUP_SECONDS && tr.state === 'at_restaurant';
    // ── Doorstep hand-over, on the server's hand-over clock ──
    const h = handoverClock(tr, o.offsetMs());
    let walkTarget: THREE.Object3D | null = null;
    phase = tr.state;
    if (staff && !pickingUp) staff.root.visible = false;
    if (pickingUp && pickupDoor && walkerPartner && route) {
      const pd = pickupDoor;
      const wp = walkerPartner;
      const entrance: V2 = [pd.x + pd.nx * 1.0, pd.z + pd.nz * 1.0];
      const counter: V2 = [pd.x + pd.nx * 0.35, pd.z + pd.nz * 0.35];
      // The rider gets off on the kerb side, beside the delivery box.
      const kx = rider.root.position.x;
      const kz = rider.root.position.z;
      const side: V2 = [kx + -Math.cos(heading) * 0.85 + Math.sin(heading) * 0.55, kz + Math.sin(heading) * 0.85 + Math.cos(heading) * 0.55];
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
        walk(wp, side, entrance, (pk - 3.3) / 5.4);
      } else if (pk < 17) {
        phase = 'collecting the order';
        wp.root.position.set(entrance[0], KERB, entrance[1]);
        wp.root.rotation.y = faceDoor;
        wp.pose([{ clip: pk < 15 ? 'documents_take' : 'hold_bag_idle', time: pk - 9, weight: 1 }]);
      } else if (pk < 23) {
        phase = 'walking out with the order';
        walk(wp, entrance, side, (pk - 17.3) / 5.4);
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
          const boxTop = rider.root.localToWorld(new THREE.Vector3(0, 1.2, 0.76));
          bag.position.copy(hand).lerp(boxTop, THREE.MathUtils.smoothstep(pk, 23.5, 25.8));
          bag.rotation.y = heading;
        }
      }
      if (onFoot) walkTarget = wp.root;
      if (customer) customer.root.visible = false;
    } else if (h !== null && door && walkerPartner && route) {
      const doorFront: V2 = [door.x + door.nx * 1.1, door.z + door.nz * 1.1];
      const inside: V2 = [door.x - door.nx * 0.6, door.z - door.nz * 0.6];
      const step: V2 = [door.x + door.nx * 0.45, door.z + door.nz * 0.45];
      const side: V2 = [park.x + park.lx * 0.9, park.z + park.lz * 0.9];
      const wp = walkerPartner;
      const showPartner = h >= 3 && h < 35.5;
      rider.body.visible = !showPartner;
      wp.root.visible = showPartner;
      if (customer) customer.root.visible = h >= 12 && h < 27;
      bag.visible = h >= 3 && h < 27;
      if (h < 3) phase = 'parking';
      else if (h < 10) {
        phase = 'walking_to_door';
        walk(wp, side, doorFront, (h - 3.5) / 6);
      } else if (h < 17) {
        phase = h < 12 ? 'at the door' : 'customer coming out';
        wp.root.position.set(doorFront[0], KERB, doorFront[1]);
        wp.root.rotation.y = Math.atan2(-door.nx, -door.nz);
        wp.pose([{ clip: h < 12 ? 'knock_door' : 'hold_bag_idle', time: h - 10, weight: 1 }]);
      } else if (h < 22) {
        phase = 'handing over';
        wp.root.position.set(doorFront[0], KERB, doorFront[1]);
        wp.root.rotation.y = Math.atan2(-door.nx, -door.nz);
        wp.pose([{ clip: 'documents_take', time: h - 17, weight: 1 }]);
      } else if (h < 29) {
        phase = 'order received';
        wp.root.position.set(doorFront[0], KERB, doorFront[1]);
        wp.root.rotation.y = Math.atan2(door.nx, door.nz);
        wp.pose([{ clip: 'idle_neutral', time: h, weight: 1 }]);
      } else if (h < 35.5) {
        phase = 'rider leaving';
        walk(wp, doorFront, side, (h - 29) / 6);
      }
      if (customer && customer.root.visible) {
        const c = customer;
        if (h < 17) walk(c, inside, step, (h - 12) / 4.5);
        else if (h < 22) {
          c.root.position.set(step[0], KERB, step[1]);
          c.root.rotation.y = Math.atan2(door.nx, door.nz);
          c.pose([{ clip: 'documents_take', time: h - 17, weight: 1 }]);
        } else walk(c, step, inside, (h - 22.5) / 4);
      }
      // The bag: in the rider's right hand until the hand-over, then in the customer's.
      const holder = h < 19.5 ? wp : customer;
      if (holder && bag.visible) {
        holder.handR.getWorldPosition(hand);
        bag.position.copy(hand);
        bag.rotation.y = holder.root.rotation.y;
      }
      if (showPartner) walkTarget = wp.root;
    } else {
      rider.body.visible = true;
      if (walkerPartner) walkerPartner.root.visible = false;
      if (customer) customer.root.visible = false;
      bag.visible = false;
    }

    // ── Simulation ──
    const subject = walkTarget ?? rider.root;
    focus.copy(subject.position);
    if (route) {
      const p = at(route.pts, route.cum, Math.min(route.len, frac * route.len + 90));
      ahead.set(p.x, 0, p.z);
    } else ahead.copy(focus);
    // The rider (riding, or parked at the kerb for the pickup and hand-over) blocks their lane: traffic
    // queues behind rather than driving through the scooter.
    traffic?.update(
      dt,
      serverT,
      focus,
      riderLane && route
        ? { lane: riderLane, s: frac * riderLane.len, x: rider.root.position.x, z: rider.root.position.z, hx: -Math.sin(heading), hz: -Math.cos(heading), speed: Math.max(0, speed) }
        : null,
    );
    signals?.update(serverT);
    scatterLayer?.update(camera.position);
    peds?.update(dt, focus, ahead, serverT);

    // ── Camera ──
    const walking = walkTarget !== null;
    const sh = walking ? walkTarget!.rotation.y + Math.PI : heading; // rider faces −Z; people face +Z
    let dch = Math.atan2(Math.sin(sh - camHeading), Math.cos(sh - camHeading));
    if (!camInit) dch = sh - camHeading;
    camHeading += dch * (camInit ? Math.min(1, dt * (walking ? 3 : 2.2)) : 1);
    if (mode === 'follow' && now - lastInput > 5000) {
      yawOff *= 1 - Math.min(1, dt * 1.2);
      pitchOff *= 1 - Math.min(1, dt * 1.2);
      zoom += (1 - zoom) * Math.min(1, dt * 0.8);
    }
    const back = (walking ? 3.4 : 6.8) * zoom;
    const up = (walking ? 1.9 : 2.6) * Math.sqrt(zoom) + pitchOff * back;
    const lookAhead = walking ? 3 : 12;
    // On foot (door, hand-over) the camera stands a little to the side, so both people stay in view.
    const yaw = camHeading + yawOff + (walking ? 0.6 : 0);
    // Behind the subject: the scooter's forward is (−sin, −cos) of its heading.
    const fwdX = -Math.sin(yaw);
    const fwdZ = -Math.cos(yaw);
    const wantPos = new THREE.Vector3(focus.x - fwdX * back, focus.y + up, focus.z - fwdZ * back);
    const wantLook = new THREE.Vector3(focus.x + fwdX * lookAhead, focus.y + (walking ? 1.4 : 1.2), focus.z + fwdZ * lookAhead);
    // Collision: keep a clear line from the subject to the camera, pulling the camera in front of any
    // building in between. Applied to the target and again to the smoothed position, which lags on
    // turns and could otherwise swing through a wall.
    const clear = (pos: THREE.Vector3) => {
      if (!solids) return;
      const headY = focus.y + 1.5;
      const steps = 24;
      for (let i = 1; i <= steps; i++) {
        const k = i / steps;
        const x = focus.x + (pos.x - focus.x) * k;
        const z = focus.z + (pos.z - focus.z) * k;
        const y = headY + (pos.y - headY) * k;
        const top = solids.hit(x, z, 0.35);
        if (top !== null && y < top + 0.3) {
          const kk = Math.max(0.12, (i - 1.5) / steps);
          pos.set(focus.x + (pos.x - focus.x) * kk, headY + (pos.y - headY) * kk, focus.z + (pos.z - focus.z) * kk);
          return;
        }
      }
    };
    clear(wantPos);
    wantPos.y = Math.max(wantPos.y, 0.6);
    const kc = camInit ? 1 - Math.exp(-(walking ? 3.5 : 4.5) * dt) : 1;
    camPos.lerp(wantPos, kc);
    camLook.lerp(wantLook, kc);
    clear(camPos);
    camInit = true;
    camera.position.copy(camPos);
    camera.lookAt(camLook);
    traffic?.occlude(camPos, focus);

    // Sun shadows follow the subject.
    sun.target.position.copy(focus);
    sun.position.copy(focus).addScaledVector(SUN_DIR, 120);
    renderer.render(scene, camera);

    // Adaptive quality: lower the resolution if the frame rate stays low.
    if (fps < 28) slowFor += dt;
    else slowFor = 0;
    if (slowFor > 3 && pixelRatio > 1) {
      pixelRatio = Math.max(1, pixelRatio - 0.25);
      renderer.setPixelRatio(pixelRatio);
      slowFor = 0;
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

  return {
    setMode: (m) => {
      mode = m;
      if (m === 'follow') lastInput = -1e9;
    },
    recenter: () => {
      yawOff = 0;
      pitchOff = 0;
      zoom = 1;
      mode = 'follow';
      lastInput = -1e9;
    },
    dispose: () => {
      alive = false;
      cancelAnimationFrame(raf);
      ro.disconnect();
      cv.removeEventListener('pointerdown', onDown);
      cv.removeEventListener('pointermove', onMove);
      cv.removeEventListener('pointerup', onUp);
      cv.removeEventListener('pointercancel', onUp);
      cv.removeEventListener('wheel', onWheel);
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
    },
  };
}

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
