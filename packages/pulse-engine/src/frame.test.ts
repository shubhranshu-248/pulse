import { describe, expect, it } from 'vitest';
import {
  FrameAnalyser,
  analyseFrames,
  analysisFrameRate,
  centroidToUnit,
  frameTime,
  rmsToUnit,
} from './frame';
import { renderVoice, sineSweep } from './synth';

const SR = 44100;

describe('frame basics', () => {
  it('is ~86 fps at 44.1 kHz and ~94 fps at 48 kHz (CLAUDE.md 8.1)', () => {
    expect(analysisFrameRate(44100)).toBeCloseTo(86.13, 2);
    expect(analysisFrameRate(48000)).toBeCloseTo(93.75, 2);
    expect(() => analysisFrameRate(0)).toThrow(RangeError);
  });
  it('stamps frame n at n * hop / sampleRate', () => {
    expect(frameTime(0, SR)).toBe(0);
    expect(frameTime(86, SR)).toBeCloseTo((86 * 512) / SR, 9);
  });
  it('maps loudness and centroid to 0-1', () => {
    expect(rmsToUnit(1)).toBe(1);
    expect(rmsToUnit(0)).toBe(0);
    expect(rmsToUnit(0.001)).toBeCloseTo(0, 5);
    expect(centroidToUnit(100)).toBe(0);
    expect(centroidToUnit(1000)).toBeCloseTo(0.5, 5);
    expect(centroidToUnit(20000)).toBe(1);
  });
});

describe('FrameAnalyser', () => {
  it('reads a full-scale sine as RMS ~0.707 and centres its band and chroma', () => {
    const fa = new FrameAnalyser(SR);
    const a4 = new Float32Array(2048).map((_, i) => Math.sin((2 * Math.PI * 440 * i) / SR));
    const f = fa.process(a4);
    expect(f.rms).toBeCloseTo(Math.SQRT1_2, 2);
    expect(f.centroidHz).toBeGreaterThan(380);
    expect(f.centroidHz).toBeLessThan(520);
    expect(f.chroma.indexOf(1)).toBe(9); // A
    expect(f.bands).toHaveLength(64);
  });
  it('returns zeros for silence', () => {
    const f = new FrameAnalyser(SR).process(new Float32Array(2048));
    expect(f.rms).toBe(0);
    expect(f.flux).toBe(0);
    expect(f.centroidHz).toBe(0);
    expect(Math.max(...f.chroma)).toBe(0);
    expect(Math.max(...f.bands)).toBe(0);
  });
  it('centroid rises through a sine sweep', () => {
    const frames = analyseFrames(sineSweep(200, 8000, 4), SR);
    const c = frames.slice(5, -5).map((f) => f.centroidHz);
    const q = Math.floor(c.length / 4);
    expect(c[q]!).toBeLessThan(c[2 * q]!);
    expect(c[2 * q]!).toBeLessThan(c[3 * q]!);
  });
  it('splits drums into their bands: each band answers most to its own drum', () => {
    const peak = (voice: 'kick' | 'snare' | 'hat', band: 'kick' | 'snare' | 'hat'): number => {
      const x = new Float32Array(SR);
      x.set(renderVoice(voice, SR), SR / 2);
      return Math.max(...analyseFrames(x, SR).map((f) => f[band]));
    };
    for (const band of ['kick', 'snare', 'hat'] as const) {
      for (const other of (['kick', 'snare', 'hat'] as const).filter((v) => v !== band)) {
        expect(peak(band, band), `${band} band: ${band} vs ${other}`).toBeGreaterThan(peak(other, band));
      }
    }
  });
});
