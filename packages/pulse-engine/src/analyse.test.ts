import { describe, expect, it } from 'vitest';
import { analyseSong, downmix } from './analyse';
import { parseSongAnalysis, unpackRows } from './schema';
import { chordPad, concat, drumLoop, mix, riser, triad, whiteNoise } from './synth';
import { ENGINE_VERSION } from './version';

const SR = 44100;
const C = [triad('C', 'maj'), triad('F', 'maj'), triad('G', 'maj'), triad('C', 'maj')];

function abaSong(): Float32Array {
  const A = () =>
    mix(
      drumLoop({ durationSec: 24, tempo: [[0, 120]], offset: 0 }).samples,
      chordPad(
        Array.from({ length: 12 }, (_, i) => C[i % 4]!),
        2,
      ),
    );
  const B = () =>
    mix(
      drumLoop({ durationSec: 24, tempo: [[0, 120]], pattern: 'four', offset: 0 }).samples,
      chordPad(
        Array.from({ length: 12 }, (_, i) => [triad('E', 'min'), triad('B', 'min')][i % 2]!),
        2,
        SR,
        0.3,
      ),
      whiteNoise(24, SR, 0.05),
    );
  return concat(A(), B(), A());
}

describe('analyseSong -> song.analysis.json', () => {
  const song = abaSong();
  const a = analyseSong({ channels: song, sampleRate: SR });

  it('validates against the Section 9 schema and survives a JSON round trip', () => {
    const back = parseSongAnalysis(JSON.parse(JSON.stringify(a)));
    expect(back).toEqual(a);
    expect(a.engineVersion).toBe(ENGINE_VERSION);
    expect(a.schemaVersion).toBe(1);
  });
  it('is deterministic (P3: same input, same file)', () => {
    expect(JSON.stringify(analyseSong({ channels: song, sampleRate: SR }))).toBe(JSON.stringify(a));
  });
  it('keeps per-frame arrays aligned and in range', () => {
    const frames = Math.ceil(song.length / 512);
    expect(a.energy).toHaveLength(frames);
    expect(a.centroid).toHaveLength(frames);
    expect(unpackRows(a.bands64Hop, 64)).toHaveLength(frames);
    expect(unpackRows(a.chroma12Hop, 12)).toHaveLength(frames);
  });
  it('finds the A / B / A sections within 1 s, with matching labels', () => {
    expect(a.sections.map((s) => s.label)).toEqual(['A', 'B', 'A']);
    expect(a.sections[1]!.start).toBeCloseTo(24, 0);
    expect(a.sections[2]!.start).toBeCloseTo(48, 0);
    expect(a.sections[2]!.end).toBeCloseTo(72, 1);
  });
  it('does not call a section change a drop', () => {
    expect(a.drops).toEqual([]);
  });
  it('finds a drop after a build within 100 ms', () => {
    const intro = chordPad(Array(8).fill(C[0]!), 2, SR, 0.05);
    const build = mix(riser(8, SR, 0.3), chordPad(Array(4).fill(C[0]!), 2, SR, 0.05));
    const main = mix(
      drumLoop({ durationSec: 16, tempo: [[0, 128]], pattern: 'four', offset: 0, gain: 0.8 }).samples,
      chordPad(Array(8).fill(C[0]!), 2, SR, 0.1),
    );
    const d = analyseSong({ channels: concat(intro, build, main), sampleRate: SR });
    expect(d.drops).toHaveLength(1);
    expect(Math.abs(d.drops[0]! - 24)).toBeLessThan(0.1);
  });
  it('finds a drop that lands half a bar off the earlier bar grid within 100 ms', () => {
    // 12 s groove, a 7 s breakdown (not a whole number of bars), then the drop at 19 s.
    const groove = drumLoop({ durationSec: 12, tempo: [[0, 124]], pattern: 'rock', offset: 0 }).samples;
    const build = mix(riser(7, SR, 0.3), chordPad(Array(4).fill(C[0]!), 2, SR, 0.05)).subarray(0, 7 * SR);
    const main = drumLoop({
      durationSec: 14,
      tempo: [[0, 124]],
      pattern: 'four',
      offset: 0,
      gain: 0.8,
    }).samples;
    const d = analyseSong({ channels: concat(groove, build, main), sampleRate: SR });
    expect(d.drops.some((t) => Math.abs(t - 19) < 0.1)).toBe(true);
  });
  it('handles silence: no onsets, no beats, zero confidence', () => {
    const s = analyseSong({ channels: new Float32Array(SR * 10), sampleRate: SR });
    expect(s.onsets.all).toEqual([]);
    expect(s.beats).toEqual([]);
    expect(s.bpmConfidence).toBe(0);
    expect(s.keyConfidence).toBe(0);
    expect(s.sections).toHaveLength(1);
  });
  it('downmixes stereo and reports 48 kHz frame rate', () => {
    const l = drumLoop({ durationSec: 10, tempo: [[0, 120]], sampleRate: 48000 }).samples;
    const m = downmix([l, l]);
    expect(m[1000]).toBeCloseTo(l[1000]!, 6);
    const s = analyseSong({ channels: [l, l], sampleRate: 48000 });
    expect(s.frameRate).toBeCloseTo(93.75, 2);
    expect(Math.abs(s.bpm - 120)).toBeLessThan(0.5);
  });
});
