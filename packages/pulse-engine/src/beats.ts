import { convolveSame, gaussianKernel, median, parabolicOffset, std } from './dsp/stats';

export interface BeatTrack {
  /** Beat times in seconds. */
  times: number[];
  /** Per-beat confidence 0-1 (onset support at the beat). */
  confidence: number[];
  /** Frame index of each beat (for feature look-ups). */
  frames: number[];
}

export interface BeatOptions {
  fps: number;
  /** Beat period in frames for every envelope frame (tempoCurve). */
  periods: ArrayLike<number>;
  /** Ellis/librosa tightness: how strongly beats keep the period. */
  tightness?: number;
  /** Time of envelope frame 0 (seconds). */
  t0?: number;
}

/**
 * Offline beat tracking by dynamic programming (Ellis 2007), with a per-frame period so tempo
 * changes are followed. Returns no beats for a flat envelope (silence).
 */
export function trackBeats(envelope: ArrayLike<number>, o: BeatOptions): BeatTrack {
  const n = envelope.length;
  const empty: BeatTrack = { times: [], confidence: [], frames: [] };
  if (n < 4) return empty;
  const sd = std(envelope);
  if (sd <= 1e-9) return empty;
  let meanP = 0;
  for (let i = 0; i < n; i++) meanP += o.periods[i]!;
  meanP /= n;
  const norm = new Float64Array(n);
  for (let i = 0; i < n; i++) norm[i] = envelope[i]! / sd;
  const local = convolveSame(norm, gaussianKernel(Math.max(1, meanP / 32)));
  const tight = o.tightness ?? 100;
  const cum = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  for (let t = 0; t < n; t++) {
    const P = o.periods[t]!;
    const lo = t - Math.round(2 * P);
    const hi = t - Math.round(P / 2);
    let best = -Infinity;
    let arg = -1;
    for (let p = Math.max(0, lo); p <= hi; p++) {
      const s = cum[p]! - tight * Math.log((t - p) / P) ** 2;
      if (s > best) {
        best = s;
        arg = p;
      }
    }
    cum[t] = local[t]! + (arg >= 0 ? best : 0);
    back[t] = arg;
  }
  // Last beat: the final local maximum of the cumulative score above half the median maximum.
  const maxima: number[] = [];
  for (let t = 1; t < n - 1; t++) if (cum[t]! > cum[t - 1]! && cum[t]! >= cum[t + 1]!) maxima.push(t);
  if (maxima.length === 0) return empty;
  const med = median(maxima.map((t) => cum[t]!));
  let last = maxima[maxima.length - 1]!;
  for (let i = maxima.length - 1; i >= 0; i--) {
    if (cum[maxima[i]!]! > 0.5 * med) {
      last = maxima[i]!;
      break;
    }
  }
  const frames: number[] = [];
  for (let t = last; t >= 0; t = back[t]!) frames.push(t);
  frames.reverse();
  // Trim weak beats at both ends (intro/outro silence): local score under half its RMS.
  let rms = 0;
  for (let i = 0; i < n; i++) rms += local[i]! ** 2;
  rms = Math.sqrt(rms / n);
  let a = 0;
  let b = frames.length;
  while (a < b && local[frames[a]!]! < 0.5 * rms) a++;
  while (b > a && local[frames[b - 1]!]! < 0.5 * rms) b--;
  const kept = frames.slice(a, b);
  const sortedLocal = kept.map((f) => local[f]!).sort((x, y) => x - y);
  const ref = sortedLocal[Math.floor(sortedLocal.length * 0.9)] ?? 1;
  const t0 = o.t0 ?? 0;
  return {
    frames: kept,
    times: kept.map((f) => {
      const off = f > 0 && f < n - 1 ? parabolicOffset(local[f - 1]!, local[f]!, local[f + 1]!) : 0;
      return t0 + (f + off) / o.fps;
    }),
    confidence: kept.map((f) => Math.max(0, Math.min(1, local[f]! / (ref || 1)))),
  };
}
