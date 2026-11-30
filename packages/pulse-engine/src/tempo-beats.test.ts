import { describe, expect, it } from 'vitest';
import { ONSET_BIAS_SEC } from './analyse';
import { trackBeats } from './beats';
import { analyseFrames, analysisFrameRate } from './frame';
import { drumLoop, fMeasure, whiteNoise, type DrumLoopOptions } from './synth';
import { estimateTempo, tempoCurve } from './tempo';

const SR = 44100;
const FPS = analysisFrameRate(SR);

function run(o: DrumLoopOptions) {
  const s = drumLoop(o);
  const env = analyseFrames(s.samples, SR).map((f) => f.flux);
  const tempo = estimateTempo(env, { fps: FPS });
  const beats = trackBeats(env, { fps: FPS, periods: tempoCurve(env, FPS, tempo.bpm), t0: ONSET_BIAS_SEC });
  return { s, tempo, beats };
}

describe('tempo (autocorrelation, 120 BPM prior, octave guard)', () => {
  for (const [bpm, pattern] of [
    [90, 'rock'],
    [120, 'rock'],
    [128, 'four'],
    [140, 'rock'],
    [160, 'four'],
    [70, 'clicks'],
  ] as const) {
    it(`${bpm} BPM ${pattern} within 0.5 BPM, confident`, () => {
      const { tempo } = run({ durationSec: 30, tempo: [[0, bpm]], pattern });
      expect(Math.abs(tempo.bpm - bpm)).toBeLessThan(0.5);
      expect(tempo.confidence).toBeGreaterThan(0.6);
    });
  }
  it('survives heavy noise without halving', () => {
    const { tempo } = run({ durationSec: 30, tempo: [[0, 120]], pattern: 'rock', noise: 0.15 });
    expect(Math.abs(tempo.bpm - 120)).toBeLessThan(0.5);
  });
  it('is not confident on white noise and silent on silence', () => {
    const env = analyseFrames(whiteNoise(20), SR).map((f) => f.flux);
    expect(estimateTempo(env, { fps: FPS }).confidence).toBeLessThan(0.15);
    expect(estimateTempo(new Float32Array(2000), { fps: FPS })).toEqual({ bpm: 0, confidence: 0 });
  });
  it('tempo curve follows a 120 -> 140 change', () => {
    const s = drumLoop({
      durationSec: 30,
      tempo: [
        [0, 120],
        [15, 140],
      ],
    });
    const env = analyseFrames(s.samples, SR).map((f) => f.flux);
    const p = tempoCurve(env, FPS, 130);
    expect((60 * FPS) / p[Math.round(6 * FPS)]!).toBeCloseTo(120, 0);
    expect((60 * FPS) / p[Math.round(25 * FPS)]!).toBeCloseTo(140, 0);
  });
});

describe('offline beat tracker (Ellis DP)', () => {
  for (const o of [
    { tempo: [[0, 90]], pattern: 'rock' },
    { tempo: [[0, 120]], pattern: 'rock' },
    { tempo: [[0, 128]], pattern: 'four' },
    { tempo: [[0, 140]], pattern: 'rock', swing: 0.33 },
    { tempo: [[0, 120]], pattern: 'rock', noise: 0.1 },
    {
      tempo: [
        [0, 120],
        [15, 140],
      ],
      pattern: 'rock',
    },
  ] as Omit<DrumLoopOptions, 'durationSec'>[]) {
    it(`F >= 0.95 at +-70 ms and mean error < 5 ms: ${JSON.stringify(o)}`, () => {
      const { s, beats } = run({ durationSec: 30, ...o });
      expect(fMeasure(beats.times, s.beats)).toBeGreaterThanOrEqual(0.95);
      const errs = s.beats
        .map((r) => Math.min(...beats.times.map((e) => Math.abs(e - r))))
        .filter((e) => e < 0.07);
      expect(errs.reduce((a, b) => a + b, 0) / errs.length).toBeLessThan(0.005);
      for (const c of beats.confidence) expect(c).toBeGreaterThanOrEqual(0);
    });
  }
  it('returns no beats for silence', () => {
    const t = trackBeats(new Float32Array(3000), { fps: FPS, periods: new Float64Array(3000).fill(43) });
    expect(t.times).toEqual([]);
  });
});
