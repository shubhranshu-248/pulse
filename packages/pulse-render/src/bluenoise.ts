import { mulberry32 } from './prng';

/**
 * Blue-noise threshold map by void-and-cluster (Ulichney 1993), toroidal, deterministic from a
 * seed. Used for dithering the 8/10-bit output (no banding on dark gradients, R16 / O5).
 * Returns ranks normalised to [0, 1) as a Float32Array of size*size, row-major.
 */
export function blueNoise(size = 64, seed = 7, sigma = 1.5): Float32Array {
  const n = size * size;
  // Toroidal Gaussian kernel (energy contribution of a set pixel at distance (dx, dy)).
  const kern = new Float32Array(n);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = Math.min(x, size - x);
      const dy = Math.min(y, size - y);
      kern[y * size + x] = Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma));
    }
  }
  const energy = new Float32Array(n);
  const on = new Uint8Array(n);
  const splat = (p: number, sign: number): void => {
    const px = p % size;
    const py = (p / size) | 0;
    for (let y = 0; y < size; y++) {
      const ky = ((y - py + size) % size) * size;
      const ry = y * size;
      for (let x = 0; x < size; x++) energy[ry + x]! += sign * kern[ky + ((x - px + size) % size)]!;
    }
  };
  const tightest = (): number => {
    let best = -1;
    let v = -Infinity;
    for (let i = 0; i < n; i++) if (on[i] && energy[i]! > v) [v, best] = [energy[i]!, i];
    return best;
  };
  const largestVoid = (): number => {
    let best = -1;
    let v = Infinity;
    for (let i = 0; i < n; i++) if (!on[i] && energy[i]! < v) [v, best] = [energy[i]!, i];
    return best;
  };
  // Initial pattern: ~10 % seeded random points, then relax clusters into voids.
  const rnd = mulberry32(seed);
  const initial = Math.max(1, Math.round(n * 0.1));
  let placed = 0;
  while (placed < initial) {
    const p = Math.floor(rnd() * n);
    if (!on[p]) {
      on[p] = 1;
      splat(p, 1);
      placed++;
    }
  }
  for (let guard = 0; guard < n; guard++) {
    const c = tightest();
    on[c] = 0;
    splat(c, -1);
    const v = largestVoid();
    if (v === c) {
      on[c] = 1;
      splat(c, 1);
      break;
    }
    on[v] = 1;
    splat(v, 1);
  }
  const rank = new Int32Array(n).fill(-1);
  const proto = on.slice();
  const protoEnergy = energy.slice();
  // Phase 1: remove the tightest cluster, ranks initial-1 .. 0.
  for (let r = initial - 1; r >= 0; r--) {
    const c = tightest();
    on[c] = 0;
    splat(c, -1);
    rank[c] = r;
  }
  on.set(proto);
  energy.set(protoEnergy);
  // Phase 2 + 3: fill the largest void, ranks initial .. n-1.
  for (let r = initial; r < n; r++) {
    const v = largestVoid();
    on[v] = 1;
    splat(v, 1);
    rank[v] = r;
  }
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = (rank[i]! + 0.5) / n;
  return out;
}
