import { describe, expect, it } from 'vitest';
import { checkReport } from './check';

describe('flash report re-check', () => {
  it('passes a calm series with one drop and fails a 5 Hz strobe', () => {
    const calm = Array.from({ length: 240 }, (_, i) => (i > 120 && i < 140 ? 0.4 : 0.02));
    expect(checkReport({ fps: 60, luminance: calm }).pass).toBe(true);
    const strobe = Array.from({ length: 180 }, (_, i) => (Math.floor(i / 6) % 2 ? 0.9 : 0.02));
    expect(checkReport({ fps: 60, luminance: strobe }).pass).toBe(false);
  });
  it('rejects malformed reports', () => {
    expect(() => checkReport({ fps: 0, luminance: [] })).toThrow();
  });
});
