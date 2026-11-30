/**
 * Downbeats (8.1): 4/4 assumed in v1. Each beat gets an accent (low-frequency onset strength +
 * loudness + harmonic change since the previous beat); the beat phase 0-3 with the highest mean
 * accent is the bar start.
 */

export interface BeatAccentInput {
  /** Per-beat frame indices into the frame arrays below. */
  beatFrames: number[];
  kick: ArrayLike<number>;
  energy: ArrayLike<number>;
  chroma: ArrayLike<Float32Array>;
  /** Search radius around each beat in frames (picks the local max of the kick flux). */
  radius?: number;
}

export function beatAccents(o: BeatAccentInput): number[] {
  const r = o.radius ?? 2;
  const n = o.kick.length;
  const raw = o.beatFrames.map((f, i) => {
    let k = 0;
    for (let j = Math.max(0, f - r); j <= Math.min(n - 1, f + r); j++) k = Math.max(k, o.kick[j]!);
    const prev = o.beatFrames[i - 1];
    let change = 0;
    if (prev !== undefined) {
      const a = meanChroma(o.chroma, prev, f);
      const b = meanChroma(o.chroma, f, o.beatFrames[i + 1] ?? Math.min(n, f + (f - prev)));
      change = 1 - cosine(a, b);
    }
    return { k, e: o.energy[f] ?? 0, change };
  });
  const norm = (vals: number[]): number[] => {
    const max = Math.max(1e-9, ...vals);
    return vals.map((v) => v / max);
  };
  const k = norm(raw.map((x) => x.k));
  const e = norm(raw.map((x) => x.e));
  const c = norm(raw.map((x) => x.change));
  return raw.map((_, i) => 0.6 * k[i]! + 0.2 * e[i]! + 0.2 * c[i]!);
}

function meanChroma(chroma: ArrayLike<Float32Array>, from: number, to: number): Float64Array {
  const m = new Float64Array(12);
  const end = Math.max(from + 1, Math.min(chroma.length, to));
  for (let f = from; f < end; f++) {
    const c = chroma[f];
    if (c) for (let i = 0; i < 12; i++) m[i] = m[i]! + c[i]!;
  }
  return m;
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    ab += a[i]! * b[i]!;
    aa += a[i]! ** 2;
    bb += b[i]! ** 2;
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0;
}

export interface DownbeatResult {
  /** Index into the beat list of the first downbeat (0-3). */
  phase: number;
  /** 0-1: margin of the winning phase over the runner-up. */
  confidence: number;
}

/** Pick the 4/4 bar phase from per-beat accents. */
export function downbeatPhase(accents: number[]): DownbeatResult {
  if (accents.length < 8) return { phase: 0, confidence: 0 };
  const sums = [0, 0, 0, 0];
  const counts = [0, 0, 0, 0];
  accents.forEach((a, i) => {
    sums[i % 4] = sums[i % 4]! + a;
    counts[i % 4] = counts[i % 4]! + 1;
  });
  const means = sums.map((s, i) => s / Math.max(1, counts[i]!));
  const order = [0, 1, 2, 3].sort((a, b) => means[b]! - means[a]!);
  const best = means[order[0]!]!;
  const second = means[order[1]!]!;
  return { phase: order[0]!, confidence: best > 0 ? Math.min(1, (best - second) / best / 0.3) : 0 };
}
