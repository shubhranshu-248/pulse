import { describe, expect, it } from 'vitest';
import { TierGovernor, lowerTier, pickTier } from './tiers';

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
  it('drops one tier after 2 s over budget', () => {
    const g = new TierGovernor('ultra');
    let t = 0;
    let dropped = false;
    while (t < 1880) {
      dropped ||= g.frame(20, t);
      t += 16;
    }
    expect(dropped).toBe(false);
    expect(g.frame(20, 2001)).toBe(true);
    expect(g.current).toBe('high');
  });
  it('is not fooled by an occasional fast frame (Card 16)', () => {
    const g = new TierGovernor('ultra');
    let dropped = false;
    for (let i = 0, t = 0; t < 2100; i++, t += 16) dropped ||= g.frame(i % 5 === 0 ? 10 : 22, t);
    expect(dropped).toBe(true);
  });
  it('keeps the tier when only a few frames spike', () => {
    const g = new TierGovernor('ultra');
    let dropped = false;
    for (let i = 0, t = 0; t < 6000; i++, t += 16) dropped ||= g.frame(i % 20 === 0 ? 30 : 8, t);
    expect(dropped).toBe(false);
    expect(g.current).toBe('ultra');
  });
  it('gives the new tier its own 2 s and never goes below low', () => {
    const g = new TierGovernor('medium');
    let drops = 0;
    for (let t = 0; t < 2500; t += 16) if (g.frame(25, t)) drops++;
    expect(drops).toBe(1);
    expect(g.current).toBe('low');
    for (let t = 2500; t < 9000; t += 16) g.frame(25, t);
    expect(g.current).toBe('low');
    expect(lowerTier('low')).toBe('low');
  });
});
