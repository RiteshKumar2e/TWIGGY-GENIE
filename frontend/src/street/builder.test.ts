import { describe, expect, it } from 'vitest';
import { GeoBuilder } from './builder';

describe('GeoBuilder.buildTiles (cullable chunks)', () => {
  const make = () => {
    const gb = new GeoBuilder();
    gb.withExtra = true;
    // Three boxes: two in tile (0,0), one far away in tile (2,0) with 80 m tiles.
    gb.box(10, 1, 10, 1, 1, 1, 1, 0, 1, [0.5, 0.4, 0.3]);
    gb.box(30, 1, 50, 1, 1, 1, 1, 0, 1, [0.5, 0.4, 0.3]);
    gb.box(200, 1, 20, 1, 1, 1, 1, 0, 1, [0.2, 0.2, 0.2]);
    return gb;
  };

  it('keeps every triangle exactly once, split by ground tile', () => {
    const gb = make();
    const tiles = gb.buildTiles(80);
    expect(tiles).toHaveLength(2);
    const tris = tiles.reduce((n, g) => n + g.index!.count / 3, 0);
    expect(tris).toBe(gb.idx.length / 3);
  });

  it('carries every attribute and gives each tile its own bounds', () => {
    const tiles = make().buildTiles(80);
    for (const g of tiles) {
      const n = g.attributes.position!.count;
      expect(g.attributes.normal!.count).toBe(n);
      expect(g.attributes.uv!.count).toBe(n);
      expect(g.attributes.color!.count).toBe(n);
      expect(g.attributes.extra!.count).toBe(n);
      expect(g.boundingSphere!.radius).toBeLessThan(40);
    }
    const far = tiles.find((g) => g.boundingSphere!.center.x > 100)!;
    expect(far.attributes.color!.getX(0)).toBeCloseTo(0.2);
  });
});
