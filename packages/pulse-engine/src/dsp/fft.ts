/**
 * Radix-2 FFT for real input (our own - no DSP dependency, deterministic on every OS; ADR-009).
 * A real frame of n samples is packed as n/2 complex values, transformed with one n/2-point
 * complex FFT, then split into the n/2 + 1 bins of the real spectrum.
 */
export class RealFFT {
  readonly size: number;
  private readonly half: number;
  private readonly cosT: Float64Array;
  private readonly sinT: Float64Array;
  private readonly cosS: Float64Array;
  private readonly sinS: Float64Array;
  private readonly rev: Uint32Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;

  constructor(size: number) {
    if (size < 4 || (size & (size - 1)) !== 0) throw new RangeError('FFT size must be a power of two >= 4');
    this.size = size;
    const h = size >> 1;
    this.half = h;
    this.cosT = new Float64Array(h >> 1);
    this.sinT = new Float64Array(h >> 1);
    for (let i = 0; i < h >> 1; i++) {
      this.cosT[i] = Math.cos((-2 * Math.PI * i) / h);
      this.sinT[i] = Math.sin((-2 * Math.PI * i) / h);
    }
    this.cosS = new Float64Array(h + 1);
    this.sinS = new Float64Array(h + 1);
    for (let k = 0; k <= h; k++) {
      this.cosS[k] = Math.cos((-2 * Math.PI * k) / size);
      this.sinS[k] = Math.sin((-2 * Math.PI * k) / size);
    }
    this.rev = new Uint32Array(h);
    const bits = Math.log2(h);
    for (let i = 0; i < h; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.re = new Float64Array(h);
    this.im = new Float64Array(h);
  }

  /**
   * Magnitude spectrum |X[k]| for k = 0..size/2 of a real frame.
   * @param input `size` samples (already windowed)
   * @param out   Float32Array of length size/2 + 1
   */
  magnitudes(input: ArrayLike<number>, out: Float32Array): Float32Array {
    const h = this.half;
    const re = this.re;
    const im = this.im;
    const rev = this.rev;
    for (let i = 0; i < h; i++) {
      const j = rev[i]!;
      re[j] = input[2 * i]!;
      im[j] = input[2 * i + 1]!;
    }
    for (let len = 2; len <= h; len <<= 1) {
      const step = h / len;
      const hl = len >> 1;
      for (let i = 0; i < h; i += len) {
        for (let k = 0; k < hl; k++) {
          const c = this.cosT[k * step]!;
          const s = this.sinT[k * step]!;
          const a = i + k;
          const b = a + hl;
          const tr = re[b]! * c - im[b]! * s;
          const ti = re[b]! * s + im[b]! * c;
          re[b] = re[a]! - tr;
          im[b] = im[a]! - ti;
          re[a] = re[a]! + tr;
          im[a] = im[a]! + ti;
        }
      }
    }
    // Split: X[k] = (Z[k] + conj Z[h-k]) / 2 + W^k (Z[k] - conj Z[h-k]) / 2i
    for (let k = 0; k <= h; k++) {
      const zr = re[k % h]!;
      const zi = im[k % h]!;
      const yr = re[(h - k) % h]!;
      const yi = -im[(h - k) % h]!;
      const er = 0.5 * (zr + yr);
      const ei = 0.5 * (zi + yi);
      const orr = 0.5 * (zi - yi);
      const oi = -0.5 * (zr - yr);
      const c = this.cosS[k]!;
      const s = this.sinS[k]!;
      const xr = er + orr * c - oi * s;
      const xi = ei + orr * s + oi * c;
      out[k] = Math.sqrt(xr * xr + xi * xi);
    }
    return out;
  }
}

/** Periodic Hann window (8.1: 2048-sample Hann). */
export function hann(size: number): Float32Array {
  const w = new Float32Array(size);
  for (let i = 0; i < size; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size);
  return w;
}
