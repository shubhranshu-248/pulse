import { describe, expect, it } from 'vitest';
import { ONSET_BIAS_SEC } from './analyse';
import { analyseFrames, analysisFrameRate } from './frame';
import { OnsetDetector, pickOnsets } from './onsets';
import { drumLoop } from './synth';

const SR = 44100;
const FPS = analysisFrameRate(SR);

function nearestErrors(est: number[], ref: number[]): number[] {
  return ref.map((r) => Math.min(...est.map((e) => Math.abs(e - r))));
}

describe('offline onsets', () => {
  it('lands on click attacks within 5 ms after the bias correction, at any level', () => {
    for (const gain of [0.03, 0.3, 0.9]) {
      const s = drumLoop({ durationSec: 8, tempo: [[0, 120]], pattern: 'clicks', gain, offset: 0.503 });
      const on = pickOnsets(
        analyseFrames(s.samples, SR).map((f) => f.flux),
        { fps: FPS, t0: ONSET_BIAS_SEC },
      );
      expect(on).toHaveLength(s.beats.length);
      for (const e of nearestErrors(
        on.map((o) => o.time),
        s.beats,
      ))
        expect(e).toBeLessThan(0.005);
    }
  });
  it('keeps onsets at least 30 ms apart', () => {
    const s = drumLoop({ durationSec: 8, tempo: [[0, 140]], pattern: 'rock' });
    const t = pickOnsets(
      analyseFrames(s.samples, SR).map((f) => f.flux),
      { fps: FPS },
    ).map((o) => o.time);
    for (let i = 1; i < t.length; i++) expect(t[i]! - t[i - 1]!).toBeGreaterThanOrEqual(0.03);
  });
  it('finds nothing in silence', () => {
    expect(pickOnsets(new Float32Array(500), { fps: FPS })).toEqual([]);
  });
});

describe('causal onset detector', () => {
  it('agrees with the offline picker within one frame', () => {
    const s = drumLoop({ durationSec: 8, tempo: [[0, 120]], pattern: 'rock' });
    const env = analyseFrames(s.samples, SR).map((f) => f.flux);
    const det = new OnsetDetector(FPS);
    const live: number[] = [];
    env.forEach((v, i) => {
      const hit = det.push(v, i / FPS);
      if (hit) live.push(hit.time);
    });
    const offline = pickOnsets(env, { fps: FPS }).map((o) => o.time);
    // Every strong (on-beat) offline onset is found live, within one frame.
    for (const b of s.beats) {
      const off = offline.find((t) => Math.abs(t - b) < 0.02);
      if (off === undefined) continue;
      expect(Math.min(...live.map((t) => Math.abs(t - off)))).toBeLessThan(1 / FPS);
    }
  });
});
