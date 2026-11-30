import {
  chordPad,
  concat,
  drumLoop,
  mix,
  riser,
  triad,
  whiteNoise,
  type DrumLoopOptions,
} from '@pulse/engine/synth';

/** One golden-set entry: a deterministic synthetic song (no audio is ever committed). */
export interface GoldenSong {
  id: string;
  /** What it exercises. */
  note: string;
  render(): { samples: Float32Array; sampleRate: number };
}

const SR = 44100;
const prog = (chords: [string, 'maj' | 'min'][], reps: number) =>
  Array.from({ length: reps }, () => chords.map(([r, q]) => triad(r, q))).flat();

function drums(o: Omit<DrumLoopOptions, 'sampleRate'>, pad?: [string, 'maj' | 'min'][], chordSec = 2) {
  return (): { samples: Float32Array; sampleRate: number } => {
    const d = drumLoop({ ...o, sampleRate: SR }).samples;
    if (!pad) return { samples: d, sampleRate: SR };
    const p = chordPad(prog(pad, Math.ceil(o.durationSec / (pad.length * chordSec)) + 1), chordSec, SR);
    return { samples: mix(d, p.subarray(0, d.length)), sampleRate: SR };
  };
}

const C: [string, 'maj' | 'min'][] = [
  ['C', 'maj'],
  ['F', 'maj'],
  ['G', 'maj'],
  ['C', 'maj'],
];
const Am: [string, 'maj' | 'min'][] = [
  ['A', 'min'],
  ['D', 'min'],
  ['E', 'maj'],
  ['A', 'min'],
];
const Fm: [string, 'maj' | 'min'][] = [
  ['F', 'min'],
  ['A#', 'min'],
  ['C', 'maj'],
  ['F', 'min'],
];
const Eb: [string, 'maj' | 'min'][] = [
  ['D#', 'maj'],
  ['G#', 'maj'],
  ['A#', 'maj'],
  ['D#', 'maj'],
];

export const GOLDEN_SONGS: GoldenSong[] = [
  {
    id: 's01-clicks-120',
    note: 'accented clicks',
    render: drums({ durationSec: 24, tempo: [[0, 120]], pattern: 'clicks' }),
  },
  { id: 's02-rock-90', note: 'rock beat, slow', render: drums({ durationSec: 30, tempo: [[0, 90]] }) },
  {
    id: 's03-rock-120-C',
    note: 'rock + C major pad',
    render: drums({ durationSec: 30, tempo: [[0, 120]] }, C),
  },
  {
    id: 's04-four-128-Am',
    note: 'four-on-the-floor + A minor',
    render: drums({ durationSec: 30, tempo: [[0, 128]], pattern: 'four' }, Am),
  },
  {
    id: 's05-rock-140-swing',
    note: 'swung hats',
    render: drums({ durationSec: 30, tempo: [[0, 140]], swing: 0.33 }),
  },
  {
    id: 's06-four-160',
    note: 'fast four-on-the-floor',
    render: drums({ durationSec: 30, tempo: [[0, 160]], pattern: 'four' }),
  },
  {
    id: 's07-clicks-70',
    note: 'slow clicks',
    render: drums({ durationSec: 30, tempo: [[0, 70]], pattern: 'clicks' }),
  },
  {
    id: 's08-noise-120',
    note: 'rock under heavy noise',
    render: drums({ durationSec: 30, tempo: [[0, 120]], noise: 0.15 }),
  },
  {
    id: 's09-change-120-140',
    note: 'tempo change',
    render: drums({
      durationSec: 30,
      tempo: [
        [0, 120],
        [15, 140],
      ],
    }),
  },
  {
    id: 's10-change-128-100',
    note: 'tempo drop',
    render: drums({
      durationSec: 30,
      tempo: [
        [0, 128],
        [15, 100],
      ],
      pattern: 'four',
    }),
  },
  {
    id: 's11-offset-pickup',
    note: 'late start (offset 1.37 s)',
    render: drums({ durationSec: 30, tempo: [[0, 110]], offset: 1.37 }, Fm),
  },
  {
    id: 's12-48k',
    note: '48 kHz sample rate',
    render: () => ({
      samples: drumLoop({ durationSec: 30, tempo: [[0, 124]], sampleRate: 48000 }).samples,
      sampleRate: 48000,
    }),
  },
  {
    id: 's13-quiet',
    note: 'very quiet mix (-30 dB)',
    render: drums({ durationSec: 30, tempo: [[0, 118]], gain: 0.016 }),
  },
  {
    id: 's14-loud',
    note: 'hot mix',
    render: drums({ durationSec: 30, tempo: [[0, 126]], pattern: 'four', gain: 0.95 }, Eb),
  },
  {
    id: 's15-Fm-100',
    note: 'F minor progression',
    render: drums({ durationSec: 30, tempo: [[0, 100]] }, Fm),
  },
  {
    id: 's16-Eb-132',
    note: 'E-flat major progression',
    render: drums({ durationSec: 30, tempo: [[0, 132]], pattern: 'four' }, Eb),
  },
  {
    id: 's17-sections-ABA',
    note: 'A / B / A sections',
    render: () => {
      const A = drums({ durationSec: 24, tempo: [[0, 120]], offset: 0 }, C);
      const B = () =>
        mix(
          drumLoop({ durationSec: 24, tempo: [[0, 120]], pattern: 'four', offset: 0 }).samples,
          chordPad(
            prog(
              [
                ['E', 'min'],
                ['B', 'min'],
              ],
              6,
            ),
            2,
            SR,
            0.3,
          ),
          whiteNoise(24, SR, 0.05),
        );
      return { samples: concat(A().samples, B(), A().samples), sampleRate: SR };
    },
  },
  {
    id: 's18-build-drop',
    note: 'pad -> riser -> drop at 24 s',
    render: () => {
      const c = triad('C', 'maj');
      return {
        samples: concat(
          chordPad(Array(8).fill(c), 2, SR, 0.05),
          mix(riser(8, SR, 0.3), chordPad(Array(4).fill(c), 2, SR, 0.05)),
          drumLoop({ durationSec: 16, tempo: [[0, 128]], pattern: 'four', offset: 0, gain: 0.8 }).samples,
        ),
        sampleRate: SR,
      };
    },
  },
  {
    id: 's19-ambient',
    note: 'no beat: slow pad only (low-confidence fallback)',
    render: () => ({ samples: chordPad(prog(Am, 3), 3, SR, 0.1), sampleRate: SR }),
  },
  {
    id: 's20-silence-edges',
    note: '4 s silence, groove, 4 s silence',
    render: () => {
      const g = drumLoop({ durationSec: 20, tempo: [[0, 122]], offset: 0 }).samples;
      return { samples: concat(new Float32Array(SR * 4), g, new Float32Array(SR * 4)), sampleRate: SR };
    },
  },
];
