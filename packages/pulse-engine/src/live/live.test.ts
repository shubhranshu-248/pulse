import { describe, expect, it } from 'vitest';
import type { FeatureEvent } from '../bus';
import { chordPad, concat, drumLoop, mix, riser, triad, type DrumLoopOptions } from '../synth';
import { LiveAnalyser } from './live-analyser';
import { BeatPredictor } from './predictor';
import { runLiveWorker, type WorkerScopeLike } from './worker-loop';
import { RingWriter, createRingBuffer } from './ring-buffer';
import type { FromWorker } from './protocol';

const SR = 44100;
const T0 = 100; // the audio clock does not start at 0

function stream(samples: Float32Array, block = 128) {
  const la = new LiveAnalyser(SR);
  const events: (FeatureEvent & { emittedAt: number })[] = [];
  let lockedAt = NaN;
  for (let i = 0; i < samples.length; i += block) {
    const u = la.push(samples.subarray(i, i + block), T0 + i / SR);
    for (const e of u.events) events.push({ ...e, time: e.time - T0, emittedAt: u.state.time - T0 });
    if (Number.isNaN(lockedAt) && u.state.locked) lockedAt = i / SR;
  }
  return { la, events, lockedAt };
}

function beatErrors(beats: number[], truth: number[], from: number, to: number): number[] {
  return truth.filter((b) => b >= from && b < to).map((b) => Math.min(...beats.map((x) => Math.abs(x - b))));
}

describe("live analyser (predict, don't chase)", () => {
  for (const o of [
    { tempo: [[0, 90]], pattern: 'rock' },
    { tempo: [[0, 120]], pattern: 'rock' },
    { tempo: [[0, 128]], pattern: 'four' },
  ] as Omit<DrumLoopOptions, 'durationSec'>[]) {
    it(`locks within 5 s and predicts beats within 10 ms: ${JSON.stringify(o.tempo)}`, () => {
      const s = drumLoop({ durationSec: 24, ...o });
      const { la, events, lockedAt } = stream(s.samples);
      expect(lockedAt).toBeLessThan(5);
      const beats = events.filter((e) => e.type === 'beat');
      const errs = beatErrors(
        beats.map((b) => b.time),
        s.beats,
        6,
        23,
      );
      expect(Math.max(...errs)).toBeLessThan(0.01);
      expect(Math.abs(la.state.bpm - o.tempo[0]![1])).toBeLessThan(0.5);
      // Published BEFORE they happen: every beat event was emitted ahead of its time.
      for (const b of beats.filter((e) => e.time > 6)) expect(b.emittedAt).toBeLessThan(b.time);
    });
  }
  it('re-locks within 5 s after a 120 -> 140 tempo change', () => {
    const s = drumLoop({
      durationSec: 30,
      tempo: [
        [0, 120],
        [15, 140],
      ],
    });
    const { la, events } = stream(s.samples);
    const beats = events.filter((e) => e.type === 'beat').map((e) => e.time);
    expect(Math.max(...beatErrors(beats, s.beats, 20, 29))).toBeLessThan(0.01);
    expect(Math.abs(la.state.bpm - 140)).toBeLessThan(0.5);
  });
  it('starting in a riser, settles on 128 BPM (not 256) after the drop', () => {
    const song = concat(
      mix(riser(5, SR, 0.3), chordPad(Array(3).fill(triad('F', 'min')), 1.875, SR, 0.06)),
      drumLoop({ durationSec: 20, tempo: [[0, 128]], pattern: 'four', offset: 0, gain: 0.85 }).samples,
    );
    const { la } = stream(song);
    expect(Math.abs(la.state.bpm - 128)).toBeLessThan(0.5);
  });
  it('tracks the bar: downbeat events land on accented clicks', () => {
    const s = drumLoop({ durationSec: 30, tempo: [[0, 110]], pattern: 'clicks', offset: 0.9 });
    const { events } = stream(s.samples);
    const downs = events.filter((e) => e.type === 'downbeat' && e.time > 12).map((e) => e.time);
    expect(downs.length).toBeGreaterThan(3);
    for (const d of downs) expect(Math.min(...s.downbeats.map((x) => Math.abs(x - d)))).toBeLessThan(0.01);
  });
  it('emits kick / snare / hat events from the drum split', () => {
    const s = drumLoop({ durationSec: 10, tempo: [[0, 120]], pattern: 'rock' });
    const { events } = stream(s.samples);
    const near = (type: string, truth: number[]): number =>
      truth.filter((t) => events.some((e) => e.type === type && Math.abs(e.time - t) < 0.02)).length /
      truth.length;
    expect(near('kick', s.kicks)).toBeGreaterThan(0.9);
    expect(near('snare', s.snares)).toBeGreaterThan(0.9);
    expect(near('hat', s.hats)).toBeGreaterThan(0.8);
  });
  it('stays quiet on silence and flags low confidence', () => {
    const { la, events } = stream(new Float32Array(SR * 8));
    expect(events).toEqual([]);
    expect(la.state.locked).toBe(false);
    expect(la.state.lowConfidence).toBe(true);
  });
  it('detects a drop after a build (energy jump) once', () => {
    const C = triad('C', 'maj');
    const song = concat(
      chordPad(Array(8).fill(C), 2, SR, 0.05),
      mix(riser(8, SR, 0.3), chordPad(Array(4).fill(C), 2, SR, 0.05)),
      drumLoop({ durationSec: 16, tempo: [[0, 128]], pattern: 'four', offset: 0, gain: 0.8 }).samples,
    );
    const drops = stream(song).events.filter((e) => e.type === 'drop');
    expect(drops).toHaveLength(1);
    expect(Math.abs(drops[0]!.time - 24)).toBeLessThan(0.75);
  });
  it('gives the same result whatever the block size', () => {
    const s = drumLoop({ durationSec: 8, tempo: [[0, 120]] }).samples;
    const a = stream(s, 128)
      .events.filter((e) => e.type === 'onset')
      .map((e) => e.time);
    const b = stream(s, 480)
      .events.filter((e) => e.type === 'onset')
      .map((e) => e.time);
    expect(b).toHaveLength(a.length);
    b.forEach((t, i) => expect(t).toBeCloseTo(a[i]!, 9));
  });
});

describe('BeatPredictor', () => {
  it('locks only after two agreeing estimates', () => {
    const p = new BeatPredictor();
    p.onTempo(150, 0.9, 0, 1);
    expect(p.state.locked).toBe(false);
    p.onTempo(120, 0.9, 0, 1.5);
    expect(p.state.locked).toBe(false);
    p.onTempo(121, 0.9, 0, 2);
    expect(p.state.locked).toBe(true);
    expect(p.state.bpm).toBeCloseTo(121, 6);
  });
  it('tolerates flickering octave estimates but fixes a persistent wrong octave', () => {
    const p = new BeatPredictor();
    p.onTempo(256, 0.9, 0, 1);
    p.onTempo(256, 0.9, 0, 1.5);
    for (let i = 0; i < 5; i++) p.onTempo(128, 0.9, 0, 2 + i / 2);
    expect(p.state.bpm).toBeCloseTo(256, 6);
    p.onTempo(128, 0.9, 0, 5);
    expect(p.state.bpm).toBeCloseTo(128, 6);
  });
  it('re-locks after two disagreeing estimates', () => {
    const p = new BeatPredictor();
    p.onTempo(120, 0.9, 0, 1);
    p.onTempo(120, 0.9, 0, 1);
    p.onTempo(100, 0.9, 0.1, 2);
    expect(p.state.bpm).toBeCloseTo(120, 6);
    p.onTempo(100, 0.9, 0.1, 3);
    expect(p.state.bpm).toBeCloseTo(100, 6);
    expect(p.state.nextBeatTime).toBeGreaterThan(3);
  });
});

describe('live worker loop', () => {
  it('reads the ring buffer and posts updates stamped on the audio clock', async () => {
    const posted: FromWorker[] = [];
    const scope: WorkerScopeLike = { onmessage: null, postMessage: (m) => posted.push(m) };
    runLiveWorker(scope, 1);
    const ring = createRingBuffer(1 << 16, SR);
    scope.onmessage!({ data: { type: 'start', ring } });
    const w = new RingWriter(ring);
    const s = drumLoop({ durationSec: 3, tempo: [[0, 120]] }).samples;
    // Write in real-time-ish chunks: the worker deliberately skips anything > 0.5 s behind.
    for (let i = 0; i < s.length; i += 128) {
      w.write(s.subarray(i, i + 128), 5 * SR + i);
      if (i % 4096 === 0) await new Promise((r) => setTimeout(r, 3));
    }
    await new Promise((r) => setTimeout(r, 30));
    scope.onmessage!({ data: { type: 'stop' } });
    const updates = posted.filter((m) => m.type === 'update');
    expect(updates.length).toBeGreaterThan(0);
    const onsets = updates
      .flatMap((u) => (u.type === 'update' ? u.events : []))
      .filter((e) => e.type === 'onset');
    expect(onsets.length).toBeGreaterThan(2);
    expect(onsets[0]!.time).toBeGreaterThan(5);
  });
});
