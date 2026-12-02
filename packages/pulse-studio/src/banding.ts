/**
 * Banding check (O5, R13). Banding is a visible contour: a 1-level step between two wide flat runs
 * in an area that should be a smooth gradient. Dithered output breaks those runs up; a truly flat
 * area has no steps at all. We count such contour edges in the 8-bit image a viewer sees (YouTube
 * delivers 8-bit to most screens) and normalise per megapixel.
 */

export interface BandingReport {
  width: number;
  height: number;
  /** Contour edges per megapixel. */
  contoursPerMp: number;
  /** Longest flat run (px) that ends in a 1-level step. */
  longestBandPx: number;
  pass: boolean;
}

/** Score an 8-bit single-channel image (row-major). `minRun` = run width that reads as a band. */
export function bandingReport(
  img: Uint8Array,
  width: number,
  height: number,
  opts: { minRun?: number; limitPerMp?: number } = {},
): BandingReport {
  const minRun = opts.minRun ?? 24;
  const limit = opts.limitPerMp ?? 100;
  let contours = 0;
  let longest = 0;
  const scan = (get: (i: number) => number, n: number) => {
    let runStart = 0;
    let prevRun = 0;
    let prevVal = get(0);
    for (let i = 1; i <= n; i++) {
      const v = i < n ? get(i) : -999;
      if (v !== prevVal) {
        const run = i - runStart;
        if (i < n && Math.abs(v - prevVal) === 1 && run >= minRun && prevRun >= minRun) {
          contours++;
          longest = Math.max(longest, run);
        }
        prevRun = run;
        runStart = i;
        prevVal = v;
      }
    }
  };
  for (let y = 0; y < height; y++) scan((x) => img[y * width + x] ?? 0, width);
  for (let x = 0; x < width; x++) scan((y) => img[y * width + x] ?? 0, height);
  const perMp = contours / ((width * height) / 1e6);
  return { width, height, contoursPerMp: perMp, longestBandPx: longest, pass: perMp <= limit };
}
