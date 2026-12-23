import * as THREE from 'three';
import { GeoBuilder } from './builder';
import { pbr } from './materials';
import { at, cumulative, inCut, offset, slice, type Network, type Road, type V2 } from './network';

export const KERB = 0.15;

/** Spans of a road outside its junction mouths (where sidewalks, kerbs and lane lines run). */
export function openSpans(road: Road, minLen = 4): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  let s = 0;
  for (const [c0, c1] of road.cuts) {
    if (c0 > s + minLen) spans.push([s, Math.min(road.len, c0)]);
    s = Math.max(s, c1);
  }
  if (road.len > s + minLen) spans.push([s, road.len]);
  return spans;
}

/** Asphalt, sidewalks with kerbs, medians and road markings for the whole network. */
export function buildRoads(net: Network, anisotropy: number): { group: THREE.Group; groundY: number } {
  const asphalt = new GeoBuilder();
  const paving = new GeoBuilder();
  const kerb = new GeoBuilder();
  const paint = new GeoBuilder();
  const yellow = new GeoBuilder();

  for (const road of net.roads) {
    const { hw, sw, pts } = road;
    // Carriageway.
    asphalt.strip(offset(pts, hw), offset(pts, -hw), 0, 7);

    const spans = openSpans(road);
    for (const [s0, s1] of spans) {
      const part = slice(pts, road.cum, s0, s1);
      if (sw > 0) {
        for (const side of [1, -1] as const) {
          const inner = offset(part, side * hw);
          const outer = offset(part, side * (hw + sw));
          paving.strip(inner, outer, KERB, 2.4);
          // Kerb face towards the road, and the back edge down to the ground.
          kerb.wall(inner, 0, KERB, side === 1 ? -1 : 1, 1);
          kerb.wall(outer, -0.05, KERB, side, 1);
          // Painted kerb stones (black and white) on the busier roads, as on Indian arterials.
          if (road.cls === 'trunk' || road.cls === 'primary') paintedKerb(yellow, inner, side);
        }
      }

      // Median on wide two-way roads; dashed centre line on the rest.
      if (!road.oneway && (road.cls === 'trunk' || road.cls === 'primary')) {
        const l = offset(part, 0.3);
        const r = offset(part, -0.3);
        paving.strip(l, r, 0.22, 2.4);
        kerb.wall(l, 0, 0.22, 1, 1);
        kerb.wall(r, 0, 0.22, -1, 1);
      } else if (!road.oneway && hw * 2 >= 6.5) {
        dashes(paint, part, 0, 0.12, 3, 5);
      }
      // Edge lines on wider roads.
      if (hw * 2 >= 9.5) {
        line(paint, offset(part, hw - 0.35), 0.1);
        line(paint, offset(part, -(hw - 0.35)), 0.1);
      }
    }

    // Zebra crossings across each junction mouth, and stop lines on signalised approaches.
    for (const j of net.junctions) {
      for (const arm of j.arms) {
        // Zebra crossings and stop lines where a signal controls the junction.
        if (arm.road !== road || hw * 2 < 6 || !j.signal) continue;
        for (const sgn of [-1, 1]) {
          const sZebra = arm.s + sgn * (arm.r - 1.6);
          if (sZebra < 1 || sZebra > road.len - 1) continue;
          zebra(paint, road, sZebra);
          if (j.signal) {
            const sStop = arm.s + sgn * (arm.r + 0.4);
            if (sStop > 0.5 && sStop < road.len - 0.5) stopLine(paint, road, sStop, sgn);
          }
        }
      }
    }
  }

  const group = new THREE.Group();
  group.name = 'roads';
  const add = (b: GeoBuilder, m: THREE.Material, name: string, receive = true) => {
    if (b.empty) return;
    const mesh = new THREE.Mesh(b.build(), m);
    mesh.name = name;
    mesh.receiveShadow = receive;
    group.add(mesh);
  };
  add(asphalt, pbr('asphalt_02', anisotropy, { color: 0x9a9a9a, normalScale: 0.6 }), 'asphalt');
  add(paving, pbr('hexagonal_concrete_paving', anisotropy, { color: 0xd8d2c8, normalScale: 0.7 }), 'sidewalk');
  add(kerb, pbr('concrete_pavement_02', anisotropy, { color: 0xcfcac2 }), 'kerb');
  const lineMat = new THREE.MeshStandardMaterial({ color: 0xe9e7df, roughness: 0.75, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  add(paint, lineMat, 'markings');
  add(yellow, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }), 'kerb-paint');
  return { group, groundY: -0.04 };
}

function line(b: GeoBuilder, pts: V2[], w: number) {
  b.strip(offset(pts, w / 2), offset(pts, -w / 2), 0.004, 1);
}

function dashes(b: GeoBuilder, pts: V2[], off: number, w: number, dash: number, gap: number) {
  const base = off ? offset(pts, off) : pts;
  const cum = cumulative(base);
  const len = cum[cum.length - 1] ?? 0;
  for (let s = gap / 2; s + dash < len; s += dash + gap) line(b, slice(base, cum, s, s + dash), w);
}

/** Zebra: stripes running along the road, spanning its width, centred on arc length s. */
function zebra(b: GeoBuilder, road: Road, s: number) {
  const p = at(road.pts, road.cum, s);
  const across: V2 = [p.dz, -p.dx];
  const half = 1.5;
  for (let o = -road.hw + 0.5; o <= road.hw - 0.5; o += 1.0) {
    const c: V2 = [p.x + across[0] * o, p.z + across[1] * o];
    const a: V2 = [c[0] - p.dx * half, c[1] - p.dz * half];
    const d: V2 = [c[0] + p.dx * half, c[1] + p.dz * half];
    line(b, [a, d], 0.5);
  }
}

/** Stop line across the approaching half (keep left: the approach lane is on the left of travel). */
function stopLine(b: GeoBuilder, road: Road, s: number, sgn: number) {
  const p = at(road.pts, road.cum, s);
  // Travel direction towards the junction is +dir for sgn -1 (coming from lower s).
  const tx = sgn < 0 ? p.dx : -p.dx;
  const tz = sgn < 0 ? p.dz : -p.dz;
  const left: V2 = [tz, -tx];
  const a: V2 = [p.x + left[0] * 0.2, p.z + left[1] * 0.2];
  const d: V2 = [p.x + left[0] * (road.hw - 0.3), p.z + left[1] * (road.hw - 0.3)];
  line(b, [a, d], 0.35);
}

function paintedKerb(b: GeoBuilder, inner: V2[], side: 1 | -1) {
  const cum = cumulative(inner);
  const len = cum[cum.length - 1] ?? 0;
  for (let s = 0, k = 0; s + 0.9 < len; s += 0.9, k++) {
    const seg = slice(inner, cum, s, s + 0.9);
    const c: [number, number, number] = k % 2 ? [0.08, 0.08, 0.08] : [0.92, 0.9, 0.85];
    const nudged = offset(seg, side * -0.004);
    b.wall(nudged, 0.005, KERB - 0.005, side === 1 ? -1 : 1, 1, c);
  }
}

/** Helper for scatter code: is a point on a carriageway or a kerb? */
export const onRoadway = (net: Network, x: number, z: number, margin = 0) => net.roadClearance(x, z) < margin;
export { inCut };
