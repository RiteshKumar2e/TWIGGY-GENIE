import * as THREE from 'three';
import type { Clip, Human } from './humans';
import { metresPerDegree } from '../street/geo';

/**
 * Houses lining the delivery route where the map has no building data, and the street in front of
 * them: centre-line markings, footpaths, streetlights, trees, parked cars and people on foot. All of
 * it is simulated scenery (the route, imagery and mapped buildings are real). True scale (metres),
 * drawn with a few instanced meshes so hundreds of objects cost only a few draw calls.
 *
 * Frame: X east, Y up, −Z north, origin at the route's first point (see DeliveryMap's street layer).
 */
export interface StreetLot {
  x: number;
  z: number;
  /** Rotation about Y (radians) that lines the house's width up with the road. */
  rot: number;
  width: number; // along the road
  depth: number; // away from the road
  floors: 1 | 2 | 3;
  color: string;
  tank: boolean;
  /** +1 or −1: which way (along local X after rotation) the road is, for the front wall. */
  roadSide: 1 | -1;
}

const FLOOR_H = 3.1;
/** Road centre → centre of a planned house. */
const LOT_SETBACK = 12;

function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d')!);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** A white plaster facade with a row of windows per floor; the instance colour tints the plaster. */
function facadeTexture(floors: number) {
  return canvasTexture(256, 128 * floors, (g) => {
    const H = 128 * floors;
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, 256, H);
    for (let i = 0; i < 1400 * floors; i++) {
      g.fillStyle = Math.random() > 0.5 ? 'rgba(0,0,0,0.05)' : 'rgba(255,255,255,0.4)';
      g.fillRect(Math.random() * 256, Math.random() * H, 2, 2);
    }
    for (let f = 0; f < floors; f++) {
      const top = H - (f + 1) * 128;
      // Slab band between floors.
      g.fillStyle = 'rgba(60,50,40,0.18)';
      g.fillRect(0, top, 256, 6);
      for (const x of [34, 150]) {
        const y = top + 34;
        g.fillStyle = 'rgba(40,34,28,0.35)'; // sunshade shadow
        g.fillRect(x - 8, y - 12, 88, 8);
        g.fillStyle = '#3a3430';
        g.fillRect(x - 3, y - 3, 78, 64);
        const glass = g.createLinearGradient(0, y, 0, y + 58);
        glass.addColorStop(0, '#9fb6c2');
        glass.addColorStop(1, '#2f3f49');
        g.fillStyle = glass;
        g.fillRect(x, y, 72, 58);
        g.fillStyle = 'rgba(30,30,30,0.8)';
        for (let b = x + 8; b < x + 72; b += 10) g.fillRect(b, y, 2, 58); // grill
        g.fillRect(x + 35, y, 2, 58);
      }
    }
    // A door on the ground floor.
    g.fillStyle = '#5b341c';
    g.fillRect(112, H - 92, 30, 86);
    g.fillStyle = 'rgba(0,0,0,0.25)';
    g.fillRect(0, H - 8, 256, 8); // plinth
  });
}

const roofTexture = () =>
  canvasTexture(128, 128, (g) => {
    g.fillStyle = '#c9c1b2';
    g.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 900; i++) {
      g.fillStyle = Math.random() > 0.5 ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.12)';
      g.fillRect(Math.random() * 128, Math.random() * 128, 2, 2);
    }
    g.strokeStyle = 'rgba(90,80,70,0.5)';
    g.lineWidth = 6;
    g.strokeRect(3, 3, 122, 122); // parapet edge
  });

export interface StreetModel {
  root: THREE.Group;
  setLots: (lots: StreetLot[]) => void;
  /** Street furniture and people on foot along `route` (local metres, the same frame as the lots). */
  setDressing: (d: StreetDressing, route: XZ[]) => void;
  /** Per frame: walk the people and show each layer only from the zoom where it can be made out. */
  tick: (seconds: number, zoom: number, focus?: XZ) => void;
  /**
   * Rigged people (humans.ts) to walk the footpaths in place of the simple figures: each takes the
   * walker nearest the centre of the view, so a small pool covers what is on screen.
   */
  setPeople: (people: Human[]) => void;
  /** Fade the street back (for the close-up at the customer's door). */
  setGhost: (ghost: boolean) => void;
  dispose: () => void;
}

/** Smallest map zoom at which each layer is drawn (smaller things need a closer view). */
const MIN_ZOOM = { houses: 14.5, furniture: 16, markings: 16.5, people: 18 };

const CAR_COLOURS = ['#f2f2f0', '#c9ccce', '#8e9396', '#2b2e31', '#9b2f2b', '#284f7a', '#e9e4d6'];
const SHIRTS = ['#c0392b', '#2e86c1', '#f4d03f', '#ecf0f1', '#7d3c98', '#16a085', '#e67e22', '#34495e', '#d98880'];
const PANTS = ['#2c3e50', '#1b2631', '#5d4037', '#7f8c8d', '#283747'];
const SKINS = ['#8d5a3b', '#a2673f', '#b97c55', '#9a6142', '#c68e63'];
const GREENS = ['#3f6b2f', '#4f7d36', '#5b8a3c', '#3a5f2b'];

export function buildStreet(opts: { evening?: boolean } = {}): StreetModel {
  const root = new THREE.Group();
  const roofTex = roofTexture();
  const roof = new THREE.MeshStandardMaterial({ map: roofTex, roughness: 0.95, transparent: true });
  const facades = ([1, 2, 3] as const).map((f) => {
    const map = facadeTexture(f);
    return { map, mat: new THREE.MeshStandardMaterial({ map, roughness: 0.92, transparent: true }) };
  });
  const coping = new THREE.MeshStandardMaterial({ color: '#d2c8b6', roughness: 0.85, transparent: true });
  const wallMat = new THREE.MeshStandardMaterial({ color: '#e2d6bf', roughness: 0.95, transparent: true });
  const tankMat = new THREE.MeshStandardMaterial({ color: '#1d1f1e', roughness: 0.55, transparent: true });
  const pathMat = new THREE.MeshStandardMaterial({ color: '#b5aea2', roughness: 0.95, transparent: true, opacity: 0.88 });
  const mats = [roof, ...facades.map((f) => f.mat), coping, wallMat, tankMat, pathMat];

  // Dressing materials. Instance colours tint the white ones.
  const paint = new THREE.MeshStandardMaterial({ color: '#f2f2ee', roughness: 0.6 });
  const poleMat = new THREE.MeshStandardMaterial({ color: '#5d6466', roughness: 0.5, metalness: 0.6 });
  const lampMat = new THREE.MeshStandardMaterial({ color: '#fff6df', emissive: new THREE.Color('#ffd98a'), emissiveIntensity: opts.evening ? 2.4 : 0.35, roughness: 0.3 });
  const barkMat = new THREE.MeshStandardMaterial({ color: '#5a4434', roughness: 0.95 });
  const tinted = (roughness: number, metalness = 0) => new THREE.MeshStandardMaterial({ color: '#ffffff', roughness, metalness });
  const leafMat = tinted(0.85);
  const carMat = tinted(0.35, 0.4);
  const glassMat = new THREE.MeshStandardMaterial({ color: '#27323a', roughness: 0.1, metalness: 0.5 });
  const tyreMat = new THREE.MeshStandardMaterial({ color: '#151515', roughness: 0.9 });
  const clothMat = tinted(0.85);
  const skinMat = tinted(0.6);
  const dressMats = [paint, poleMat, lampMat, barkMat, leafMat, carMat, glassMat, tyreMat, clothMat, skinMat];

  // Unit geometries with their base at y = 0; instances scale them.
  const unitBox = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const tankGeo = new THREE.CylinderGeometry(0.5, 0.5, 1, 18).translate(0, 0.5, 0);
  const poleGeo = new THREE.CylinderGeometry(0.06, 0.09, 1, 8).translate(0, 0.5, 0);
  const trunkGeo = new THREE.CylinderGeometry(0.14, 0.2, 1, 8).translate(0, 0.5, 0);
  const canopyGeo = new THREE.IcosahedronGeometry(1, 1);
  const headGeo = new THREE.SphereGeometry(1, 10, 8);
  const legGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, -0.5, 0); // hangs from the hip
  const geos = [unitBox, tankGeo, poleGeo, trunkGeo, canopyGeo, headGeo, legGeo];

  let meshes: THREE.InstancedMesh[] = [];
  let dressing: THREE.InstancedMesh[] = [];
  const drop = (list: THREE.InstancedMesh[]) => {
    for (const m of list) {
      root.remove(m);
      m.dispose();
    }
  };
  const finish = (list: THREE.InstancedMesh[], minZoom: number, ...add: THREE.InstancedMesh[]) => {
    for (const m of add) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      m.frustumCulled = false; // instances spread over kilometres; the map does the culling work
      m.userData.minZoom = minZoom;
      root.add(m);
      list.push(m);
    }
  };

  const q = new THREE.Quaternion();
  const q2 = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const zAxis = new THREE.Vector3(0, 0, 1);
  const m4 = new THREE.Matrix4();
  const v3 = new THREE.Vector3();
  const s3 = new THREE.Vector3();
  const col = new THREE.Color();
  /** Matrix for a unit shape at (x, y, z), turned `yaw` about Y, scaled (sx, sy, sz). */
  const at = (x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number) => {
    q.setFromAxisAngle(up, yaw);
    return m4.compose(v3.set(x, y, z), q, s3.set(sx, sy, sz));
  };

  const setLots = (lots: StreetLot[]) => {
    drop(meshes);
    meshes = [];
    if (!lots.length) return;
    const place = (lot: StreetLot, lx: number, ly: number, lz: number, sx: number, sy: number, sz: number) => {
      q.setFromAxisAngle(up, lot.rot);
      const off = new THREE.Vector3(lx, 0, lz).applyQuaternion(q);
      return m4.compose(new THREE.Vector3(lot.x + off.x, ly, lot.z + off.z), q, new THREE.Vector3(sx, sy, sz));
    };
    // Bodies, one instanced mesh per floor count (each has its own window rows).
    for (const f of [1, 2, 3] as const) {
      const group = lots.filter((l) => l.floors === f);
      if (!group.length) continue;
      const side = facades[f - 1]!.mat;
      const mesh = new THREE.InstancedMesh(unitBox, [side, side, roof, roof, side, side], group.length);
      group.forEach((l, i) => {
        // Local X is depth (away from the road), local Z is width (along it).
        mesh.setMatrixAt(i, place(l, 0, 0, 0, l.depth, f * FLOOR_H + 0.4, l.width));
        mesh.setColorAt(i, col.set(l.color));
      });
      finish(meshes, MIN_ZOOM.houses, mesh);
    }
    // Parapet coping round each roof.
    const cop = new THREE.InstancedMesh(unitBox, coping, lots.length);
    lots.forEach((l, i) => cop.setMatrixAt(i, place(l, 0, l.floors * FLOOR_H + 0.4, 0, l.depth + 0.25, 0.9, l.width + 0.25)));
    // Low compound wall on the road side, at least 5 m from the road centre (the footpath is in front of it).
    const wall = new THREE.InstancedMesh(unitBox, wallMat, lots.length);
    lots.forEach((l, i) => wall.setMatrixAt(i, place(l, l.roadSide * Math.min(l.depth / 2 + 2.0, LOT_SETBACK - 5), 0, 0, 0.22, 1.25, l.width + 1.2)));
    finish(meshes, MIN_ZOOM.houses, cop, wall);
    // Paved footpath along the frontage.
    const path = new THREE.InstancedMesh(unitBox, pathMat, lots.length);
    lots.forEach((l, i) => path.setMatrixAt(i, place(l, l.roadSide * (LOT_SETBACK - KERB.path), 0, 0, 1.3, 0.12, 12)));
    finish(meshes, MIN_ZOOM.furniture, path);
    // Black water tanks on most terraces.
    const withTank = lots.filter((l) => l.tank);
    if (withTank.length) {
      const tank = new THREE.InstancedMesh(tankGeo, tankMat, withTank.length);
      withTank.forEach((l, i) => tank.setMatrixAt(i, place(l, -l.roadSide * (l.depth / 2 - 1.4), l.floors * FLOOR_H + 1.3, l.width / 2 - 1.3, 1.1, 1.15, 1.1)));
      finish(meshes, MIN_ZOOM.houses, tank);
    }
  };

  // People on foot: torso, head and two legs each, re-posed every frame.
  let walkers: Walker[] = [];
  let walkRoute: XZ[] = [];
  let walkCum: number[] = [];
  let bodies: THREE.InstancedMesh | null = null;
  let heads: THREE.InstancedMesh | null = null;
  let legs: THREE.InstancedMesh | null = null;

  const setDressing = (d: StreetDressing, route: XZ[]) => {
    drop(dressing);
    dressing = [];
    bodies = heads = legs = null;
    const n = (list: unknown[]) => Math.max(1, list.length);
    // Centre-line dashes.
    if (d.dashes.length) {
      const dash = new THREE.InstancedMesh(unitBox, paint, d.dashes.length);
      d.dashes.forEach((p, i) => dash.setMatrixAt(i, at(p.x, 0.005, p.z, p.yaw, 3, 0.02, 0.13)));
      finish(dressing, MIN_ZOOM.markings, dash);
    }
    // Streetlights: pole, an arm over the road, the lamp.
    if (d.lights.length) {
      const pole = new THREE.InstancedMesh(poleGeo, poleMat, n(d.lights));
      const arm = new THREE.InstancedMesh(unitBox, poleMat, n(d.lights));
      const lamp = new THREE.InstancedMesh(unitBox, lampMat, n(d.lights));
      d.lights.forEach((p, i) => {
        // Towards the road: the right-hand normal of travel for a post on the left, and vice versa.
        const tx = Math.sin(p.yaw) * p.side;
        const tz = Math.cos(p.yaw) * p.side;
        const armYaw = Math.atan2(-tz, tx);
        pole.setMatrixAt(i, at(p.x, 0, p.z, 0, 1, 6.2, 1));
        arm.setMatrixAt(i, at(p.x + tx * 0.65, 6.08, p.z + tz * 0.65, armYaw, 1.3, 0.07, 0.07));
        lamp.setMatrixAt(i, at(p.x + tx * 1.25, 5.98, p.z + tz * 1.25, armYaw, 0.55, 0.1, 0.24));
      });
      finish(dressing, MIN_ZOOM.furniture, pole, arm, lamp);
    }
    // Trees: trunk and a rounded canopy, sizes and greens varied.
    if (d.trees.length) {
      const trunk = new THREE.InstancedMesh(trunkGeo, barkMat, d.trees.length);
      const canopy = new THREE.InstancedMesh(canopyGeo, leafMat, d.trees.length);
      d.trees.forEach((p, i) => {
        const h = 2.3 + p.r * 1.4;
        trunk.setMatrixAt(i, at(p.x, 0, p.z, 0, 1, h + 0.6, 1));
        canopy.setMatrixAt(i, at(p.x, h + 1.2, p.z, p.r * 6, 1.7 + p.r * 0.9, 1.35 + p.r * 0.6, 1.6 + p.r * 0.9));
        canopy.setColorAt(i, col.set(GREENS[Math.floor(p.r * GREENS.length)]!));
      });
      finish(dressing, MIN_ZOOM.furniture, trunk, canopy);
    }
    // Parked cars: tyres, body, glasshouse.
    if (d.cars.length) {
      const tyres = new THREE.InstancedMesh(unitBox, tyreMat, d.cars.length);
      const body = new THREE.InstancedMesh(unitBox, carMat, d.cars.length);
      const cabin = new THREE.InstancedMesh(unitBox, glassMat, d.cars.length);
      d.cars.forEach((p, i) => {
        const len = 3.8 + p.r * 0.7;
        const fx = Math.cos(p.yaw);
        const fz = -Math.sin(p.yaw);
        tyres.setMatrixAt(i, at(p.x, 0, p.z, p.yaw, len - 0.5, 0.55, 1.72));
        body.setMatrixAt(i, at(p.x, 0.3, p.z, p.yaw, len, 0.68, 1.74));
        body.setColorAt(i, col.set(CAR_COLOURS[Math.floor(p.r * CAR_COLOURS.length)]!));
        cabin.setMatrixAt(i, at(p.x - fx * 0.25, 0.98, p.z - fz * 0.25, p.yaw, len * 0.52, 0.52, 1.52));
      });
      finish(dressing, MIN_ZOOM.furniture, tyres, body, cabin);
    }
    // People on foot.
    walkers = d.walkers;
    assigned.clear();
    for (const h of people) h.root.visible = false;
    walkRoute = route;
    walkCum = cumulative(route);
    if (walkers.length && route.length > 1) {
      bodies = new THREE.InstancedMesh(unitBox, clothMat, walkers.length);
      heads = new THREE.InstancedMesh(headGeo, skinMat, walkers.length);
      legs = new THREE.InstancedMesh(legGeo, clothMat, walkers.length * 2);
      walkers.forEach((w, i) => {
        bodies!.setColorAt(i, col.set(SHIRTS[Math.floor(w.r * 97) % SHIRTS.length]!));
        heads!.setColorAt(i, col.set(SKINS[Math.floor(w.r * 31) % SKINS.length]!));
        const pants = PANTS[Math.floor(w.r * 53) % PANTS.length]!;
        legs!.setColorAt(i * 2, col.set(pants));
        legs!.setColorAt(i * 2 + 1, col.set(pants));
      });
      finish(dressing, MIN_ZOOM.people, bodies, heads, legs);
    }
  };

  // Rigged people: a pool handed to the walkers nearest the focus (centre of the view).
  let people: Human[] = [];
  const peopleRoot = new THREE.Group();
  root.add(peopleRoot);
  const assigned = new Map<number, Human>();
  const WALK_CLIPS: Clip[] = ['walk_neutral', 'walk_stroll', 'walk_slow'];
  const setPeople = (list: Human[]) => {
    for (const h of people) peopleRoot.remove(h.root);
    assigned.clear();
    people = list;
    for (const h of people) {
      h.root.visible = false;
      peopleRoot.add(h.root);
    }
  };
  const walkPeople = (seconds: number, focus: XZ) => {
    const near = walkers
      .map((w, i) => ({ i, p: walkerAt(w, walkRoute, walkCum, seconds) }))
      .map((e) => ({ ...e, d: Math.hypot(e.p.x - focus[0], e.p.z - focus[1]) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, people.length);
    const wanted = new Set(near.map((e) => e.i));
    for (const [i, h] of assigned) if (!wanted.has(i)) assigned.delete(i), (h.root.visible = false);
    const free = people.filter((h) => ![...assigned.values()].includes(h));
    for (const e of near) {
      let h = assigned.get(e.i);
      if (!h) {
        h = free.shift();
        if (!h) continue;
        assigned.set(e.i, h);
      }
      const w = walkers[e.i]!;
      const clip = WALK_CLIPS[Math.floor(w.r * 97) % WALK_CLIPS.length]!;
      h.root.visible = true;
      h.root.position.set(e.p.x, 0, e.p.z);
      h.root.rotation.y = e.p.yaw + Math.PI / 2; // the figure faces +Z; `yaw` turns +X to the direction of travel
      h.pose([{ clip, time: h.walkTime(clip, e.p.stride), weight: 1 }]);
    }
  };

  const hip = new THREE.Vector3();
  const tick = (seconds: number, zoom: number, focus?: XZ) => {
    for (const m of meshes) m.visible = zoom >= m.userData.minZoom;
    for (const m of dressing) m.visible = zoom >= m.userData.minZoom;
    const rigged = people.length > 0 && walkers.length > 0;
    peopleRoot.visible = rigged && zoom >= MIN_ZOOM.people;
    for (const m of [bodies, heads, legs]) if (m && rigged) m.visible = false;
    if (rigged) {
      if (zoom >= MIN_ZOOM.people) walkPeople(seconds, focus ?? [0, 0]);
      return;
    }
    if (!bodies || !heads || !legs || zoom < MIN_ZOOM.people) return;
    walkers.forEach((w, i) => {
      const p = walkerAt(w, walkRoute, walkCum, seconds);
      const swing = 0.42 * Math.sin((p.stride / 0.72) * Math.PI);
      const bob = 0.02 * Math.abs(Math.cos((p.stride / 0.72) * Math.PI));
      const tall = 0.94 + w.r * 0.12;
      bodies!.setMatrixAt(i, at(p.x, 0.86 * tall + bob, p.z, p.yaw, 0.24, 0.6 * tall, 0.4));
      heads!.setMatrixAt(i, at(p.x, 1.6 * tall + bob, p.z, p.yaw, 0.1, 0.12, 0.1));
      for (const [k, sideZ, sign] of [[0, 0.1, 1], [1, -0.1, -1]] as const) {
        q.setFromAxisAngle(up, p.yaw);
        hip.set(0, 0, sideZ).applyQuaternion(q);
        q2.setFromAxisAngle(zAxis, swing * sign);
        q.multiply(q2);
        legs!.setMatrixAt(i * 2 + k, m4.compose(v3.set(p.x + hip.x, 0.88 * tall + bob, p.z + hip.z), q, s3.set(0.13, 0.86 * tall, 0.14)));
      }
    });
    bodies.instanceMatrix.needsUpdate = true;
    heads.instanceMatrix.needsUpdate = true;
    legs.instanceMatrix.needsUpdate = true;
  };

  let ghosted = false;
  return {
    root,
    setLots,
    setDressing,
    tick,
    setPeople,
    setGhost: (ghost) => {
      if (ghost === ghosted) return;
      ghosted = ghost;
      for (const m of mats) {
        m.opacity = ghost ? 0.28 : m === pathMat ? 0.88 : 1;
        m.depthWrite = !ghost;
      }
    },
    dispose: () => {
      drop(meshes);
      drop(dressing);
      meshes = [];
      dressing = [];
      geos.forEach((g) => g.dispose());
      roofTex.dispose();
      facades.forEach((f) => f.map.dispose());
      mats.forEach((m) => m.dispose());
      dressMats.forEach((m) => m.dispose());
    },
  };
}

/* ------------------------------------------------------------------------------------------ */
/* Lot planning                                                                                */
/* ------------------------------------------------------------------------------------------ */

type XZ = [number, number];
export interface StreetFrame {
  lng0: number;
  lat0: number;
  toLocal: (lng: number, lat: number) => XZ;
}

export function streetFrame(lng0: number, lat0: number): StreetFrame {
  const k = metresPerDegree(lat0);
  return { lng0, lat0, toLocal: (lng, lat) => [(lng - lng0) * k.lon, -(lat - lat0) * k.lat] };
}

const PALETTE = ['#efe4cf', '#e8d9b5', '#f2e6d8', '#d9e2d3', '#ead2c4', '#e4dccb', '#f0d9b5', '#cfd9e0', '#e9c9a8', '#dfe6ea'];

function hash2(x: number, z: number) {
  let h = Math.imul(Math.round(x * 10) | 0, 73856093) ^ Math.imul(Math.round(z * 10) | 0, 19349663);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function distToPolyline(p: XZ, pts: XZ[]) {
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const [ax, az] = pts[i - 1]!;
    const [bx, bz] = pts[i]!;
    const dx = bx - ax;
    const dz = bz - az;
    const len2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - az) * dz) / len2));
    best = Math.min(best, Math.hypot(p[0] - ax - t * dx, p[1] - az - t * dz));
  }
  return best;
}

/**
 * Plots along both sides of the route, one about every 12 m, facing the road. A plot is skipped
 * where it would sit on the road itself (bends, crossings), overlap another plot, overlap a real
 * mapped building (`occupied` boxes, local metres), or crowd the restaurant or the customer's home.
 */
export function planLots(route: XZ[], occupied: Array<[number, number, number, number]>, opts: { clearStart: number; clearEnd: number }): StreetLot[] {
  if (route.length < 2) return [];
  const cum = [0];
  for (let i = 1; i < route.length; i++) cum.push(cum[i - 1]! + Math.hypot(route[i]![0] - route[i - 1]![0], route[i]![1] - route[i - 1]![1]));
  const total = cum.at(-1)!;
  const SETBACK = LOT_SETBACK;
  const lots: StreetLot[] = [];
  const end = route.at(-1)!;
  const start = route[0]!;
  let seg = 1;
  for (let s = 20; s < total - 10; s += 12) {
    while (seg < route.length - 1 && cum[seg]! < s) seg++;
    const a = route[seg - 1]!;
    const b = route[seg]!;
    const segLen = cum[seg]! - cum[seg - 1]! || 1;
    const t = (s - cum[seg - 1]!) / segLen;
    const px = a[0] + (b[0] - a[0]) * t;
    const pz = a[1] + (b[1] - a[1]) * t;
    const dx = (b[0] - a[0]) / segLen;
    const dz = (b[1] - a[1]) / segLen;
    const heading = Math.atan2(dx, -dz); // radians, clockwise from north
    for (const side of [1, -1] as const) {
      // Left-hand normal of the direction of travel is (dz, −dx) in this frame (−Z is north).
      const c: XZ = [px + dz * side * SETBACK, pz - dx * side * SETBACK];
      if (Math.hypot(c[0] - end[0], c[1] - end[1]) < opts.clearEnd) continue;
      if (Math.hypot(c[0] - start[0], c[1] - start[1]) < opts.clearStart) continue;
      if (distToPolyline(c, route) < SETBACK - 1.5) continue;
      if (lots.some((l) => Math.hypot(l.x - c[0], l.z - c[1]) < 10.5)) continue;
      if (occupied.some(([x0, z0, x1, z1]) => c[0] > x0 - 2 && c[0] < x1 + 2 && c[1] > z0 - 2 && c[1] < z1 + 2)) continue;
      const r = hash2(c[0], c[1]);
      const r2 = hash2(c[1], c[0]);
      lots.push({
        x: c[0],
        z: c[1],
        rot: -heading,
        width: 7.5 + r * 2.5,
        depth: 8.5 + r2 * 3,
        floors: r < 0.35 ? 1 : r < 0.78 ? 2 : 3,
        color: PALETTE[Math.floor(r2 * PALETTE.length)]!,
        tank: r2 > 0.3,
        // In the house's own frame (rotated so −Z runs along the road), the road is on +X for plots
        // on the left of travel and −X for plots on the right.
        roadSide: side === 1 ? 1 : -1,
      });
    }
  }
  return lots;
}

/* ------------------------------------------------------------------------------------------ */
/* Street dressing: markings, footpaths, streetlights, trees, parked cars, people on foot      */
/* ------------------------------------------------------------------------------------------ */

/** Distances from the road centre line, metres. */
const KERB = { car: 2.5, light: 3.5, path: 4.05, tree: 4.35 };

export interface Placed {
  x: number;
  z: number;
  /** Rotation about Y (radians) turning local +X along the road's direction of travel. */
  yaw: number;
  /** +1 left of travel, −1 right. */
  side: 1 | -1;
  r: number; // 0..1, stable per spot, for size and colour variety
}

export interface Walker {
  /** Distance along the route where this person's stretch of footpath starts, and its length. */
  s0: number;
  len: number;
  side: 1 | -1;
  offset: number;
  speed: number; // m/s
  phase: number; // seconds, so they do not all turn round together
  r: number;
}

export interface StreetDressing {
  dashes: Placed[];
  lights: Placed[];
  trees: Placed[];
  cars: Placed[];
  walkers: Walker[];
}

/** Point and direction `s` metres along a polyline with cumulative lengths `cum`. */
function pointAt(route: XZ[], cum: number[], s: number) {
  let lo = 1;
  let hi = route.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid]! < s) lo = mid + 1;
    else hi = mid;
  }
  const a = route[lo - 1]!;
  const b = route[lo]!;
  const len = cum[lo]! - cum[lo - 1]! || 1;
  const t = Math.min(1, Math.max(0, (s - cum[lo - 1]!) / len));
  return { x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t, dx: (b[0] - a[0]) / len, dz: (b[1] - a[1]) / len };
}

export function cumulative(route: XZ[]) {
  const cum = [0];
  for (let i = 1; i < route.length; i++) cum.push(cum[i - 1]! + Math.hypot(route[i]![0] - route[i - 1]![0], route[i]![1] - route[i - 1]![1]));
  return cum;
}

/** Where a person on foot is `t` seconds in: pacing up and down their stretch of footpath. */
export function walkerAt(w: Walker, route: XZ[], cum: number[], t: number) {
  const d = (t + w.phase) * w.speed;
  const lap = d % (2 * w.len);
  const back = lap > w.len;
  const s = w.s0 + (back ? 2 * w.len - lap : lap);
  const p = pointAt(route, cum, s);
  const dir = back ? -1 : 1;
  return {
    x: p.x + p.dz * w.side * w.offset,
    z: p.z - p.dx * w.side * w.offset,
    yaw: Math.atan2(-p.dz * dir, p.dx * dir),
    stride: d,
  };
}

/**
 * Street furniture along the route, avoiding bends (where an offset would land on the road),
 * mapped buildings, the restaurant and the customer's door. `lite` halves the density (phones).
 */
export function planDressing(route: XZ[], occupied: Array<[number, number, number, number]>, opts: { lite: boolean }): StreetDressing {
  const out: StreetDressing = { dashes: [], lights: [], trees: [], cars: [], walkers: [] };
  if (route.length < 2) return out;
  const cum = cumulative(route);
  const total = cum.at(-1)!;
  const inBuilding = (x: number, z: number) => occupied.some(([x0, z0, x1, z1]) => x > x0 - 0.5 && x < x1 + 0.5 && z > z0 - 0.5 && z < z1 + 0.5);
  /** Straight road for ±`reach` metres around s (no turn sharper than ~20°). */
  const straight = (s: number, reach: number) => {
    const a = pointAt(route, cum, Math.max(0, s - reach));
    const b = pointAt(route, cum, Math.min(total, s + reach));
    return a.dx * b.dx + a.dz * b.dz > 0.94;
  };
  const at = (s: number, side: 1 | -1, offset: number): Placed | null => {
    const p = pointAt(route, cum, s);
    const x = p.x + p.dz * side * offset;
    const z = p.z - p.dx * side * offset;
    if (distToPolyline([x, z], route) < offset - 0.4) return null; // another stretch of the road is here
    if (inBuilding(x, z)) return null;
    return { x, z, yaw: Math.atan2(-p.dz, p.dx), side, r: hash2(x, z) };
  };
  const step = opts.lite ? 2 : 1;
  // Centre-line dashes (3 m dash, 6 m gap) on straight stretches; none in the last metres at the door.
  for (let s = 12; s < total - 8; s += 9) if (straight(s, 6)) {
    const p = pointAt(route, cum, s);
    out.dashes.push({ x: p.x, z: p.z, yaw: Math.atan2(-p.dz, p.dx), side: 1, r: 0 });
  }
  // Streetlights every ~34 m, alternating sides.
  let k = 0;
  for (let s = 18; s < total - 10; s += 34 * step, k++) {
    const p = straight(s, 4) ? at(s, k % 2 ? 1 : -1, KERB.light) : null;
    if (p) out.lights.push(p);
  }
  // Roadside trees, irregular.
  for (let s = 26; s < total - 12; s += 15 * step) {
    const side: 1 | -1 = hash2(s, 7) > 0.5 ? 1 : -1;
    if (hash2(s, 3) < 0.4) continue;
    const p = at(s, side, KERB.tree);
    if (p && !out.lights.some((l) => Math.hypot(l.x - p.x, l.z - p.z) < 5)) out.trees.push(p);
  }
  // A few cars parked at the kerb, on straight road, away from the restaurant and the door.
  for (let s = 40; s < total - 25; s += 11) {
    if (hash2(s, 11) > (opts.lite ? 0.1 : 0.17) || !straight(s, 7)) continue;
    const p = at(s, hash2(s, 13) > 0.5 ? 1 : -1, KERB.car);
    if (p && !out.cars.some((c) => Math.hypot(c.x - p.x, c.z - p.z) < 7)) out.cars.push(p);
  }
  // People on foot, each pacing a stretch of footpath. Some near the door, none on its doorstep.
  const count = Math.min(opts.lite ? 8 : 22, Math.floor(total / 25));
  for (let i = 0; i < count; i++) {
    const r = hash2(i * 17.3, total);
    const len = 18 + r * 30;
    const s0 = Math.max(15, Math.min(total - 14 - len, hash2(i, 5.5) * total));
    if (s0 + len > total - 14 || s0 < 15) continue;
    out.walkers.push({ s0, len, side: hash2(i, 9.1) > 0.5 ? 1 : -1, offset: KERB.path + (r - 0.5) * 0.5, speed: 1.05 + r * 0.45, phase: hash2(i, 2.2) * 60, r });
  }
  // Two neighbours on the footpath within sight of the door (never on its doorstep).
  if (total > 90) for (const [side, r] of [[1, 0.31], [-1, 0.77]] as const) {
    const len = 22 + r * 14;
    out.walkers.push({ s0: total - 14 - len, len, side, offset: KERB.path, speed: 1.1 + r * 0.3, phase: r * 40, r });
  }
  return out;
}
