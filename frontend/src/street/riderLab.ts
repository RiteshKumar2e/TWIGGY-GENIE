/**
 * Dev-only rider lab (/street-lab): the delivery rider and scooter alone on a ground plane, for
 * checking the seated pose, the attachment rig and the vehicle animation from any angle.
 *
 * Only reachable in `vite dev` or a build made with VITE_STREET_LAB=1 (see main.tsx); a normal
 * production build drops this module.
 *
 * URL: /street-lab?view=rear|left|right|front|chase|grips|feet|top&state=riding&t=2&traffic=1
 * Script hook: window.__lab = { set({view, state, t, speed, steer, lean, braking}), render(), info() }
 */
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { buildRider } from '../components/riderModel';
import type { RiderState } from './riderRig';
import { loadHuman } from '../components/humans';
import { procVehicle, varyProc, PROC_DIMENSIONS, type ProcKind } from './vehicles';
import { rng } from './builder';

type View = 'rear' | 'left' | 'right' | 'front' | 'chase' | 'grips' | 'feet' | 'top' | 'quarter';

export async function mountRiderLab(el: HTMLElement) {
  el.innerHTML = '';
  el.style.cssText = 'position:fixed;inset:0;background:#cfd8de';
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  el.appendChild(renderer.domElement);
  const label = document.createElement('div');
  label.style.cssText = 'position:fixed;left:8px;top:8px;font:12px monospace;background:#fffc;padding:4px 6px;border-radius:4px';
  el.appendChild(label);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#cfd8de');
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8a80, 0.9));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(4, 8, 3);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4 });
  scene.add(sun);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshStandardMaterial({ color: '#7d8186', roughness: 0.95 }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
  // 0.5 m grid for scale.
  const grid = new THREE.GridHelper(20, 40, 0x444444, 0x999999);
  grid.position.y = 0.002;
  scene.add(grid);

  const camera = new THREE.PerspectiveCamera(35, window.innerWidth / window.innerHeight, 0.05, 200);
  const rider = buildRider();
  rider.ring.visible = false;
  rider.root.traverse((m) => {
    if ((m as THREE.Mesh).isMesh) m.castShadow = true;
  });
  scene.add(rider.root);
  const human = await loadHuman('partner');
  rider.seat(human);
  // An optional food bag for carrying states (a plain box stands in for engine.ts's bag).
  const bag = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.3, 0.16), new THREE.MeshStandardMaterial({ color: '#b98a55', roughness: 0.9 }));
  bag.geometry.translate(0, -0.15, 0);
  bag.castShadow = true;
  scene.add(bag);

  // Traffic two-wheelers and autos beside the rider, for comparing them.
  const extras: THREE.Object3D[] = [];
  const params = new URLSearchParams(location.search);
  if (params.get('traffic') === '1') {
    const kinds: ProcKind[] = ['proc-scooter', 'proc-motorcycle', 'proc-auto'];
    kinds.forEach((k, i) => {
      const o = procVehicle(k).clone(true);
      varyProc(o, k, rng(7 + i));
      o.position.set(-2.2 - i * 2.2, 0, 0.5);
      o.rotation.y = Math.PI; // vehicles face +Z; turn to −Z like the rider
      scene.add(o);
      extras.push(o);
    });
  }

  const state = { view: (params.get('view') as View) || 'quarter', state: params.get('state') || 'riding', t: +(params.get('t') || 0), speed: 8, steer: 0, lean: 0, braking: false, dist: 0, progress: +(params.get('p') || 0) };

  function place() {
    rider.setPose(state.state as RiderState, { t: state.t, progress: state.progress, walked: state.dist });
    rider.update(0, { speed: state.speed, steer: state.steer, lean: state.lean, braking: state.braking, distance: state.dist });
    rider.root.updateMatrixWorld(true);
    bag.visible = ['carrying', 'retrieving', 'loading', 'handover'].includes(state.state);
    if (bag.visible) {
      const a = rider.parcelAnchor();
      a.getWorldPosition(bag.position);
      bag.rotation.set(0, rider.root.rotation.y, 0);
    }
  }

  function aim() {
    // Rider faces −Z; its left is −X.
    const c = new THREE.Vector3(0, 0.85, 0);
    const P: Record<View, [number, number, number, THREE.Vector3?]> = {
      rear: [0, 1.2, 4.2],
      front: [0, 1.2, -4.2],
      left: [-4.2, 1.1, 0],
      right: [4.2, 1.1, 0],
      chase: [0, 2.6, 6.5, new THREE.Vector3(0, 0.9, -1.5)],
      quarter: [-2.6, 1.6, -2.6],
      top: [0.01, 5, 0],
      grips: [-0.9, 1.45, -1.3, new THREE.Vector3(0, 1.05, -0.5)],
      feet: [-1.3, 0.75, -0.4, new THREE.Vector3(0, 0.45, -0.25)],
    };
    const [x, y, z, look] = P[state.view] ?? P.quarter;
    camera.position.set(x, y, z);
    camera.lookAt(look ?? c);
    camera.fov = state.view === 'grips' || state.view === 'feet' ? 30 : 35;
    camera.updateProjectionMatrix();
  }

  function render() {
    place();
    aim();
    renderer.render(scene, camera);
    label.textContent = `rider lab · view=${state.view} state=${state.state} t=${state.t.toFixed(2)} speed=${state.speed} steer=${state.steer} lean=${state.lean} braking=${state.braking}`;
  }

  function info() {
    rider.root.updateMatrixWorld(true);
    const b = new THREE.Box3().setFromObject(rider.root);
    let tris = 0;
    rider.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.visible) {
        const g = m.geometry as THREE.BufferGeometry;
        tris += (g.index ? g.index.count : g.attributes.position!.count) / 3;
      }
    });
    const dims: Record<string, unknown> = {};
    for (const o of extras) {
      const bb = new THREE.Box3().setFromObject(o);
      dims[o.name || String(extras.indexOf(o))] = bb.getSize(new THREE.Vector3()).toArray().map((x) => +x.toFixed(3));
    }
    return { bounds: [b.min.toArray(), b.max.toArray()], tris, rig: rider.debugRig(), procDims: PROC_DIMENSIONS, extras: dims };
  }

  (window as unknown as { __lab: unknown }).__lab = {
    set(p: Partial<typeof state>) {
      Object.assign(state, p);
      render();
    },
    render,
    info,
    scene,
    rider,
  };
  // Interactive: arrow keys orbit views, space cycles states.
  const views: View[] = ['quarter', 'rear', 'left', 'right', 'front', 'chase', 'grips', 'feet', 'top'];
  const states = ['idle', 'walking', 'carrying', 'mounting', 'riding', 'braking', 'stopped', 'dismounting', 'retrieving', 'loading', 'handover'];
  window.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') state.view = views[(views.indexOf(state.view) + 1) % views.length]!;
    if (e.key === 'ArrowLeft') state.view = views[(views.indexOf(state.view) + views.length - 1) % views.length]!;
    if (e.key === ' ') state.state = states[(states.indexOf(state.state) + 1) % states.length]!;
  });
  let last = performance.now();
  const loop = () => {
    if (params.get('static') === '1') return;
    const now = performance.now();
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    state.t += dt;
    state.dist += state.speed * dt;
    render();
    requestAnimationFrame(loop);
  };
  render();
  (window as unknown as { __labReady: boolean }).__labReady = true;
  requestAnimationFrame(loop);
}
