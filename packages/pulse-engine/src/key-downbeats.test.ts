import { describe, expect, it } from 'vitest';
import { analyseSong } from './analyse';
import { estimateKey } from './key';
import { chordPad, drumLoop, fMeasure, mix, triad } from './synth';

const SR = 44100;
const prog = (chords: [string, 'maj' | 'min'][], reps = 4) =>
  Array.from({ length: reps }, () => chords.map(([r, q]) => triad(r, q))).flat();

describe('key (Krumhansl-Kessler)', () => {
  for (const [name, chords, key, mode] of [
    [
      'C major I-IV-V-I',
      [
        ['C', 'maj'],
        ['F', 'maj'],
        ['G', 'maj'],
        ['C', 'maj'],
      ],
      'C',
      'major',
    ],
    [
      'A minor i-iv-V-i',
      [
        ['A', 'min'],
        ['D', 'min'],
        ['E', 'maj'],
        ['A', 'min'],
      ],
      'A',
      'minor',
    ],
    [
      'F# major I-IV-V-I',
      [
        ['F#', 'maj'],
        ['B', 'maj'],
        ['C#', 'maj'],
        ['F#', 'maj'],
      ],
      'F#',
      'major',
    ],
    [
      'D minor i-iv-V-i',
      [
        ['D', 'min'],
        ['G', 'min'],
        ['A', 'maj'],
        ['D', 'min'],
      ],
      'D',
      'minor',
    ],
  ] as const) {
    it(name, () => {
      const pad = chordPad(prog(chords as unknown as [string, 'maj' | 'min'][]), 1.5);
      const a = analyseSong({ channels: pad, sampleRate: SR });
      expect(`${a.key} ${a.mode}`).toBe(`${key} ${mode}`);
      expect(a.keyConfidence).toBeGreaterThan(0.3);
    });
  }
  it('has zero confidence without tonal content', () => {
    expect(estimateKey(new Float64Array(12)).confidence).toBe(0);
  });
});

describe('downbeats', () => {
  it('finds the bar start of accented clicks', () => {
    const s = drumLoop({ durationSec: 30, tempo: [[0, 110]], pattern: 'clicks', offset: 0.9 });
    const a = analyseSong({ channels: s.samples, sampleRate: SR });
    expect(fMeasure(a.downbeats, s.downbeats)).toBeGreaterThanOrEqual(0.95);
  });
  it('finds the bar start of a rock beat with a chord change per bar', () => {
    const s = drumLoop({ durationSec: 32, tempo: [[0, 120]], pattern: 'rock', offset: 0.5 });
    const pad = new Float32Array(s.samples.length);
    pad.set(
      chordPad(
        prog(
          [
            ['C', 'maj'],
            ['A', 'min'],
            ['F', 'maj'],
            ['G', 'maj'],
          ],
          4,
        ),
        2,
      ).subarray(0, pad.length - 22050),
      22050,
    );
    const a = analyseSong({ channels: mix(s.samples, pad), sampleRate: SR });
    expect(fMeasure(a.downbeats, s.downbeats)).toBeGreaterThanOrEqual(0.95);
  });
});
