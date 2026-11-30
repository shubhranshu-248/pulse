import { describe, expect, it } from 'vitest';
import { hslToRgb } from './color';
describe('hslToRgb', () => {
  it('converts primaries and greys', () => {
    expect(hslToRgb(0, 100, 50)).toEqual([1, 0, 0]);
    expect(hslToRgb(120, 100, 50).map((v) => Math.round(v))).toEqual([0, 1, 0]);
    expect(hslToRgb(0, 0, 50)).toEqual([0.5, 0.5, 0.5]);
  });
});
