import { describe, expect, it } from 'vitest';
import { fmtRemaining } from './displayedRider';

describe('fmtRemaining', () => {
  it('uses km far out, metres near the door, and never shows 0.0 km', () => {
    expect(fmtRemaining(5514)).toBe('5.5 km');
    expect(fmtRemaining(999.6)).toBe('1.0 km');
    expect(fmtRemaining(994)).toBe('990 m');
    expect(fmtRemaining(850)).toBe('850 m');
    expect(fmtRemaining(120)).toBe('120 m');
    expect(fmtRemaining(25.4)).toBe('25 m');
    expect(fmtRemaining(0.2)).toBe('1 m');
  });
});
