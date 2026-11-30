/**
 * Deterministic synthetic test signals with known answers (R6). Used by the unit tests and the
 * golden-set builder (tools/golden). Every random number comes from a seeded PRNG.
 */

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** RBJ biquad (band-pass / high-pass / low-pass), direct form I. */
function biquad(
  x: Float32Array,
  type: 'lp' | 'hp' | 'bp',
  freq: number,
  q: number,
  sr: number,
): Float32Array {
  const w = (2 * Math.PI * freq) / sr;
  const alpha = Math.sin(w) / (2 * q);
  const cw = Math.cos(w);
  let b0: number, b1: number, b2: number;
  if (type === 'lp') [b0, b1, b2] = [(1 - cw) / 2, 1 - cw, (1 - cw) / 2];
  else if (type === 'hp') [b0, b1, b2] = [(1 + cw) / 2, -(1 + cw), (1 + cw) / 2];
  else [b0, b1, b2] = [alpha, 0, -alpha];
  const a0 = 1 + alpha;
  const a1 = -2 * cw;
  const a2 = 1 - alpha;
  const y = new Float32Array(x.length);
  let x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = (b0 * x[i]! + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1;
    x1 = x[i]!;
    y2 = y1;
    y1 = v;
    y[i] = v;
  }
  return y;
}

export type Voice = 'click' | 'kick' | 'snare' | 'hat';

/** Render one drum voice (mono, peak ~1) at the given sample rate. */
export function renderVoice(voice: Voice, sr: number, seed = 1): Float32Array {
  const rnd = mulberry32(seed);
  if (voice === 'click') {
    const n = Math.round(0.02 * sr);
    const y = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      y[i] = Math.sin(2 * Math.PI * 1000 * t) * Math.exp(-t / 0.004);
    }
    return y;
  }
  if (voice === 'kick') {
    const n = Math.round(0.25 * sr);
    const y = new Float32Array(n);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const f = 50 + 70 * Math.exp(-t / 0.03);
      ph += (2 * Math.PI * f) / sr;
      y[i] = Math.sin(ph) * Math.exp(-t / 0.12);
    }
    return y;
  }
  if (voice === 'snare') {
    const n = Math.round(0.18 * sr);
    const noise = new Float32Array(n);
    for (let i = 0; i < n; i++) noise[i] = rnd() * 2 - 1;
    const crack = biquad(noise, 'bp', 3200, 0.8, sr);
    const y = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      y[i] = (1.4 * crack[i]! + 0.6 * Math.sin(2 * Math.PI * 200 * t)) * Math.exp(-t / 0.05);
    }
    return y;
  }
  const n = Math.round(0.05 * sr);
  const noise = new Float32Array(n);
  for (let i = 0; i < n; i++) noise[i] = rnd() * 2 - 1;
  const hp = biquad(biquad(noise, 'hp', 7500, 0.7, sr), 'lp', 11500, 0.7, sr);
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) y[i] = 1.6 * hp[i]! * Math.exp(-(i / sr) / 0.012);
  return y;
}

/** Add `src * gain` into `dst` starting at time `t` (seconds). */
export function mixAt(dst: Float32Array, src: Float32Array, t: number, sr: number, gain = 1): void {
  const start = Math.round(t * sr);
  for (let i = 0; i < src.length; i++) {
    const j = start + i;
    if (j >= 0 && j < dst.length) dst[j] = dst[j]! + src[i]! * gain;
  }
}

/** Beat times for a tempo map: [[startSec, bpm], ...] with the first segment starting at `offset`. */
export function beatGrid(durationSec: number, segments: [number, number][], offset = 0.5): number[] {
  const beats: number[] = [];
  let t = offset;
  let i = 0;
  while (t < durationSec - 0.05) {
    beats.push(t);
    while (i + 1 < segments.length && t >= segments[i + 1]![0]) i++;
    t += 60 / segments[i]![1];
  }
  return beats;
}

export interface SynthSong {
  samples: Float32Array;
  sampleRate: number;
  beats: number[];
  downbeats: number[];
  kicks: number[];
  snares: number[];
  hats: number[];
}

export interface DrumLoopOptions {
  durationSec: number;
  sampleRate?: number;
  /** Tempo map [[startSec, bpm], ...]; first entry starts at 0. */
  tempo: [number, number][];
  offset?: number;
  /** 0 = straight, 0.33 = triplet swing on the off-beat hats. */
  swing?: number;
  /** Extra white noise level (0-1). */
  noise?: number;
  seed?: number;
  /** Pattern: 'four' (kick every beat), 'rock' (kick 1+3, snare 2+4), 'clicks' (accented clicks). */
  pattern?: 'four' | 'rock' | 'clicks';
  gain?: number;
}

/** A drum loop with known beats, downbeats (every 4th beat from the first) and drum hits. */
export function drumLoop(o: DrumLoopOptions): SynthSong {
  const sr = o.sampleRate ?? 44100;
  const n = Math.round(o.durationSec * sr);
  const y = new Float32Array(n);
  const beats = beatGrid(o.durationSec, o.tempo, o.offset ?? 0.5);
  const kick = renderVoice('kick', sr, 2);
  const snare = renderVoice('snare', sr, 3);
  const hat = renderVoice('hat', sr, 4);
  const click = renderVoice('click', sr);
  const kicks: number[] = [];
  const snares: number[] = [];
  const hats: number[] = [];
  const g = o.gain ?? 0.5;
  const pattern = o.pattern ?? 'rock';
  beats.forEach((t, i) => {
    const bar = i % 4;
    const next = beats[i + 1] ?? t + (beats[1]! - beats[0]!);
    const off = t + (next - t) * (0.5 + (o.swing ?? 0) * 0.5);
    if (pattern === 'clicks') {
      mixAt(y, click, t, sr, g * (bar === 0 ? 1 : 0.45));
      kicks.push(t);
      return;
    }
    if (pattern === 'four' || bar === 0 || bar === 2) {
      mixAt(y, kick, t, sr, g * (bar === 0 ? 1 : 0.8));
      kicks.push(t);
    }
    if (pattern === 'rock' && (bar === 1 || bar === 3)) {
      mixAt(y, snare, t, sr, g * 0.7);
      snares.push(t);
    }
    if (pattern === 'four' && (bar === 1 || bar === 3)) {
      mixAt(y, snare, t, sr, g * 0.5);
      snares.push(t);
    }
    mixAt(y, hat, t, sr, g * 0.25);
    mixAt(y, hat, off, sr, g * 0.18);
    hats.push(t, off);
  });
  if (o.noise) {
    const rnd = mulberry32(o.seed ?? 9);
    for (let i = 0; i < n; i++) y[i] = y[i]! + (rnd() * 2 - 1) * o.noise;
  }
  const downbeats = beats.filter((_, i) => i % 4 === 0);
  return { samples: y, sampleRate: sr, beats, downbeats, kicks, snares, hats: hats.sort((a, b) => a - b) };
}

const NOTE: Record<string, number> = {
  C: 0,
  'C#': 1,
  D: 2,
  'D#': 3,
  E: 4,
  F: 5,
  'F#': 6,
  G: 7,
  'G#': 8,
  A: 9,
  'A#': 10,
  B: 11,
};

/** Pitch classes of a triad, e.g. chord('A', 'min'). */
export function triad(root: string, quality: 'maj' | 'min'): number[] {
  const r = NOTE[root];
  if (r === undefined) throw new Error(`unknown note ${root}`);
  return [r, (r + (quality === 'maj' ? 4 : 3)) % 12, (r + 7) % 12];
}

/**
 * A pad playing a chord progression (pitch classes per chord, octave 4, 4 harmonics, soft
 * attack). Bass doubles the first pitch class an octave down.
 */
export function chordPad(
  chords: number[][],
  chordSec: number,
  sampleRate = 44100,
  gain = 0.15,
): Float32Array {
  const sr = sampleRate;
  const n = Math.round(chords.length * chordSec * sr);
  const y = new Float32Array(n);
  chords.forEach((pcs, ci) => {
    const start = Math.round(ci * chordSec * sr);
    const len = Math.round(chordSec * sr);
    const notes = pcs.map((pc) => 60 + pc).concat([48 + pcs[0]!]);
    for (const midi of notes) {
      const f = 440 * 2 ** ((midi - 69) / 12);
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const env = Math.min(1, t / 0.05) * Math.min(1, (len - i) / sr / 0.05);
        let v = 0;
        for (let h = 1; h <= 4; h++) v += Math.sin(2 * Math.PI * f * h * t) / h;
        y[start + i] = y[start + i]! + v * env * gain;
      }
    }
  });
  return y;
}

/** Linear sine sweep from f0 to f1 Hz. */
export function sineSweep(
  f0: number,
  f1: number,
  durationSec: number,
  sampleRate = 44100,
  gain = 0.5,
): Float32Array {
  const n = Math.round(durationSec * sampleRate);
  const y = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const f = f0 + ((f1 - f0) * i) / n;
    ph += (2 * Math.PI * f) / sampleRate;
    y[i] = Math.sin(ph) * gain;
  }
  return y;
}

/** White noise. */
export function whiteNoise(durationSec: number, sampleRate = 44100, gain = 0.3, seed = 5): Float32Array {
  const rnd = mulberry32(seed);
  const y = new Float32Array(Math.round(durationSec * sampleRate));
  for (let i = 0; i < y.length; i++) y[i] = (rnd() * 2 - 1) * gain;
  return y;
}

/** A riser: high-passed noise (no low end) swelling from silence to `gain`. */
export function riser(durationSec: number, sampleRate = 44100, gain = 0.3, seed = 6): Float32Array {
  const hp = biquad(
    biquad(whiteNoise(durationSec, sampleRate, 1, seed), 'hp', 1500, 0.7, sampleRate),
    'hp',
    1500,
    0.7,
    sampleRate,
  );
  return ramp(hp, 0, gain);
}

/** Element-wise sum of signals (length of the longest). */
export function mix(...signals: Float32Array[]): Float32Array {
  const n = Math.max(...signals.map((s) => s.length));
  const y = new Float32Array(n);
  for (const s of signals) for (let i = 0; i < s.length; i++) y[i] = y[i]! + s[i]!;
  return y;
}

/** Concatenate signals end to end. */
export function concat(...signals: Float32Array[]): Float32Array {
  const y = new Float32Array(signals.reduce((a, s) => a + s.length, 0));
  let o = 0;
  for (const s of signals) {
    y.set(s, o);
    o += s.length;
  }
  return y;
}

/** Multiply a signal by a linear gain ramp from g0 to g1 (in place, returns it). */
export function ramp(x: Float32Array, g0: number, g1: number): Float32Array {
  for (let i = 0; i < x.length; i++) x[i] = x[i]! * (g0 + ((g1 - g0) * i) / x.length);
  return x;
}

/** Beat-tracking F-measure (mir_eval style, one-to-one matching within +-tol seconds). */
export function fMeasure(estimated: number[], reference: number[], tol = 0.07): number {
  if (estimated.length === 0 && reference.length === 0) return 1;
  if (estimated.length === 0 || reference.length === 0) return 0;
  const used = new Set<number>();
  let hits = 0;
  for (const r of reference) {
    let best = -1;
    let bestD = tol;
    estimated.forEach((e, i) => {
      const d = Math.abs(e - r);
      if (!used.has(i) && d <= bestD) {
        best = i;
        bestD = d;
      }
    });
    if (best >= 0) {
      used.add(best);
      hits++;
    }
  }
  const p = hits / estimated.length;
  const r = hits / reference.length;
  return p + r === 0 ? 0 : (2 * p * r) / (p + r);
}
