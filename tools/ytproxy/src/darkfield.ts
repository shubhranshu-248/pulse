/**
 * Dark-field flat steps (O5, Card 20). After YouTube's re-encode the grain is gone and the near-black
 * field becomes a few flat grey plateaus; each plateau edge is a visible step. We take the "dark
 * field" = pixels darker than `darkMax` that lie farther than `marginPx` from any brighter pixel
 * (the bars and their bright glow), and list the grey levels found there with their area.
 * Target: ONE level (the charcoal base).
 */

export interface LevelArea {
  grey: number;
  px: number;
  /** Share of the dark field (0-1). */
  share: number;
}

export interface DarkFieldReport {
  width: number;
  height: number;
  darkMax: number;
  marginPx: number;
  /** Dark-field pixels and their share of the frame. */
  fieldPx: number;
  fieldShare: number;
  /** Levels by area, largest first. */
  levels: LevelArea[];
  /** Levels covering at least `minShare` of the field. */
  significant: number;
  minShare: number;
}

const INF = 1e20;

/** 1-D squared Euclidean distance transform (Felzenszwalb & Huttenlocher 2012), in place. */
function edt1d(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  const meet = (q: number, p: number) => (f[q]! + q * q - (f[p]! + p * p)) / (2 * q - 2 * p);
  for (let q = 1; q < n; q++) {
    let s = meet(q, v[k]!);
    // z[0] = -INF ends the loop at k = 0
    while (s <= z[k]!) {
      k--;
      s = meet(q, v[k]!);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1]! < q) k++;
    const p = v[k]!;
    d[q] = (q - p) * (q - p) + f[p]!;
  }
}

/** Squared distance from every pixel to the nearest pixel where `mask` is set. */
export function squaredDistance(mask: Uint8Array, width: number, height: number): Float64Array {
  const n = Math.max(width, height);
  const f = new Float64Array(n);
  const d = new Float64Array(n);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  const out = new Float64Array(width * height);
  for (let i = 0; i < out.length; i++) out[i] = mask[i] ? 0 : INF;
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) f[y] = out[y * width + x]!;
    edt1d(f, height, d, v, z);
    for (let y = 0; y < height; y++) out[y * width + x] = d[y]!;
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) f[x] = out[y * width + x]!;
    edt1d(f, width, d, v, z);
    for (let x = 0; x < width; x++) out[y * width + x] = d[x]!;
  }
  return out;
}

/** Grey levels of the dark field in an 8-bit single-channel image (row-major). */
export function darkFieldLevels(
  img: Uint8Array,
  width: number,
  height: number,
  opts: { darkMax?: number; marginPx?: number; minShare?: number } = {},
): DarkFieldReport {
  const darkMax = opts.darkMax ?? 30;
  const marginPx = opts.marginPx ?? 40;
  const minShare = opts.minShare ?? 0.01;
  const bright = new Uint8Array(width * height);
  for (let i = 0; i < bright.length; i++) bright[i] = img[i]! >= darkMax ? 1 : 0;
  const dist = squaredDistance(bright, width, height);
  const hist = new Float64Array(256);
  const m2 = marginPx * marginPx;
  let field = 0;
  for (let i = 0; i < bright.length; i++) {
    if (!bright[i] && dist[i]! > m2) {
      hist[img[i]!]!++;
      field++;
    }
  }
  const levels: LevelArea[] = [];
  for (let g = 0; g < 256; g++) {
    if (hist[g]! > 0) levels.push({ grey: g, px: hist[g]!, share: field ? hist[g]! / field : 0 });
  }
  levels.sort((a, b) => b.px - a.px);
  return {
    width,
    height,
    darkMax,
    marginPx,
    fieldPx: field,
    fieldShare: field / (width * height),
    levels,
    significant: levels.filter((l) => l.share >= minShare).length,
    minShare,
  };
}
