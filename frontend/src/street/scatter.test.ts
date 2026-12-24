import { describe, expect, it } from 'vitest';
import { levelAt } from './scatter';

describe('scatter level of detail', () => {
  const tree = [45, 110, 320];

  it('picks the level by distance, and nothing past the view distance', () => {
    expect(levelAt(10, 0, tree)).toBe(0);
    expect(levelAt(80, 0, tree)).toBe(1);
    expect(levelAt(200, 0, tree)).toBe(2);
    expect(levelAt(400, 0, tree)).toBe(-1);
  });

  it('keeps the current level near a boundary (no flicker)', () => {
    expect(levelAt(47, 0, tree)).toBe(0);
    expect(levelAt(43, 1, tree)).toBe(1);
    expect(levelAt(112, 1, tree)).toBe(1);
    expect(levelAt(108, 2, tree)).toBe(2);
    expect(levelAt(318, -1, tree)).toBe(-1);
    expect(levelAt(322, 2, tree)).toBe(2);
    expect(levelAt(330, 2, tree)).toBe(-1);
  });

  it('jumps straight to the right level after a long move', () => {
    expect(levelAt(10, 2, tree)).toBe(0);
    expect(levelAt(10, -1, tree)).toBe(0);
    expect(levelAt(250, 0, tree)).toBe(2);
  });

  it('works for kinds with no simplified levels (view distance only)', () => {
    expect(levelAt(30, 0, [40])).toBe(0);
    expect(levelAt(60, 0, [40])).toBe(-1);
  });
});
