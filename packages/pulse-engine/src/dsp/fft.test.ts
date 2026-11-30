import { describe, expect, it } from 'vitest';
import { RealFFT, hann } from './fft';
import { mulberry32 } from '../synth';

function naive(x: Float32Array): Float32Array {
  const n = x.length;
  const out = new Float32Array(n / 2 + 1);
  for (let k = 0; k <= n / 2; k++) {
    let re = 0;
    let im = 0;
    for (let t = 0; t < n; t++) {
      re += x[t]! * Math.cos((2 * Math.PI * k * t) / n);
      im -= x[t]! * Math.sin((2 * Math.PI * k * t) / n);
    }
    out[k] = Math.hypot(re, im);
  }
  return out;
}

describe('RealFFT', () => {
  it('matches a naive DFT on random input', () => {
    const rnd = mulberry32(42);
    for (const n of [8, 64, 256]) {
      const x = new Float32Array(n).map(() => rnd() * 2 - 1);
      const got = new RealFFT(n).magnitudes(x, new Float32Array(n / 2 + 1));
      const want = naive(x);
      for (let k = 0; k <= n / 2; k++) expect(got[k]).toBeCloseTo(want[k]!, 3);
    }
  });
  it('puts a bin-centred sine in its bin', () => {
    const n = 2048;
    const x = new Float32Array(n).map((_, i) => Math.sin((2 * Math.PI * 100 * i) / n));
    const m = new RealFFT(n).magnitudes(x, new Float32Array(n / 2 + 1));
    let arg = 0;
    m.forEach((v, i) => (v > m[arg]! ? (arg = i) : 0));
    expect(arg).toBe(100);
    expect(m[100]).toBeCloseTo(n / 2, 0);
  });
  it('rejects sizes that are not powers of two', () => {
    expect(() => new RealFFT(1000)).toThrow(RangeError);
  });
  it('hann is zero at 0 and one in the middle', () => {
    const w = hann(2048);
    expect(w[0]).toBe(0);
    expect(w[1024]).toBeCloseTo(1, 6);
  });
});
