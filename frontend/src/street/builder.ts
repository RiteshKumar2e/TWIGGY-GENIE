import * as THREE from 'three';

/** Accumulates triangles for one merged mesh (one material, one draw call). */
export class GeoBuilder {
  pos: number[] = [];
  nor: number[] = [];
  uv: number[] = [];
  col: number[] = [];
  idx: number[] = [];
  /** Extra per-vertex attribute (e.g. a facade variant), 4 floats per vertex. */
  extra: number[] = [];
  withColor = false;
  withExtra = false;
  /** Extra attribute for vertices that do not pass one. */
  defaultExtra: [number, number, number, number] = [0, 0, 0, 0];

  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, c?: [number, number, number], e?: [number, number, number, number]): number {
    this.pos.push(x, y, z);
    this.nor.push(nx, ny, nz);
    this.uv.push(u, v);
    if (c) {
      this.col.push(c[0], c[1], c[2]);
      this.withColor = true;
    } else if (this.withColor) this.col.push(1, 1, 1);
    if (e) {
      this.extra.push(e[0], e[1], e[2], e[3]);
      this.withExtra = true;
    } else if (this.withExtra) this.extra.push(...this.defaultExtra);
    return this.pos.length / 3 - 1;
  }

  tri(a: number, b: number, c: number) {
    this.idx.push(a, b, c);
  }

  quad(a: number, b: number, c: number, d: number) {
    this.idx.push(a, b, c, a, c, d);
  }

  /** Horizontal strip between two polylines of equal length at height y, world-space UV / `tile` metres. */
  strip(left: Array<[number, number]>, right: Array<[number, number]>, y: number, tile: number) {
    for (let i = 0; i < left.length; i++) {
      const l = left[i]!;
      const r = right[i]!;
      this.vertex(l[0], y, l[1], 0, 1, 0, l[0] / tile, l[1] / tile);
      this.vertex(r[0], y, r[1], 0, 1, 0, r[0] / tile, r[1] / tile);
    }
    const base = this.pos.length / 3 - left.length * 2;
    for (let i = 0; i + 1 < left.length; i++) {
      const a = base + i * 2;
      // Winding so the face points up (+y) whichever side `left` is on.
      const l0 = left[i]!;
      const r0 = right[i]!;
      const l1 = left[i + 1]!;
      const cross = (r0[0] - l0[0]) * (l1[1] - l0[1]) - (r0[1] - l0[1]) * (l1[0] - l0[0]);
      if (cross > 0) this.quad(a, a + 2, a + 3, a + 1);
      else this.quad(a, a + 1, a + 3, a + 2);
    }
  }

  /** Vertical wall along a polyline from y0 to y1, facing `side` (+1 left of travel, -1 right). */
  wall(line: Array<[number, number]>, y0: number, y1: number, side: 1 | -1, tile: number, color?: [number, number, number]) {
    let u = 0;
    for (let i = 0; i + 1 < line.length; i++) {
      const a = line[i]!;
      const b = line[i + 1]!;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-4) continue;
      const dx = (b[0] - a[0]) / len;
      const dz = (b[1] - a[1]) / len;
      const nx = dz * side;
      const nz = -dx * side;
      const v0 = this.vertex(a[0], y0, a[1], nx, 0, nz, u / tile, y0 / tile, color);
      const v1 = this.vertex(b[0], y0, b[1], nx, 0, nz, (u + len) / tile, y0 / tile, color);
      const v2 = this.vertex(b[0], y1, b[1], nx, 0, nz, (u + len) / tile, y1 / tile, color);
      const v3 = this.vertex(a[0], y1, a[1], nx, 0, nz, u / tile, y1 / tile, color);
      if (side === 1) this.quad(v0, v3, v2, v1);
      else this.quad(v0, v1, v2, v3);
      u += len;
    }
  }

  /** Axis-free box: centre, half extents along a heading (dx, dz). */
  box(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, dx: number, dz: number, tile: number, color?: [number, number, number]) {
    const px = -dz; // across
    const pz = dx;
    const corner = (sa: number, sb: number): [number, number] => [cx + dx * hz * sa + px * hx * sb, cz + dz * hz * sa + pz * hx * sb];
    const c = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
    const y0 = cy - hy;
    const y1 = cy + hy;
    for (let i = 0; i < 4; i++) this.wall([c[i]!, c[(i + 1) % 4]!], y0, y1, 1, tile, color);
    const top = c.map(([x, z]) => this.vertex(x, y1, z, 0, 1, 0, x / tile, z / tile, color));
    this.quad(top[0]!, top[3]!, top[2]!, top[1]!);
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    if (this.withColor) g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    if (this.withExtra) g.setAttribute('extra', new THREE.Float32BufferAttribute(this.extra, 4));
    g.setIndex(this.pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }

  /**
   * The same triangles split into square ground tiles (by triangle centre), one geometry per tile.
   * A whole-city merged mesh is never culled, so every frame (and every shadow pass) draws all of
   * it; tiles let the camera and the sun's shadow frustum skip what they cannot see.
   */
  buildTiles(tile: number): THREE.BufferGeometry[] {
    const buckets = new Map<string, number[]>();
    const p = this.pos;
    for (let t = 0; t + 2 < this.idx.length; t += 3) {
      const a = this.idx[t]!;
      const b = this.idx[t + 1]!;
      const c = this.idx[t + 2]!;
      const cx = (p[a * 3]! + p[b * 3]! + p[c * 3]!) / 3;
      const cz = (p[a * 3 + 2]! + p[b * 3 + 2]! + p[c * 3 + 2]!) / 3;
      const key = `${Math.floor(cx / tile)},${Math.floor(cz / tile)}`;
      let list = buckets.get(key);
      if (!list) buckets.set(key, (list = []));
      list.push(a, b, c);
    }
    const out: THREE.BufferGeometry[] = [];
    for (const tris of buckets.values()) {
      const part = new GeoBuilder();
      part.withColor = this.withColor;
      part.withExtra = this.withExtra;
      const remap = new Map<number, number>();
      for (const v of tris) {
        let nv = remap.get(v);
        if (nv === undefined) {
          nv = part.pos.length / 3;
          remap.set(v, nv);
          part.pos.push(p[v * 3]!, p[v * 3 + 1]!, p[v * 3 + 2]!);
          part.nor.push(this.nor[v * 3]!, this.nor[v * 3 + 1]!, this.nor[v * 3 + 2]!);
          part.uv.push(this.uv[v * 2]!, this.uv[v * 2 + 1]!);
          // Same layout as build(): the attribute arrays line up with the vertices.
          if (this.withColor) for (let k = 0; k < 3; k++) part.col.push(this.col[v * 3 + k] ?? 1);
          if (this.withExtra) for (let k = 0; k < 4; k++) part.extra.push(this.extra[v * 4 + k] ?? this.defaultExtra[k]!);
        }
        part.idx.push(nv);
      }
      out.push(part.build());
    }
    return out;
  }

  get empty() {
    return this.idx.length === 0;
  }
}

/** Deterministic pseudo-random numbers (mulberry32), so the city is the same on every load. */
export function rng(seed: number) {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
