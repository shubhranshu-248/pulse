import { describe, expect, it } from 'vitest';
import type { FeatureFrame } from './features';
import { BarTrain, TRAIN_FALLBACK_RATE, TRAIN_MAX_RATE, frameBody, frameHit, trainRate } from './train';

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

  it('body is 0-1 from energy + spectrum; hits come from drums only when the beat is confident', () => {
    expect(frameBody(frame(0, { energy: 0 }))).toBe(0);
    expect(frameBody(frame(0, { energy: 1, bands: new Float32Array(64).fill(1) }))).toBe(1);
    expect(frameHit(frame(0, { kick: 1 }))).toBe(1);
    expect(frameHit(frame(0, { snare: 1 }))).toBeCloseTo(0.6, 6);
    expect(frameHit(frame(0, { hat: 1 }))).toBe(0); // offbeat hats must not lift every bar
    expect(frameHit(frame(0, { kick: 1, confident: false }))).toBe(0);
  });

  it('a skyline, not a wall: house loop (kick on beats, hats on offbeats) - kicks stand tall', () => {
    // 124 BPM, 8 slots per 4 beats: kick on every beat, open hat on every offbeat, loud body
    // that also swells on the kick (like a real mix), 40 s in.
    const tr = new BarTrain(64);
    const fps = 60;
    const beat = 60 / 124;
    for (let n = 0; n < 40 * fps; n++) {
      const t = n / fps;
      const sinceKick = t % beat;
      const sinceHat = (t + beat / 2) % beat;
      const kick = Math.exp(-sinceKick / 0.12);
      const hat = Math.exp(-sinceHat / 0.06);
      const body = 0.6 + 0.2 * kick + 0.05 * hat;
      tr.step(
        frame(t, { bpm: 124, energy: body, bands: new Float32Array(64).fill(body), kick, hat }),
        1 / fps,
      );
    }
    const lv = Array.from(tr.levels)
      .slice(8, 60)
      .sort((a, b) => a - b);
    const low = lv[Math.floor(lv.length * 0.25)]!;
    const high = lv[Math.floor(lv.length * 0.9)]!;
    expect(high).toBeGreaterThan(0.8);
    expect(high - low).toBeGreaterThan(0.3);
    expect(lv.filter((v) => v >= 0.8 * high).length / lv.length).toBeLessThan(0.6);
  });

  it('after the music stops the train leaves to the left and nothing new enters', () => {
    const tr = new BarTrain(64);
    for (let n = 0; n < 20 * 60; n++) {
      const t = n / 60;
      const loud = t < 10;
      tr.step(frame(t, { energy: loud ? 0.7 : 0, bands: new Float32Array(64).fill(loud ? 0.6 : 0) }), 1 / 60);
    }
    // 10 s of silence at 4 slots/s = 40 empty slots at the right.
    expect(
      Array.from(tr.levels)
        .slice(26)
        .every((v) => v === -1),
    ).toBe(true);
    expect(
      Array.from(tr.levels)
        .slice(0, 20)
        .some((v) => v > 0),
    ).toBe(true);
  });

  it('slots the train has not reached yet stay empty (-1, drawn as nothing)', () => {
    const tr = run(2, 60, 99); // 2 s at 4 slots/s = 8 slots filled
    const lv = Array.from(tr.levels);
    expect(lv.slice(0, 50).every((v) => v === -1)).toBe(true);
    expect(lv.slice(57).every((v) => v >= 0)).toBe(true);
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
