import { RealFFT, hann } from './dsp/fft';

/** Analysis frame settings (8.1): 2048-sample Hann window, 512 hop. */
export const ANALYSIS = { windowSize: 2048, hopSize: 512, minOnsetGapSec: 0.03 } as const;

/** Frames per second of analysis for a sample rate (~86 at 44.1 kHz, ~94 at 48 kHz). */
export function analysisFrameRate(sampleRate: number): number {
  if (!(sampleRate > 0)) throw new RangeError('sampleRate must be positive');
  return sampleRate / ANALYSIS.hopSize;
}

/**
 * Time stamp of analysis frame n: the centre of its window, in seconds from the first sample.
 * Frame n covers samples [n*hop - win/2, n*hop + win/2) after half-window zero padding, so its
 * centre is exactly n*hop - the first frame is centred on sample 0.
 */
export function frameTime(n: number, sampleRate: number): number {
  return (n * ANALYSIS.hopSize) / sampleRate;
}

/** Drum bands (8.1). Snare has two ranges: body + crack. */
export const DRUM_BANDS = {
  kick: [[40, 120]],
  snare: [
    [150, 400],
    [2000, 5000],
  ],
  hat: [[7000, 12000]],
} as const satisfies Record<string, readonly (readonly [number, number])[]>;

export const BAND_COUNT = 64;
export const BAND_MIN_HZ = 30;
export const BAND_MAX_HZ = 16000;

/** Everything one analysis frame yields. Arrays are owned by the caller (copied out). */
export interface FrameFeatures {
  /** Half-wave rectified spectral flux of the log spectrum, 30 Hz - 16 kHz. */
  flux: number;
  kick: number;
  snare: number;
  hat: number;
  /** Windowed RMS of the frame, linear (full-scale sine ~ 0.707). */
  rms: number;
  /** Spectral centroid in Hz (0 for silence). */
  centroidHz: number;
  /** 64 log-spaced bands, 0-1 (dB -80..0 mapped linearly). */
  bands: Float32Array;
  /** 12 pitch classes C..B, normalised to max 1 (all 0 for silence). */
  chroma: Float32Array;
}

interface BinRange {
  from: number;
  to: number;
}

/**
 * The single per-frame stage shared by the offline analyser and the live analyser (P2: one engine,
 * two paths). Feed consecutive frames of `windowSize` samples, `hopSize` apart.
 */
export class FrameAnalyser {
  readonly sampleRate: number;
  private readonly fft = new RealFFT(ANALYSIS.windowSize);
  private readonly window = hann(ANALYSIS.windowSize);
  private readonly windowed = new Float32Array(ANALYSIS.windowSize);
  private readonly mag = new Float32Array(ANALYSIS.windowSize / 2 + 1);
  private readonly logMag = new Float32Array(ANALYSIS.windowSize / 2 + 1);
  private readonly prevLog = new Float32Array(ANALYSIS.windowSize / 2 + 1);
  private hasPrev = false;
  private readonly binHz: number;
  private readonly magScale: number;
  private readonly rmsScale: number;
  private readonly fluxRange: BinRange;
  private readonly drum: Record<'kick' | 'snare' | 'hat', BinRange[]>;
  private readonly bandEdges: { lo: number; hi: number; centre: number }[];
  private readonly chromaMap: { bin: number; pc0: number; pc1: number; w1: number }[];

  constructor(sampleRate: number) {
    if (!(sampleRate > 0)) throw new RangeError('sampleRate must be positive');
    this.sampleRate = sampleRate;
    const n = ANALYSIS.windowSize;
    this.binHz = sampleRate / n;
    let wsum = 0;
    let w2 = 0;
    for (const v of this.window) {
      wsum += v;
      w2 += v * v;
    }
    this.magScale = 2 / wsum; // full-scale sine -> magnitude ~1
    this.rmsScale = Math.sqrt(n / w2);
    const bins = (lo: number, hi: number): BinRange => ({
      from: Math.max(1, Math.round(lo / this.binHz)),
      to: Math.min(n / 2, Math.round(hi / this.binHz)),
    });
    this.fluxRange = bins(30, 16000);
    this.drum = {
      kick: DRUM_BANDS.kick.map(([a, b]) => bins(a, b)),
      snare: DRUM_BANDS.snare.map(([a, b]) => bins(a, b)),
      hat: DRUM_BANDS.hat.map(([a, b]) => bins(a, b)),
    };
    this.bandEdges = [];
    const ratio = BAND_MAX_HZ / BAND_MIN_HZ;
    for (let b = 0; b < BAND_COUNT; b++) {
      const lo = BAND_MIN_HZ * ratio ** (b / BAND_COUNT);
      const hi = BAND_MIN_HZ * ratio ** ((b + 1) / BAND_COUNT);
      this.bandEdges.push({
        lo: lo / this.binHz,
        hi: hi / this.binHz,
        centre: Math.sqrt(lo * hi) / this.binHz,
      });
    }
    // Chroma: bins 200 Hz - 5 kHz, each split linearly between its two nearest pitch classes.
    this.chromaMap = [];
    for (let k = Math.ceil(200 / this.binHz); k <= Math.floor(5000 / this.binHz); k++) {
      const midi = 69 + 12 * Math.log2((k * this.binHz) / 440);
      const lo = Math.floor(midi);
      const w1 = midi - lo;
      this.chromaMap.push({ bin: k, pc0: ((lo % 12) + 12) % 12, pc1: (((lo + 1) % 12) + 12) % 12, w1 });
    }
  }

  /** Forget the previous frame (after a seek or an input change). */
  reset(): void {
    this.hasPrev = false;
  }

  /** Analyse one frame of `windowSize` raw samples. */
  process(frame: ArrayLike<number>): FrameFeatures {
    const n = ANALYSIS.windowSize;
    let sq = 0;
    for (let i = 0; i < n; i++) {
      const v = frame[i]! * this.window[i]!;
      this.windowed[i] = v;
      sq += v * v;
    }
    const rms = Math.sqrt(sq / n) * this.rmsScale;
    this.fft.magnitudes(this.windowed, this.mag);
    const half = n / 2;
    let cNum = 0;
    let cDen = 0;
    for (let k = 0; k <= half; k++) {
      const m = this.mag[k]! * this.magScale;
      this.mag[k] = m;
      this.logMag[k] = Math.log1p(1000 * m);
      if (k > 0) {
        cNum += k * this.binHz * m;
        cDen += m;
      }
    }
    const flux = this.hasPrev ? this.fluxOver([this.fluxRange]) : 0;
    const kick = this.hasPrev ? this.fluxOver(this.drum.kick) : 0;
    const snare = this.hasPrev ? this.fluxOver(this.drum.snare) : 0;
    const hat = this.hasPrev ? this.fluxOver(this.drum.hat) : 0;
    this.prevLog.set(this.logMag);
    this.hasPrev = true;

    const bands = new Float32Array(BAND_COUNT);
    for (let b = 0; b < BAND_COUNT; b++) {
      const e = this.bandEdges[b]!;
      const from = Math.ceil(e.lo);
      const to = Math.floor(e.hi);
      let p: number;
      if (to >= from) {
        let s = 0;
        for (let k = from; k <= to; k++) s += this.mag[k]! ** 2;
        p = s / (to - from + 1);
      } else {
        const k0 = Math.floor(e.centre);
        const f = e.centre - k0;
        const m = this.mag[k0]! * (1 - f) + (this.mag[k0 + 1] ?? 0) * f;
        p = m * m;
      }
      const db = 10 * Math.log10(p + 1e-12);
      bands[b] = Math.min(1, Math.max(0, (db + 80) / 80));
    }

    const chroma = new Float32Array(12);
    for (const c of this.chromaMap) {
      const m = this.mag[c.bin]!;
      chroma[c.pc0] = chroma[c.pc0]! + m * (1 - c.w1);
      chroma[c.pc1] = chroma[c.pc1]! + m * c.w1;
    }
    let cmax = 0;
    for (const v of chroma) cmax = Math.max(cmax, v);
    if (cmax > 1e-4) for (let i = 0; i < 12; i++) chroma[i] = chroma[i]! / cmax;
    else chroma.fill(0);

    return { flux, kick, snare, hat, rms, centroidHz: cDen > 1e-6 ? cNum / cDen : 0, bands, chroma };
  }

  private fluxOver(ranges: readonly BinRange[]): number {
    let s = 0;
    let count = 0;
    for (const r of ranges) {
      for (let k = r.from; k <= r.to; k++) {
        const d = this.logMag[k]! - this.prevLog[k]!;
        if (d > 0) s += d;
        count++;
      }
    }
    return count > 0 ? s / count : 0;
  }
}

/** Map a centroid in Hz to 0-1 on a log scale (100 Hz -> 0, 10 kHz -> 1). */
export function centroidToUnit(hz: number): number {
  if (hz <= 100) return 0;
  return Math.min(1, Math.log2(hz / 100) / Math.log2(100));
}

/** Map a linear RMS to 0-1 loudness (-60 dBFS -> 0, 0 dBFS -> 1). */
export function rmsToUnit(rms: number): number {
  const db = 20 * Math.log10(rms + 1e-9);
  return Math.min(1, Math.max(0, (db + 60) / 60));
}

/**
 * Run the frame analyser over a whole mono signal (offline path). Frame n is centred on sample
 * n*hop (half-window zero padding at both ends), so frameTime(n) is exact.
 */
export function analyseFrames(samples: Float32Array, sampleRate: number): FrameFeatures[] {
  const { windowSize: n, hopSize: hop } = ANALYSIS;
  const fa = new FrameAnalyser(sampleRate);
  const count = Math.max(1, Math.ceil(samples.length / hop));
  const out: FrameFeatures[] = new Array<FrameFeatures>(count);
  const buf = new Float32Array(n);
  for (let f = 0; f < count; f++) {
    const start = f * hop - n / 2;
    if (start >= 0 && start + n <= samples.length) {
      out[f] = fa.process(samples.subarray(start, start + n));
    } else {
      buf.fill(0);
      for (let i = 0; i < n; i++) {
        const s = start + i;
        if (s >= 0 && s < samples.length) buf[i] = samples[s]!;
      }
      out[f] = fa.process(buf);
    }
  }
  return out;
}
