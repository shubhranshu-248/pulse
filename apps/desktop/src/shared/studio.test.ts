import { describe, expect, it } from 'vitest';
import { bandingTimes, normaliseLevels } from './studio';

describe('studio helpers', () => {
  it('normalises sync levels to off 0 .. on 1', () => {
    const lv = [...Array<number>(90).fill(0.06), ...Array<number>(10).fill(0.9), 1.0];
    const n = normaliseLevels(lv);
    expect(n[0]).toBe(0);
    expect(n[95]).toBeGreaterThan(0.85);
    expect(Math.max(...n)).toBe(1);
  });
  it('probes banding at the start, drops, sections and the outro, inside the song', () => {
    const t = bandingTimes(
      200,
      [60],
      [
        { start: 0, end: 40 },
        { start: 40, end: 120 },
      ],
    );
    expect(t).toEqual([2, 20, 60.5, 80, 197.5]);
    expect(bandingTimes(10, [], []).every((x) => x < 10)).toBe(true);
  });
});
