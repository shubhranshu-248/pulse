import { analyseSong, type SongAnalysis } from '@pulse/engine';
import { chordPad, concat, drumLoop, mix, riser, triad } from '@pulse/engine/synth';

/**
 * The scene-test song (synthetic, no rights issues): 12 s groove, 8 s breakdown with a riser, the
 * drop at 20 s, 16 s main section, 4 s outro. C#-major-ish pads at 124 BPM - matches storyboard 1.
 */
export const FIXTURE_DROP_SEC = 20;
export const FIXTURE_SECONDS = 40;

export function fixtureSong(sampleRate = 44100): { samples: Float32Array; sampleRate: number } {
  const sr = sampleRate;
  const prog = [triad('C#', 'maj'), triad('A#', 'min'), triad('F#', 'maj'), triad('G#', 'maj')];
  const pads = (bars: number, gain: number): Float32Array =>
    chordPad(
      Array.from({ length: bars }, (_, i) => prog[i % 4]!),
      (4 * 60) / 124,
      sr,
      gain,
    );
  const groove = mix(
    drumLoop({ durationSec: 12, tempo: [[0, 124]], pattern: 'rock', offset: 0, gain: 0.45, sampleRate: sr })
      .samples,
    pads(7, 0.08),
  );
  const breakdown = mix(pads(5, 0.06), riser(8, sr, 0.25));
  const main = mix(
    drumLoop({ durationSec: 16, tempo: [[0, 124]], pattern: 'four', offset: 0, gain: 0.8, sampleRate: sr })
      .samples,
    pads(9, 0.12),
  );
  const outro = pads(3, 0.04);
  for (let i = 0; i < outro.length; i++) outro[i] = outro[i]! * (1 - i / outro.length);
  return {
    samples: concat(
      groove.subarray(0, 12 * sr),
      breakdown.subarray(0, 8 * sr),
      main.subarray(0, 16 * sr),
      outro.subarray(0, 4 * sr),
    ),
    sampleRate: sr,
  };
}

let cached: SongAnalysis | null = null;
export function fixtureAnalysis(): SongAnalysis {
  cached ??= analyseSong({ channels: fixtureSong().samples, sampleRate: 44100 });
  return cached;
}
