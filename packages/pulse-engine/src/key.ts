/**
 * Key detection (8.1): 12-bin chroma correlated with the 24 Krumhansl-Kessler key profiles.
 */

export const PITCH_CLASSES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;
export type PitchClass = (typeof PITCH_CLASSES)[number];
export type Mode = 'major' | 'minor';

const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

export interface KeyEstimate {
  key: PitchClass;
  mode: Mode;
  /** Pitch class index 0-11 (C = 0). */
  tonic: number;
  /** 0-1. 0 when there is no tonal content. */
  confidence: number;
  /** Correlation with all 24 keys: [0..11] major on C..B, [12..23] minor on C..B. */
  scores: number[];
}

function pearson(x: ArrayLike<number>, y: ArrayLike<number>, rot: number): number {
  let mx = 0;
  let my = 0;
  for (let i = 0; i < 12; i++) {
    mx += x[i]!;
    my += y[i]!;
  }
  mx /= 12;
  my /= 12;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < 12; i++) {
    const a = x[(i + rot) % 12]! - mx;
    const b = y[i]! - my;
    sxy += a * b;
    sxx += a * a;
    syy += b * b;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
}

/** Key from an accumulated chroma vector (any scale). */
export function estimateKey(chroma: ArrayLike<number>): KeyEstimate {
  let total = 0;
  for (let i = 0; i < 12; i++) total += chroma[i]!;
  const scores: number[] = [];
  for (let t = 0; t < 12; t++) scores.push(pearson(chroma, MAJOR, t));
  for (let t = 0; t < 12; t++) scores.push(pearson(chroma, MINOR, t));
  if (total <= 1e-9) return { key: 'C', mode: 'major', tonic: 0, confidence: 0, scores: scores.map(() => 0) };
  let best = 0;
  for (let i = 1; i < 24; i++) if (scores[i]! > scores[best]!) best = i;
  let second = -1;
  for (let i = 0; i < 24; i++) if (i !== best && scores[i]! > second) second = scores[i]!;
  const r = scores[best]!;
  const confidence = Math.max(0, Math.min(1, r)) * (1 - Math.exp(-(r - second) / 0.05));
  const tonic = best % 12;
  return { key: PITCH_CLASSES[tonic]!, mode: best < 12 ? 'major' : 'minor', tonic, confidence, scores };
}

/** Accumulate frame chroma weighted by loudness (quiet frames say little about the key). */
export function accumulateChroma(chroma: ArrayLike<Float32Array>, weights: ArrayLike<number>): Float64Array {
  const acc = new Float64Array(12);
  for (let f = 0; f < chroma.length; f++) {
    const w = weights[f] ?? 0;
    const c = chroma[f];
    if (!c || w <= 0) continue;
    for (let i = 0; i < 12; i++) acc[i] = acc[i]! + c[i]! * w;
  }
  return acc;
}
