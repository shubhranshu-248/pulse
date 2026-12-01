import { describe, expect, it } from 'vitest';
import type { FeatureFrame } from './features';
import { BarTrain, TRAIN_FALLBACK_RATE, TRAIN_MAX_RATE, frameLoudness, trainRate } from './train';

const frame = (t: number, o: Partial<FeatureFrame> = {}): FeatureFrame => ({
  t,
  dt: 1 / 60,
  energy: 0,
  centroid: 0.5,
  bands: new Float32Array(64),
  chroma: new Float32Array(12),
  kick: 0,
  snare: 0,
  hat: 0,
  onset: 0,
  beat: 0,
  downbeat: 0,
  drop: 0,
  beatPhase: 0,
  barPhase: 0,
  bpm: 120,
  confident: true,
  sinceKick: Infinity,
  sinceDrop: Infinity,
  hatCount: 0,
  ...o,
});

/** Run a train over `sec` seconds at `fps`, with a loud hit at time `hit` (one frame). */
function run(sec: number, fps: number, hit: number, bpm = 120): BarTrain {
  const tr = new BarTrain(64);
  for (let n = 0; n < sec * fps; n++) {
    const t = n / fps;
    const loud = Math.abs(t - hit) < 0.5 / fps;
    tr.step(frame(t, { bpm, energy: loud ? 1 : 0.1, kick: loud ? 1 : 0 }), 1 / fps);
  }
  return tr;
}

describe('COLUMNS bar train (ADR-012)', () => {
  it('one slot per eighth note when the beat is confident, a calm fixed rate otherwise', () => {
    expect(trainRate({ bpm: 120, confident: true })).toBe(4);
    expect(trainRate({ bpm: 240, confident: true })).toBe(TRAIN_MAX_RATE);
    expect(trainRate({ bpm: 120, confident: false })).toBe(TRAIN_FALLBACK_RATE);
    expect(trainRate({ bpm: 0, confident: true })).toBe(TRAIN_FALLBACK_RATE);
  });

  it('loudness is 0-1 and rises with energy, spectrum and kicks', () => {
    const quiet = frameLoudness(frame(0, { energy: 0.1 }));
    const loud = frameLoudness(frame(0, { energy: 0.9, bands: new Float32Array(64).fill(0.8), kick: 1 }));
    expect(quiet).toBeGreaterThanOrEqual(0);
    expect(loud).toBeLessThanOrEqual(1);
    expect(loud).toBeGreaterThan(quiet);
  });

  it('a hit enters at the right edge and travels left at the slot rate', () => {
    // 120 BPM -> 4 slots/s. A hit at 2.0 s: 2.5 s later it is ~10 slots left of the entering bar.
    const tr = run(4.5, 60, 2.0);
    const lv = Array.from(tr.levels);
    const at = lv.indexOf(Math.max(...lv));
    expect(64 - at).toBeGreaterThanOrEqual(9);
    expect(64 - at).toBeLessThanOrEqual(11);
  });

  it('the row moves smoothly: scroll grows by rate x dt between slot changes', () => {
    const tr = new BarTrain(64);
    tr.step(frame(0), 1 / 60);
    const a = tr.scroll;
    tr.step(frame(1 / 60), 1 / 60);
    expect(tr.scroll - a).toBeCloseTo(4 / 60, 6);
  });

  it('is deterministic and frame-rate independent in where a hit lands (Studio = Live)', () => {
    expect(Array.from(run(4, 60, 1.5).levels)).toEqual(Array.from(run(4, 60, 1.5).levels));
    const a = Array.from(run(4, 60, 1.5).levels);
    const b = Array.from(run(4, 480, 1.5).levels); // Studio sub-frames
    expect(b.indexOf(Math.max(...b))).toBe(a.indexOf(Math.max(...a)));
  });

  it('never misses a kick shorter than a slot (slot keeps its loudest moment)', () => {
    const tr = run(3, 60, 1.0);
    expect(Math.max(...Array.from(tr.levels).slice(0, 64))).toBeGreaterThan(0.5);
  });
});
