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
    const beat = t >= hit - 0.5 / fps ? Math.exp(-Math.max(0, t - hit) / 0.2) : 0;
    tr.step(frame(t, { bpm, energy: loud ? 1 : 0.1, kick: loud ? 1 : 0, beat }), 1 / fps);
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

  it('body is 0-1 from energy + spectrum; hits come from the beat grid only when confident', () => {
    expect(frameBody(frame(0, { energy: 0 }))).toBe(0);
    expect(frameBody(frame(0, { energy: 1, bands: new Float32Array(64).fill(1) }))).toBe(1);
    expect(frameHit(frame(0, { downbeat: 1 }))).toBe(1);
    expect(frameHit(frame(0, { beat: 1 }))).toBeCloseTo(0.85, 6);
    // Kick / snare / hat detections never lift a bar by themselves (bass lines trigger the kick band).
    expect(frameHit(frame(0, { kick: 1, snare: 1, hat: 1 }))).toBe(0);
    expect(frameHit(frame(0, { beat: 1, confident: false }))).toBe(0);
  });

  it('a skyline, not a wall: bass-heavy loop with "kicks" every 0.13 s - beat slots stand tall', () => {
    // 130 BPM (the aurec case): beat events every 0.46 s (downbeat every 4th), the kick detector
    // firing on the bass line every 0.13 s, loud body pumping with it.
    const tr = new BarTrain(64);
    const fps = 60;
    const period = 60 / 130;
    for (let n = 0; n < 40 * fps; n++) {
      const t = n / fps;
      const sinceBeat = t % period;
      const sinceDown = t % (4 * period);
      const kick = Math.exp(-(t % 0.13) / 0.12);
      const body = 0.6 + 0.15 * kick;
      tr.step(
        frame(t, {
          bpm: 130,
          energy: body,
          bands: new Float32Array(64).fill(body),
          kick,
          beat: Math.exp(-sinceBeat / 0.2),
          downbeat: Math.exp(-sinceDown / 0.35),
        }),
        1 / fps,
      );
    }
    const lv = Array.from(tr.levels).slice(8, 60);
    const sorted = [...lv].sort((a, b) => a - b);
    const tallest = sorted[sorted.length - 1]!;
    const low = sorted[Math.floor(sorted.length * 0.25)]!;
    expect(tallest).toBeGreaterThan(0.75);
    expect(tallest - low).toBeGreaterThan(0.3);
    expect(lv.filter((v) => v >= 0.8 * tallest).length / lv.length).toBeLessThan(0.5);
  });

  it('a fade-out lowers the bars gently instead of a row of equal stubs', () => {
    const tr = new BarTrain(64);
    for (let n = 0; n < 30 * 60; n++) {
      const t = n / 60;
      const e = t < 20 ? 0.6 : 0.6 * Math.max(0.1, 1 - (t - 20) / 10); // 10 s fade to 0.06
      tr.step(frame(t, { energy: e, bands: new Float32Array(64).fill(e), confident: false }), 1 / 60);
    }
    const tail = Array.from(tr.levels).slice(40, 64);
    expect(tail[0]!).toBeGreaterThan(tail[tail.length - 1]!); // still declining, not flat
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

  it('never misses a beat shorter than a slot (slot keeps its loudest moment)', () => {
    const lv = Array.from(run(3, 60, 1.0).levels).filter((v) => v >= 0);
    const sorted = [...lv].sort((a, b) => a - b);
    expect(sorted[sorted.length - 1]!).toBeGreaterThan(2 * sorted[sorted.length >> 1]!);
  });
});
