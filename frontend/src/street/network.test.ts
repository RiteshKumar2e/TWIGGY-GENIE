import { describe, expect, it } from 'vitest';
import { approachPhaseA, at, buildNetwork, project, signalState, type V2, footprintReachesLine } from './network';
import { buildRiderPath, stationMap } from './riderRoute';
import type { RoadLine } from './data.worker';

const line = (cls: RoadLine['cls'], pts: V2[], oneway = false): RoadLine => ({ cls, oneway, bridge: false, pts: pts.flat() });

/**
 * A four-way junction at the origin where the rider's route TURNS: it comes up from the south and
 * leaves to the east. The other two legs (west, north) are a separate mapped street.
 */
function turningJunction() {
  const route: V2[] = [[0, 300], [0, 0], [300, 0]];
  const lines = [
    line('primary', [[0, 300], [0, 0]]),
    line('primary', [[0, 0], [300, 0]]),
    line('secondary', [[-300, 0], [0, 0], [0, -300]]),
  ];
  const net = buildNetwork(lines, route);
  const j = net.junctions.find((q) => Math.hypot(q.x, q.z) < 3 && q.signal);
  return { net, j };
}

describe('signal phases by approach direction', () => {
  it('gives perpendicular legs of a turning route different phases, collinear legs the same', () => {
    const { net, j } = turningJunction();
    expect(j).toBeTruthy();
    // Phase of every approach (leg) of the junction, with the direction it comes from.
    const legs: Array<{ dir: V2; a: boolean }> = [];
    for (const arm of j!.arms) {
      for (const side of [-1, 1] as const) {
        const s = arm.s + side * (arm.r + 6);
        if (s < 0 || s > arm.road.len) continue;
        const k = Math.max(0, Math.min(arm.road.pts.length - 1, side < 0 ? 0 : arm.road.pts.length - 1));
        const p = arm.road.pts[k]!;
        const l = Math.hypot(p[0], p[1]) || 1;
        legs.push({ dir: [p[0] / l, p[1] / l], a: approachPhaseA(j!, arm.road, arm.s, arm.r, side) });
      }
    }
    expect(legs.length).toBeGreaterThanOrEqual(3);
    for (const x of legs)
      for (const y of legs) {
        const dot = Math.abs(x.dir[0] * y.dir[0] + x.dir[1] * y.dir[1]);
        if (dot < 0.3) expect(x.a).not.toBe(y.a); // crossing approaches: never the same green
        if (dot > 0.9) expect(x.a).toBe(y.a); // opposite approaches on one line: the same phase
      }
    void net;
  });

  it('never shows green to two crossing approaches at once, all through the cycle', () => {
    const { j } = turningJunction();
    for (let t = 0; t < 40; t += 0.25) {
      const a = signalState(j!, true, t);
      const b = signalState(j!, false, t);
      expect(a === 'green' && b === 'green').toBe(false);
    }
  });

  it("puts the rider's stop line and the lamp facing the rider on the same phase", () => {
    const { net, j } = turningJunction();
    const lane = net.lanes.find((l) => l.road === net.route && l.dir === 1)!;
    const stop = lane.stops.find((s) => s.junction === j)!;
    expect(stop).toBeTruthy();
    const arm = j!.arms.find((a) => a.road === net.route)!;
    // signals.ts builds the head for this approach with side −1 (from the route's lower-s side).
    expect(approachPhaseA(j!, net.route, arm.s, arm.r, -1)).toBe(stop.phaseA);
  });
});

describe('footprintReachesLine (no building on the rider road)', () => {
  // A straight route along z = 0 from x = 0 to x = 200, carriageway half width 3.5 (+0.6 kerb room).
  const reaches = footprintReachesLine([[0, 0], [200, 0]], 4.1);
  const box = (x0: number, z0: number, x1: number, z1: number): Array<[number, number]> => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];

  it('catches a route that STARTS inside a building (no edge near the centreline)', () => {
    expect(reaches(box(-30, -30, 30, 30))).toBe(true);
  });
  it('catches a route running through a building', () => {
    expect(reaches(box(50, -10, 70, 10))).toBe(true);
  });
  it('catches a building whose wall stands on the carriageway', () => {
    expect(reaches(box(50, 3, 70, 20))).toBe(true);
  });
  it('keeps a building beside the road, beyond the carriageway and the kerb room', () => {
    expect(reaches(box(50, 4.5, 70, 20))).toBe(false);
    expect(reaches(box(50, -20, 70, -4.5))).toBe(false);
  });
  it('keeps a building far away and past the route end', () => {
    expect(reaches(box(220, -5, 240, 5))).toBe(false);
  });
});

describe('stop lines: before the zebra, and at the same place on the rider path', () => {
  /** A winding 1.2 km route (many curves, so lane, road and rider path lengths drift apart) that ends
   * at a signalised crossroads. */
  function windingRoute() {
    const route: V2[] = [];
    // Two full S-waves (back on x = 0 at the junction), then straight through it.
    for (let i = 0; i <= 120; i++) route.push([Math.sin((i * Math.PI) / 30) * 20, 1200 - i * 10]);
    route.push([0, -300]);
    const end = 120;
    const lines = [
      line('primary', route),
      line('secondary', [[-300, 0], [300, 0]]),
    ];
    const net = buildNetwork(lines, route);
    const j = net.junctions.find((q) => Math.hypot(q.x, q.z) < 15 && q.signal);
    return { net, j, end };
  }

  it('puts every route stop line outside the zebra of its approach (scooter front + margin fits before it)', () => {
    const { net, j } = windingRoute();
    expect(j).toBeTruthy();
    const lane = net.lanes.find((l) => l.road === net.route && l.dir === 1)!;
    const st = lane.stops.find((s) => s.junction === j)!;
    expect(st).toBeTruthy();
    const p = at(lane.pts, lane.cum, st.s);
    const arm = j!.arms.find((a) => a.road === net.route)!;
    const sStopRoad = project(net.route.pts, net.route.cum, p.x, p.z).s;
    // Approach from lower s: the zebra spans [arm.s - (arm.r - 1.6) - 1.5, ... + 1.5].
    const zebraNear = arm.s - (arm.r - 1.6) - 1.5;
    expect(sStopRoad).toBeLessThan(zebraNear - 0.5);
    expect(sStopRoad).toBeGreaterThan(zebraNear - 3);
  });

  it('maps the stop line onto the rider path where it really is (not by a global length ratio)', () => {
    const { net, j } = windingRoute();
    const lane = net.lanes.find((l) => l.road === net.route && l.dir === 1)!;
    const st = lane.stops.find((s) => s.junction === j)!;
    const path = buildRiderPath(net.route.pts, net.route.hw, 40);
    const map = stationMap(lane.pts, lane.cum, path);
    const p = at(lane.pts, lane.cum, st.s);
    const along = (l: number) => {
      const q = path.pose(l);
      return (p.x - q.x) * q.dx + (p.z - q.z) * q.dz; // + = the stop line is still ahead of station l
    };
    expect(Math.abs(along(map.toPath(st.s)))).toBeLessThan(0.3);
    // Round trip.
    expect(Math.abs(map.toLane(map.toPath(st.s)) - st.s)).toBeLessThan(0.5);
    // Monotone over the whole route.
    let prev = -Infinity;
    for (let s = 0; s <= lane.len; s += 7) {
      const l = map.toPath(s);
      expect(l).toBeGreaterThanOrEqual(prev);
      prev = l;
    }
  });
});

