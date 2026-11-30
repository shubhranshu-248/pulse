/** Small numeric helpers shared by the analysis stages. All deterministic. */

export function mean(a: ArrayLike<number>, from = 0, to = a.length): number {
  if (to <= from) return 0;
  let s = 0;
  for (let i = from; i < to; i++) s += a[i]!;
  return s / (to - from);
}

export function std(a: ArrayLike<number>): number {
  const m = mean(a);
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i]! - m) ** 2;
  return a.length > 0 ? Math.sqrt(s / a.length) : 0;
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : 0.5 * (s[m - 1]! + s[m]!);
}

export function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/** Vertex offset (-0.5..0.5) of the parabola through three neighbouring samples. */
export function parabolicOffset(a: number, b: number, c: number): number {
  const d = a - 2 * b + c;
  if (d === 0) return 0;
  const p = (0.5 * (a - c)) / d;
  return p > 0.5 ? 0.5 : p < -0.5 ? -0.5 : p;
}

/** Normalised Gaussian kernel with the given sigma (in samples), radius 3 sigma. */
export function gaussianKernel(sigma: number): Float64Array {
  const r = Math.max(1, Math.ceil(3 * sigma));
  const k = new Float64Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) {
    const v = Math.exp(-0.5 * (i / sigma) ** 2);
    k[i + r] = v;
    s += v;
  }
  for (let i = 0; i < k.length; i++) k[i] = k[i]! / s;
  return k;
}

/** Same-length convolution with zero padding. */
export function convolveSame(x: ArrayLike<number>, k: ArrayLike<number>): Float64Array {
  const r = (k.length - 1) >> 1;
  const y = new Float64Array(x.length);
  for (let i = 0; i < x.length; i++) {
    let s = 0;
    for (let j = 0; j < k.length; j++) {
      const t = i + j - r;
      if (t >= 0 && t < x.length) s += x[t]! * k[j]!;
    }
    y[i] = s;
  }
  return y;
}

/** Round to a fixed number of decimals (JSON output stays small and stable). */
export function round(x: number, decimals = 4): number {
  const f = 10 ** decimals;
  return Math.round(x * f) / f;
}

/** One-pole smoother with separate attack and release time constants (seconds). */
export class Smoother {
  private value = 0;
  private started = false;
  constructor(
    private readonly attackSec: number,
    private readonly releaseSec: number,
  ) {}
  step(x: number, dt: number): number {
    if (!this.started) {
      this.value = x;
      this.started = true;
      return x;
    }
    const tau = x > this.value ? this.attackSec : this.releaseSec;
    const a = tau <= 0 ? 1 : 1 - Math.exp(-dt / tau);
    this.value += a * (x - this.value);
    return this.value;
  }
  get current(): number {
    return this.value;
  }
}
