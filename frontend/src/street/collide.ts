/**
 * Lightweight 2D colliders for the street simulation (ground plane, x east / z south, metres):
 * oriented boxes for vehicles (fitted to the loaded model's bounds), the rider + scooter as one box,
 * pedestrians as small square proxies of their circle; plus a uniform spatial hash rebuilt every frame
 * so each query only touches nearby objects.
 */

/** Oriented box: centre (x, z), unit forward (fx, fz), half length along forward, half width across. */
export interface Box {
  x: number;
  z: number;
  fx: number;
  fz: number;
  hl: number;
  hw: number;
}

export const box = (): Box => ({ x: 0, z: 0, fx: 0, fz: 1, hl: 0.5, hw: 0.5 });

/**
 * Separating-axis test. Returns the penetration depth along the best separating axis: > 0 the boxes
 * overlap by that much, < 0 they are apart by at least that much (exact on the four box axes).
 */
export function pen(a: Box, b: Box): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  let m = Infinity;
  // Axes: a forward, a side, b forward, b side. Side = (fz, -fx).
  for (let k = 0; k < 4; k++) {
    let ax: number;
    let az: number;
    if (k === 0) [ax, az] = [a.fx, a.fz];
    else if (k === 1) [ax, az] = [a.fz, -a.fx];
    else if (k === 2) [ax, az] = [b.fx, b.fz];
    else [ax, az] = [b.fz, -b.fx];
    const ra = a.hl * Math.abs(a.fx * ax + a.fz * az) + a.hw * Math.abs(a.fz * ax - a.fx * az);
    const rb = b.hl * Math.abs(b.fx * ax + b.fz * az) + b.hw * Math.abs(b.fz * ax - b.fx * az);
    const d = ra + rb - Math.abs(dx * ax + dz * az);
    if (d < m) m = d;
  }
  return m;
}

/** Axis-aligned bounds of a box, written into `out` as [minX, minZ, maxX, maxZ]. */
export function bounds(b: Box, out: number[], pad = 0): number[] {
  const ex = b.hl * Math.abs(b.fx) + b.hw * Math.abs(b.fz) + pad;
  const ez = b.hl * Math.abs(b.fz) + b.hw * Math.abs(b.fx) + pad;
  out[0] = b.x - ex;
  out[1] = b.z - ez;
  out[2] = b.x + ex;
  out[3] = b.z + ez;
  return out;
}

/** Something that can be stored in the hash: a stamp field lets queries de-duplicate without a Set. */
export interface Hashed {
  qstamp: number;
}

/** Uniform grid keyed by integer cell coordinates; buckets are reused across frames. */
export class SpatialHash<T extends Hashed> {
  private cells = new Map<number, T[]>();
  private used: T[][] = [];
  private stamp = 1;
  private bb = [0, 0, 0, 0];
  constructor(readonly cell = 8) {}
  private key(gx: number, gz: number) {
    return ((gx + 32768) << 16) | ((gz + 32768) & 0xffff);
  }
  clear() {
    for (const b of this.used) b.length = 0;
    this.used.length = 0;
  }
  insert(item: T, minX: number, minZ: number, maxX: number, maxZ: number) {
    const c = this.cell;
    for (let gx = Math.floor(minX / c); gx <= Math.floor(maxX / c); gx++)
      for (let gz = Math.floor(minZ / c); gz <= Math.floor(maxZ / c); gz++) {
        const k = this.key(gx, gz);
        let b = this.cells.get(k);
        if (!b) this.cells.set(k, (b = []));
        if (!b.length) this.used.push(b);
        b.push(item);
      }
  }
  insertBox(item: T, b: Box) {
    const r = bounds(b, this.bb);
    this.insert(item, r[0]!, r[1]!, r[2]!, r[3]!);
  }
  /** Items whose cells touch the rectangle, each once, appended to `out` (cleared first). */
  query(minX: number, minZ: number, maxX: number, maxZ: number, out: T[]): T[] {
    out.length = 0;
    const s = ++this.stamp;
    const c = this.cell;
    for (let gx = Math.floor(minX / c); gx <= Math.floor(maxX / c); gx++)
      for (let gz = Math.floor(minZ / c); gz <= Math.floor(maxZ / c); gz++) {
        const b = this.cells.get(this.key(gx, gz));
        if (!b) continue;
        for (const it of b) {
          if (it.qstamp === s) continue;
          it.qstamp = s;
          out.push(it);
        }
      }
    return out;
  }
  queryBox(b: Box, out: T[], pad = 0): T[] {
    const r = bounds(b, this.bb, pad);
    return this.query(r[0]!, r[1]!, r[2]!, r[3]!, out);
  }
}
