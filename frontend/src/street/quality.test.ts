import { describe, expect, it } from 'vitest';
import { initialQuality, stepQuality, type QualityState } from './quality';

function run(q: QualityState, fps: number, seconds: number): QualityState {
  for (let t = 0; t < seconds; t += 0.1) q = stepQuality(q, fps, 0.1);
  return q;
}

describe('adaptive street quality', () => {
  it('leaves a smooth scene alone', () => {
    const q = initialQuality(1.5, 2048);
    expect(run(q, 45, 60)).toEqual(q);
  });

  it('steps down in order: resolution, shadow map, sub-1 resolution, then shadows', () => {
    let q = initialQuality(1.5, 2048);
    q = run(q, 20, 3.5);
    expect(q.pixelRatio).toBe(1.25);
    q = run(q, 20, 5.5);
    expect(q.pixelRatio).toBe(1);
    q = run(q, 20, 5.5);
    expect(q.shadowMap).toBe(1024);
    expect(q.shadows).toBe(true);
    q = run(q, 20, 5.5);
    expect(q.pixelRatio).toBe(0.85);
    expect(q.shadows).toBe(true);
    q = run(q, 20, 5.5);
    expect(q.shadows).toBe(false);
    expect(run(q, 10, 30)).toMatchObject({ pixelRatio: 0.85, shadowMap: 1024, shadows: false });
  });

  it('keeps shadows when the frame rate is only slightly low', () => {
    const q = run(initialQuality(1, 1024), 26, 60);
    expect(q).toMatchObject({ pixelRatio: 0.85, shadows: true });
  });

  it('ignores short dips', () => {
    let q = initialQuality(1, 2048);
    for (let i = 0; i < 20; i++) q = run(run(q, 15, 2), 50, 1);
    expect(q).toMatchObject({ pixelRatio: 1, shadowMap: 2048, shadows: true });
  });
});
