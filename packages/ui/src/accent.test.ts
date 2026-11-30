import { describe, expect, it } from 'vitest';
import { accentFor, fifthsPosition, pitchClass, CIRCLE_OF_FIFTHS } from './accent';
import tokens from './tokens.json';

describe('circle of fifths position', () => {
  it('places every major key 30 deg apart in fifths order', () => {
    CIRCLE_OF_FIFTHS.forEach((key, i) => expect(fifthsPosition(key, 'major')).toBe(i));
  });
  it('gives minor keys their relative major position (ADR-007)', () => {
    expect(fifthsPosition('A', 'minor')).toBe(fifthsPosition('C', 'major'));
    expect(fifthsPosition('D', 'minor')).toBe(fifthsPosition('F', 'major'));
    expect(fifthsPosition('F', 'minor')).toBe(fifthsPosition('Ab', 'major'));
  });
  it('treats enharmonic spellings the same', () => {
    expect(fifthsPosition('Db', 'major')).toBe(fifthsPosition('C#', 'major'));
    expect(pitchClass('Bb')).toBe(pitchClass('A#'));
  });
  it('rejects unknown note names', () => {
    expect(() => pitchClass('H')).toThrow();
  });
});

describe('accentFor', () => {
  it('maps D minor to 330 deg (soft rose), not blue', () => {
    expect(accentFor('D', 'minor', 0, 0).hue).toBe(330);
  });
  it('clamps saturation and lightness to the token range', () => {
    const low = accentFor('C', 'major', -5, Number.NaN);
    const high = accentFor('C', 'major', 9, 9);
    expect(low.saturation).toBe(tokens.accent.saturation.min);
    expect(low.lightness).toBe(tokens.accent.lightness.min);
    expect(high.saturation).toBe(tokens.accent.saturation.max);
    expect(high.lightness).toBe(tokens.accent.lightness.max);
  });
  it('matches the hue table in tokens.json', () => {
    for (const h of tokens.accent.hues) {
      const tonic = h.major.split('/')[0] ?? '';
      expect(accentFor(tonic, 'major', 0.5, 0.5).hue).toBe(h.hueDeg);
    }
  });
});
