/**
 * Traffic signals at busy junctions (simulated: open data rarely maps them). One signal head per
 * approach, on the left kerb before the stop line (keep left), facing the oncoming traffic. The lamps
 * show the same state machine the vehicles obey (network.signalState), on the server clock.
 */
import * as THREE from 'three';
import { prepare } from './assets';
import { approachPhaseA, at, signalState, type Junction, type Network } from './network';
import { KERB } from './roads';

interface Head { junction: Junction; phaseA: boolean; red: THREE.MeshStandardMaterial; amber: THREE.MeshStandardMaterial; green: THREE.MeshStandardMaterial }

// Signal colours (linear): red with no green so it cannot read as amber, amber clearly orange-yellow,
// green leaning blue-green like real signal lenses.
const ON = { red: new THREE.Color(1, 0.015, 0.005), amber: new THREE.Color(1, 0.42, 0), green: new THREE.Color(0.02, 1, 0.3) };

export interface Signals { group: THREE.Group; update: (t: number) => void; dispose: () => void }

export async function buildSignals(net: Network): Promise<Signals> {
  const group = new THREE.Group();
  group.name = 'signals';
  const heads: Head[] = [];
  const signalled = net.junctions.filter((j) => j.signal);
  if (!signalled.length) return { group, update: () => {}, dispose: () => {} };
  const model = await prepare('traffic-light', { height: 3.6 });
  const mats: THREE.Material[] = [];

  for (const j of signalled) {
    for (const arm of j.arms) {
      const road = arm.road;
      for (const sgn of [-1, 1]) {
        // Approach from lower s (sgn -1) travels +dir; from higher s travels -dir.
        const s = arm.s + sgn * (arm.r + 1.2);
        if (s < 0.5 || s > road.len - 0.5) continue;
        if (road.oneway && sgn === 1) continue;
        const p = at(road.pts, road.cum, s);
        const tx = sgn < 0 ? p.dx : -p.dx;
        const tz = sgn < 0 ? p.dz : -p.dz;
        // Left kerb of the approaching traffic.
        const lat = road.hw + Math.min(0.6, road.sw * 0.4 + 0.2);
        const x = p.x + tz * lat;
        const z = p.z - tx * lat;
        const obj = model.object.clone(true);
        obj.position.set(x, road.sw > 0 ? KERB : 0, z);
        // The lamps face the model's +x; turn them towards the oncoming vehicles.
        obj.rotation.y = Math.atan2(tz, -tx);
        const lamp = (name: RegExp) => {
          let found: THREE.MeshStandardMaterial | null = null;
          obj.traverse((o) => {
            const m = o as THREE.Mesh;
            if (!m.isMesh) return;
            const list = Array.isArray(m.material) ? m.material : [m.material];
            const idx = list.findIndex((mm) => name.test(mm.name));
            if (idx < 0) return;
            const own = (list[idx] as THREE.MeshStandardMaterial).clone();
            own.emissive = new THREE.Color(0, 0, 0);
            // A lamp is a light source, not a lit surface: ACES tone mapping desaturated a bright red
            // (emissive ×2.2 over a sunlit red lens) to peach, so the lit lens skips tone mapping and
            // shows its signal colour as is.
            own.emissiveIntensity = 1;
            own.toneMapped = false;
            mats.push(own);
            if (Array.isArray(m.material)) {
              const copy = [...m.material];
              copy[idx] = own;
              m.material = copy;
            } else m.material = own;
            found = own;
          });
          return found ?? new THREE.MeshStandardMaterial();
        };
        heads.push({ junction: j, phaseA: approachPhaseA(j, road, arm.s, arm.r, sgn as -1 | 1), red: lamp(/^red/i), amber: lamp(/^yellow/i), green: lamp(/^green/i) });
        group.add(obj);
      }
    }
  }

  let last = '';
  return {
    group,
    update: (t) => {
      const key = String(Math.floor(t));
      if (key === last) return; // phases change on whole seconds
      last = key;
      for (const h of heads) {
        const st = signalState(h.junction, h.phaseA, t);
        h.red.emissive.copy(st === 'red' ? ON.red : BLACK);
        h.amber.emissive.copy(st === 'amber' ? ON.amber : BLACK);
        h.green.emissive.copy(st === 'green' ? ON.green : BLACK);
        // Unlit lenses look dark glass, not coloured paint. A lit lens's own surface colour stays dark
        // too, so sunlight on it cannot wash the emitted colour out (the emissive carries the colour).
        h.red.color.set(st === 'red' ? 0x200000 : 0x3a1210);
        h.amber.color.set(st === 'amber' ? 0x201200 : 0x3a2a08);
        h.green.color.set(st === 'green' ? 0x002008 : 0x0c2a12);
      }
    },
    dispose: () => mats.forEach((m) => m.dispose()),
  };
}
const BLACK = new THREE.Color(0, 0, 0);
