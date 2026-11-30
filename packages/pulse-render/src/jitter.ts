/** Halton (2, 3) sub-pixel jitter for TAA: offsets in pixels, in [-0.5, 0.5). */
export function halton(index: number, base: number): number {
  let f = 1;
  let r = 0;
  let i = index;
  while (i > 0) {
    f /= base;
    r += f * (i % base);
    i = Math.floor(i / base);
  }
  return r;
}

export function taaJitter(frame: number, cycle = 8): [number, number] {
  const i = (frame % cycle) + 1;
  return [halton(i, 2) - 0.5, halton(i, 3) - 0.5];
}
