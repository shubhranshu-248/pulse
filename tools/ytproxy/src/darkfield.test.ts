import { describe, expect, it } from 'vitest';
import { darkFieldLevels, squaredDistance } from './darkfield';

describe('squaredDistance', () => {
  it('matches brute force on a small mask', () => {
    const w = 23;
    const h = 17;
    const mask = new Uint8Array(w * h);
    const pts = [
      [3, 4],
      [18, 2],
      [11, 15],
    ] as const;
    for (const [x, y] of pts) mask[y * w + x] = 1;
    const d = squaredDistance(mask, w, h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const best = Math.min(...pts.map(([px, py]) => (x - px) ** 2 + (y - py) ** 2));
        expect(d[y * w + x]).toBe(best);
      }
    }
  });
});

describe('darkFieldLevels', () => {
  const w = 400;
  const h = 200;

  it('a flat base with one bar is ONE level', () => {
    const img = new Uint8Array(w * h).fill(15);
    for (let y = 50; y < 200; y++) for (let x = 195; x < 205; x++) img[y * w + x] = 200;
    const r = darkFieldLevels(img, w, h);
    expect(r.significant).toBe(1);
    expect(r.levels[0]!.grey).toBe(15);
  });

  it('a glow halo inside the margin is ignored, a wide halo and dark corners are counted', () => {
    const img = new Uint8Array(w * h).fill(15);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dx = Math.abs(x - 200);
        if (dx < 5) img[y * w + x] = 200;
        else if (dx < 30)
          img[y * w + x] = 17; // close halo: masked by the 40 px margin
        else if (dx < 90) img[y * w + x] = 16; // wide halo: a visible step on the field
        if (x < 20 && y < 20) img[y * w + x] = 14; // vignetted corner
      }
    }
    const r = darkFieldLevels(img, w, h, { minShare: 0.001 });
    const greys = r.levels.map((l) => l.grey).sort();
    expect(greys).toEqual([14, 15, 16]);
    expect(r.significant).toBe(3);
  });

  it('no bars at all: the whole dark frame is the field', () => {
    const img = new Uint8Array(w * h).fill(15);
    const r = darkFieldLevels(img, w, h);
    expect(r.fieldPx).toBe(w * h);
    expect(r.significant).toBe(1);
  });
});
