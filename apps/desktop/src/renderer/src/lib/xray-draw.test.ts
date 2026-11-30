import { describe, expect, it } from 'vitest';
import { AXIS_H, heatRamp, hsl, layoutLanes, lift, spectrumPeak } from './xray-draw';

describe('X-RAY layout', () => {
  it('stacks every lane top to bottom above the axis', () => {
    const lanes = layoutLanes(500, new Set());
    expect(lanes.map((l) => l.id)).toEqual([
      'spectrum',
      'onsets',
      'kick',
      'snare',
      'hat',
      'beats',
      'chroma',
      'energy',
      'sections',
    ]);
    lanes.forEach((l, i) => i > 0 && expect(l.y).toBe(lanes[i - 1]!.y + lanes[i - 1]!.h));
    const last = lanes[lanes.length - 1]!;
    expect(last.y + last.h).toBeLessThanOrEqual(500 - AXIS_H);
  });
  it('hides lane groups switched off in the toolbar', () => {
    const ids = layoutLanes(500, new Set(['drums', 'chroma'] as const)).map((l) => l.id);
    expect(ids).not.toContain('kick');
    expect(ids).not.toContain('chroma');
    expect(ids).toContain('spectrum');
  });
  it('heat ramp runs from near-black to light in the accent hue', () => {
    const r = heatRamp(280);
    expect(r[0]! + r[1]! + r[2]!).toBeLessThan(80);
    expect(r[255 * 3]! + r[255 * 3 + 1]! + r[255 * 3 + 2]!).toBeGreaterThan(400);
    expect(hsl(0, 100, 50)).toEqual([255, 0, 0]);
  });
  it('spectrum scale follows the loudest band in view, so quiet input still shows', () => {
    const quiet = [{ bands: new Float32Array(64).fill(0.3) }];
    quiet[0]!.bands[10] = 0.4;
    const peak = spectrumPeak(quiet);
    expect(peak).toBeCloseTo(0.4, 6);
    const shown = lift(quiet[0]!.bands, peak);
    expect(shown[10]).toBeCloseTo(1, 6);
    expect(shown[0]!).toBeGreaterThan(0.7);
    expect(lift(new Float32Array(64), 0)[0]).toBe(0);
  });
});
