import { describe, expect, it } from 'vitest';
import { analysisFrameRate } from './index';

describe('analysisFrameRate', () => {
  it('is ~86 fps at 44.1 kHz and ~94 fps at 48 kHz (CLAUDE.md 8.1)', () => {
    expect(analysisFrameRate(44100)).toBeCloseTo(86.13, 2);
    expect(analysisFrameRate(48000)).toBeCloseTo(93.75, 2);
  });
  it('rejects a non-positive sample rate', () => {
    expect(() => analysisFrameRate(0)).toThrow(RangeError);
  });
});
