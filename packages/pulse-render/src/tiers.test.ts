import { describe, expect, it } from 'vitest';
import { FRAME_BUDGET_MS, TierGovernor, lowerTier, pickTier } from './tiers';

describe('pickTier', () => {
  it('picks the highest tier that holds 60 fps', () => {
    expect(
      pickTier([
        { tier: 'ultra', p99Ms: 19 },
        { tier: 'high', p99Ms: 14 },
        { tier: 'medium', p99Ms: 9 },
      ]),
    ).toBe('high');
    expect(pickTier([{ tier: 'ultra', p99Ms: 14.1 }])).toBe('ultra');
  });
  it('falls back to low when nothing fits', () => {
    expect(pickTier([{ tier: 'ultra', p99Ms: 40 }])).toBe('low');
  });
});

describe('TierGovernor', () => {
  it('drops one tier after 2 s continuously over budget', () => {
    const g = new TierGovernor('ultra');
    let t = 0;
    let dropped = false;
    while (t < 1990) {
      dropped ||= g.frame(20, t);
      t += 16;
    }
    expect(dropped).toBe(false);
    expect(g.frame(20, 2001)).toBe(true);
    expect(g.current).toBe('high');
  });
  it('resets the timer on any frame within budget', () => {
    const g = new TierGovernor('ultra');
    g.frame(20, 0);
    g.frame(FRAME_BUDGET_MS, 1500);
    expect(g.frame(20, 2100)).toBe(false);
    expect(g.current).toBe('ultra');
  });
  it('never goes below low', () => {
    expect(lowerTier('low')).toBe('low');
  });
});
