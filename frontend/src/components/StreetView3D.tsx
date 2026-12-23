import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { TilesRenderer } from '3d-tiles-renderer';
import { GLTFExtensionsPlugin, GoogleCloudAuthPlugin, ReorientationPlugin, TileCompressionPlugin, TilesFadePlugin, UnloadTilesPlugin } from '3d-tiles-renderer/plugins';
import type { Tracking } from '../lib/types';
import { along, cumulativeKm, distanceAtProgress, headingBetween, liveProgress, timeProfile, type LngLat } from '../lib/route';
import { buildRider } from './riderModel';
import { GOOGLE_TILES_KEY } from '../lib/googleTiles';

/**
 * Street-level view of a delivery on Google's Photorealistic 3D Tiles: real photogrammetry of the
 * city (buildings, roads, trees, parked cars as captured), not a generated scene. Only the rider is
 * simulated, at the same position the map and the server use. Loaded on demand, only when
 * VITE_GOOGLE_MAP_TILES_KEY is set, so each open is one billable 3D Tiles session.
 */

const rad = (d: number) => (d * Math.PI) / 180;
/** Third-person camera behind the rider, in metres. */
const CAM = { back: 6.5, up: 2.4, lookAhead: 9, lookUp: 1.1, stiffness: 4 };
const GROUND_EVERY_MS = 200;

interface Props {
  tracking: Tracking;
  onClose: () => void;
}

export function StreetView3D({ tracking, onClose }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const live = useRef(tracking);
  live.current = tracking;
  const offset = useRef(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [credits, setCredits] = useState<string>('');

  useEffect(() => {
    const server = Date.parse(tracking.computed_at);
    if (Number.isFinite(server)) offset.current = server - Date.now();
  }, [tracking.computed_at]);

  useEffect(() => {
    const el = box.current;
    const route = live.current.route?.coordinates as LngLat[] | undefined;
    if (!el || !GOOGLE_TILES_KEY || !route || route.length < 2) return;
    const end = route.at(-1)!;
    const lite = matchMedia('(max-width: 768px)').matches;

    const renderer = new THREE.WebGLRenderer({ antialias: !lite, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(devicePixelRatio, lite ? 1.25 : 1.75));
    renderer.setSize(el.clientWidth, el.clientHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    el.appendChild(renderer.domElement);
    renderer.domElement.setAttribute('aria-label', 'Street-level 3D view of the delivery');

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#bcd3e6');
    scene.fog = new THREE.Fog('#bcd3e6', 900, 4000);
    // The tiles carry their own captured lighting; these lights are only for the rider model.
    scene.add(new THREE.HemisphereLight(0xffffff, 0x6b6659, 1.6));
    const sun = new THREE.DirectionalLight(0xfff2dd, 1.8);
    sun.position.set(-40, 80, -30);
    scene.add(sun);

    const camera = new THREE.PerspectiveCamera(62, el.clientWidth / el.clientHeight, 0.3, 8000);

    // ── Real city: Google Photorealistic 3D Tiles, re-centred on the customer's door ──
    const tiles = new TilesRenderer();
    tiles.registerPlugin(new GoogleCloudAuthPlugin({ apiToken: GOOGLE_TILES_KEY, autoRefreshToken: true, useRecommendedSettings: true }));
    const draco = new DRACOLoader().setDecoderPath('/draco/').setDecoderConfig({ type: 'wasm' });
    tiles.registerPlugin(new GLTFExtensionsPlugin({ dracoLoader: draco }));
    tiles.registerPlugin(new TileCompressionPlugin());
    tiles.registerPlugin(new UnloadTilesPlugin());
    tiles.registerPlugin(new TilesFadePlugin());
    tiles.registerPlugin(new ReorientationPlugin({ lat: rad(end[1]), lon: rad(end[0]), height: 0, recenter: true }));
    tiles.errorTarget = lite ? 24 : 12;
    tiles.setCamera(camera);
    tiles.setResolutionFromRenderer(camera, renderer);
    scene.add(tiles.group);

    let failed = false;
    const fail = (msg: string) => {
      if (failed) return;
      failed = true;
      setStatus('error');
      setError(msg);
    };
    tiles.addEventListener('load-error', (e: { error: Error; url: string | URL }) => {
      const m = String(e.error?.message ?? e.error);
      // A bad key, a disabled API or a spent quota fails the root tileset; single tiles may fail and retry.
      if (/40[0-3]|429|quota|denied|key/i.test(m) || String(e.url).includes('root.json')) fail(`Google 3D Tiles could not load (${m.slice(0, 120)}). Check the API key, that the Map Tiles API is enabled, and the quota.`);
    });
    let firstTiles = false;
    tiles.addEventListener('load-model', () => {
      if (!firstTiles) {
        firstTiles = true;
        setStatus('ready');
      }
    });

    // Geographic point → scene position, through the tileset's own frame (no axis assumptions).
    const geo = (lng: number, lat: number, h: number, target = new THREE.Vector3()) =>
      tiles.ellipsoid.getCartographicToPosition(rad(lat), rad(lng), h, target).applyMatrix4(tiles.group.matrixWorld);
    const up = new THREE.Vector3(0, 1, 0);

    // Ground height under a point: a ray straight down onto the photogrammetry mesh.
    const ray = new THREE.Raycaster();
    (ray as unknown as { firstHitOnly: boolean }).firstHitOnly = true;
    const groundAt = (p: THREE.Vector3, from = 400): number | null => {
      ray.set(new THREE.Vector3(p.x, p.y + from, p.z), new THREE.Vector3(0, -1, 0));
      ray.far = from * 2;
      const hit = ray.intersectObject(tiles.group, true)[0];
      return hit ? hit.point.y : null;
    };

    // ── Simulated rider: same model and same progress maths as the map ──
    const rider = buildRider();
    scene.add(rider.root);
    rider.ring.visible = false;
    const cum = cumulativeKm(route);
    const profile = timeProfile(route, cum);
    const totalKm = cum.at(-1) ?? 0;
    const frac = (x: number) => (totalKm > 0 ? Math.min(1, Math.max(0, x / totalKm)) : 0);

    let progress = -1;
    let ground = 0;
    let groundKnown = false;
    let groundCheckedAt = 0;
    const camPos = new THREE.Vector3();
    const camLook = new THREE.Vector3();
    let camInit = false;
    let last = performance.now();
    let raf = 0;
    let creditsAt = 0;

    const loop = () => {
      raf = requestAnimationFrame(loop);
      const now = performance.now();
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const t = live.current;
      const target = liveProgress(t, offset.current) ?? 0;
      progress = progress < 0 ? target : progress + (target - progress) * Math.min(1, dt * 3);
      const km = distanceAtProgress(cum, profile, progress);
      const here = along(route, cum, frac(km)).point;
      const heading = headingBetween(along(route, cum, frac(km - 0.02)).point, along(route, cum, frac(km + 0.02)).point);
      const moving = t.state === 'in_transit' || t.state === 'arriving';

      tiles.group.updateMatrixWorld();
      const pos = geo(here[0], here[1], 0);
      // Ellipsoid height 0 is not the street; snap to the mesh below (checked a few times a second).
      if (now - groundCheckedAt > GROUND_EVERY_MS) {
        groundCheckedAt = now;
        const g = groundAt(pos, 1500);
        if (g !== null) {
          ground = groundKnown ? ground + (g - ground) * 0.5 : g;
          groundKnown = true;
        }
      }
      pos.y = groundKnown ? ground : pos.y;

      rider.root.position.copy(pos);
      rider.root.rotation.set(0, -rad(heading), 0);
      rider.root.visible = groundKnown;
      rider.poseSeated(now / 1000, true);
      if (moving) for (const w of rider.wheels) w.rotation.x -= dt * 9;

      // Damped third-person camera: behind and above the rider, looking a little down the road.
      const fwd = new THREE.Vector3(Math.sin(rad(heading)), 0, -Math.cos(rad(heading)));
      const wantPos = pos.clone().addScaledVector(fwd, -CAM.back).addScaledVector(up, CAM.up);
      const wantLook = pos.clone().addScaledVector(fwd, CAM.lookAhead).addScaledVector(up, CAM.lookUp);
      // Collision: if a wall, tree or vehicle in the capture is between the rider and the camera, move in front of it.
      const head = pos.clone().addScaledVector(up, 1.5);
      const toCam = wantPos.clone().sub(head);
      const dist = toCam.length();
      ray.set(head, toCam.normalize());
      ray.far = dist;
      const block = groundKnown ? ray.intersectObject(tiles.group, true)[0] : undefined;
      if (block) wantPos.copy(head).addScaledVector(toCam, Math.max(1.2, block.distance - 0.4));
      const k = camInit ? 1 - Math.exp(-CAM.stiffness * dt) : 1;
      camPos.lerp(wantPos, k);
      camLook.lerp(wantLook, k);
      camInit = true;
      camera.position.copy(camPos);
      camera.lookAt(camLook);
      camera.updateMatrixWorld();

      tiles.setResolutionFromRenderer(camera, renderer);
      tiles.update();
      renderer.render(scene, camera);

      if (now - creditsAt > 2000) {
        creditsAt = now;
        const text = tiles.getAttributions().filter((a) => a.type === 'string').map((a) => String(a.value)).join(' · ');
        setCredits((c) => (c === text ? c : text));
      }
    };
    raf = requestAnimationFrame(loop);

    const onResize = () => {
      camera.aspect = el.clientWidth / el.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(el.clientWidth, el.clientHeight);
    };
    const ro = new ResizeObserver(onResize);
    ro.observe(el);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      rider.dispose();
      tiles.dispose();
      draco.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  return (
    <div className="absolute inset-0 z-20 bg-[#bcd3e6]" role="region" aria-label="Street-level view">
      <div ref={box} className="absolute inset-0" />
      {status === 'loading' && <div className="absolute inset-x-0 top-1/2 text-center text-sm text-ink-soft">Loading the real 3D city…</div>}
      {status === 'error' && (
        <div className="absolute inset-x-4 top-1/3 mx-auto max-w-md rounded-lg border border-danger/25 bg-surface p-4 text-sm text-danger" role="alert">
          {error}
        </div>
      )}
      <div className="absolute left-2 top-2 flex flex-wrap items-center gap-2">
        <button type="button" onClick={onClose} className="rounded-md border border-line bg-surface/95 px-3 py-1.5 text-xs font-medium text-ink shadow-sm hover:bg-subtle">Back to map</button>
        <span className="rounded-md bg-surface/90 px-2 py-1 text-[11px] text-ink-soft">City: real 3D capture · Rider: simulated, not GPS</span>
      </div>
      {/* Google requires its logo and the data providers' credits on screen. */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 bg-gradient-to-t from-black/45 to-transparent px-2 pb-1.5 pt-6 text-[10px] text-white">
        <span className="font-medium tracking-wide">Google</span>
        <span className="truncate text-right">{credits || 'Map data ©Google'}</span>
      </div>
    </div>
  );
}
