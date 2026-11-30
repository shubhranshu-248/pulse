import { parabolicOffset } from './dsp/stats';

export const TEMPO_MIN_BPM = 40;
export const TEMPO_MAX_BPM = 240;

export interface TempoEstimate {
  bpm: number;
  /** 0-1: how periodic the onset envelope is at this tempo. */
  confidence: number;
}

export interface TempoOptions {
  fps: number;
  /** Centre of the log-Gaussian tempo prior (8.1: 120 BPM). */
  priorBpm?: number;
  /** Width of the prior in octaves. */
  priorOctaves?: number;
}

/** Biased autocorrelation of the mean-removed envelope for lags 0..maxLag (normalised so ac[0] = 1). */
function autocorr(x: ArrayLike<number>, from: number, to: number, maxLag: number): Float64Array {
  const n = to - from;
  let m = 0;
  for (let i = from; i < to; i++) m += x[i]!;
  m /= Math.max(1, n);
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) y[i] = x[from + i]! - m;
  const ac = new Float64Array(maxLag + 2);
  for (let lag = 0; lag <= maxLag + 1 && lag < n; lag++) {
    let s = 0;
    for (let i = lag; i < n; i++) s += y[i]! * y[i - lag]!;
    ac[lag] = s;
  }
  const a0 = ac[0]!;
  if (a0 <= 1e-12) return new Float64Array(maxLag + 2);
  for (let i = 0; i <= maxLag + 1; i++) ac[i] = ac[i]! / a0;
  return ac;
}

/**
 * Tempo from the autocorrelation of an onset envelope (8.1): log-Gaussian prior around 120 BPM,
 * octave-error guard (a lag's score also counts its double and half), parabolic sub-lag refinement.
 * Works on envelope[from, to).
 */
export function estimateTempo(
  envelope: ArrayLike<number>,
  o: TempoOptions,
  from = 0,
  to = envelope.length,
): TempoEstimate {
  const fps = o.fps;
  const minLag = Math.max(2, Math.floor((60 * fps) / TEMPO_MAX_BPM));
  const maxLag = Math.ceil((60 * fps) / TEMPO_MIN_BPM);
  if (to - from < maxLag * 2) return { bpm: 0, confidence: 0 };
  const ac = autocorr(envelope, from, to, maxLag * 2);
  if (ac[0] === 0) return { bpm: 0, confidence: 0 };
  const prior = o.priorBpm ?? 120;
  const sigma = o.priorOctaves ?? 0.75;
  const at = (lag: number): number => {
    const i = Math.floor(lag);
    const f = lag - i;
    return Math.max(0, (ac[i] ?? 0) * (1 - f) + (ac[i + 1] ?? 0) * f);
  };
  const score = new Float64Array(maxLag + 2);
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = (60 * fps) / lag;
    const w = Math.exp(-0.5 * (Math.log2(bpm / prior) / sigma) ** 2);
    // Octave guard: a true beat period also shows at 2x lag and its subdivision at lag/2.
    score[lag] = w * (at(lag) + 0.5 * at(2 * lag) + 0.25 * at(lag / 2));
  }
  let best = -1;
  let bestS = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const s = score[lag]!;
    if (s > bestS && s >= score[lag - 1]! && s >= score[lag + 1]!) {
      best = lag;
      bestS = s;
    }
  }
  if (best < 0) return { bpm: 0, confidence: 0 };
  // Refine on the raw autocorrelation peak near the chosen lag.
  let peak = best;
  for (let l = best - 1; l <= best + 1; l++) if (at(l) > at(peak)) peak = l;
  const lag = peak + parabolicOffset(at(peak - 1), at(peak), at(peak + 1));
  const confidence = Math.max(0, Math.min(1, at(peak) * 1.25));
  return { bpm: (60 * fps) / lag, confidence };
}

/**
 * Local tempo through the song (handles tempo changes): windowed estimates every `hopSec`, prior
 * centred on the global tempo so windows stay in the same octave, median-smoothed. Returns the
 * beat period in FRAMES for every envelope frame.
 */
export function tempoCurve(
  envelope: ArrayLike<number>,
  fps: number,
  globalBpm: number,
  windowSec = 8,
  hopSec = 1,
): Float64Array {
  const n = envelope.length;
  const periods = new Float64Array(n);
  const globalPeriod = (60 * fps) / globalBpm;
  const win = Math.round(windowSec * fps);
  const hop = Math.round(hopSec * fps);
  if (n < win || !(globalBpm > 0)) return periods.fill(globalPeriod);
  const centres: number[] = [];
  const values: number[] = [];
  for (let start = 0; start + win <= n; start += hop) {
    const e = estimateTempo(envelope, { fps, priorBpm: globalBpm, priorOctaves: 0.35 }, start, start + win);
    centres.push(start + win / 2);
    values.push(e.confidence > 0.1 && e.bpm > 0 ? (60 * fps) / e.bpm : globalPeriod);
  }
  // Median of 5 removes single-window glitches.
  const smooth = values.map((_, i) => {
    const w = values.slice(Math.max(0, i - 2), i + 3).sort((a, b) => a - b);
    return w[w.length >> 1]!;
  });
  let j = 0;
  for (let f = 0; f < n; f++) {
    while (j + 1 < centres.length && centres[j + 1]! <= f) j++;
    const c0 = centres[j]!;
    const c1 = centres[j + 1];
    if (f <= c0 || c1 === undefined) periods[f] = smooth[j]!;
    else {
      const a = (f - c0) / (c1 - c0);
      periods[f] = smooth[j]! * (1 - a) + smooth[j + 1]! * a;
    }
  }
  return periods;
}
