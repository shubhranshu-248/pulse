import { median, parabolicOffset } from './dsp/stats';

export interface Onset {
  /** Seconds (frame time, sub-frame refined). */
  time: number;
  /** 0-1 relative strength. */
  strength: number;
}

export interface PeakOptions {
  /** Analysis frames per second. */
  fps: number;
  /** Median window before / after the frame, seconds (offline uses both). */
  preSec?: number;
  postSec?: number;
  /** Threshold = median * mult + delta * scale. */
  mult?: number;
  delta?: number;
  /** Minimum gap between onsets (8.1: 30 ms). */
  minGapSec?: number;
  /** Time of frame 0 (seconds). */
  t0?: number;
}

/**
 * Offline onset picking on an onset-strength envelope: adaptive median threshold over a centred
 * window, local maximum over +-30 ms, >= 30 ms apart, parabolic sub-frame refinement.
 */
export function pickOnsets(odf: ArrayLike<number>, o: PeakOptions): Onset[] {
  const fps = o.fps;
  const pre = Math.max(1, Math.round((o.preSec ?? 0.1) * fps));
  const post = Math.max(1, Math.round((o.postSec ?? 0.1) * fps));
  const mult = o.mult ?? 1.0;
  const gap = o.minGapSec ?? 0.03;
  const local = Math.max(1, Math.round(0.03 * fps));
  let peak = 0;
  for (let i = 0; i < odf.length; i++) peak = Math.max(peak, odf[i]!);
  if (peak <= 1e-9) return [];
  const delta = (o.delta ?? 0.07) * peak;
  const out: Onset[] = [];
  let last = -Infinity;
  for (let n = 1; n < odf.length - 1; n++) {
    const v = odf[n]!;
    if (v < delta) continue;
    let isMax = true;
    for (let k = Math.max(0, n - local); k <= Math.min(odf.length - 1, n + local); k++) {
      if (odf[k]! > v || (odf[k]! === v && k < n)) {
        isMax = false;
        break;
      }
    }
    if (!isMax) continue;
    const win: number[] = [];
    for (let k = Math.max(0, n - pre); k <= Math.min(odf.length - 1, n + post); k++) win.push(odf[k]!);
    if (v < median(win) * mult + delta) continue;
    const t = (o.t0 ?? 0) + (n + parabolicOffset(odf[n - 1]!, v, odf[n + 1]!)) / fps;
    if (t - last < gap) continue;
    out.push({ time: t, strength: Math.min(1, v / peak) });
    last = t;
  }
  return out;
}

/**
 * Causal (live) onset detector: confirms a peak one frame after it (~11 ms latency), threshold =
 * median of the last `preSec` + delta x a slowly decaying running peak.
 */
export class OnsetDetector {
  private readonly hist: number[] = [];
  private readonly histLen: number;
  private runningPeak = 1e-6;
  private lastOnset = -Infinity;
  private prev2 = 0;
  private prev1 = 0;
  private frames = 0;
  private readonly decay: number;

  constructor(
    private readonly fps: number,
    private readonly opts: { preSec?: number; mult?: number; delta?: number; minGapSec?: number } = {},
  ) {
    this.histLen = Math.max(3, Math.round((opts.preSec ?? 0.25) * fps));
    this.decay = Math.exp(-1 / (8 * fps)); // peak memory ~8 s
  }

  /**
   * Feed the envelope value of the frame stamped `time`. Returns an onset for the PREVIOUS frame
   * when it was a confirmed peak.
   */
  push(value: number, time: number): Onset | null {
    this.runningPeak = Math.max(value, this.runningPeak * this.decay);
    const candidate = this.prev1;
    const before = this.prev2;
    let hit: Onset | null = null;
    if (this.frames >= 2 && candidate > before && candidate >= value) {
      const delta = (this.opts.delta ?? 0.07) * this.runningPeak;
      const thr = median(this.hist) * (this.opts.mult ?? 1.0) + delta;
      const t = time - 1 / this.fps + parabolicOffset(before, candidate, value) / this.fps;
      if (candidate > thr && t - this.lastOnset >= (this.opts.minGapSec ?? 0.03)) {
        hit = { time: t, strength: Math.min(1, candidate / this.runningPeak) };
        this.lastOnset = t;
      }
    }
    this.hist.push(value);
    if (this.hist.length > this.histLen) this.hist.shift();
    this.prev2 = this.prev1;
    this.prev1 = value;
    this.frames++;
    return hit;
  }

  reset(): void {
    this.hist.length = 0;
    this.prev1 = this.prev2 = 0;
    this.frames = 0;
    this.lastOnset = -Infinity;
  }
}
