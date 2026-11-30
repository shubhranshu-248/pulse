import { relativeLuminance } from './color';

/**
 * Photosensitivity check (R12, WCAG 2.3.1 "Three Flashes or Below Threshold").
 * A general flash = a pair of opposing changes in relative luminance of >= 10 % where the darker
 * state is below 0.80. A red flash = a pair of opposing transitions into / out of saturated red
 * (R / (R+G+B) >= 0.8) covering a significant area. More than 3 flashes in any 1 s window fails.
 * Measured per frame over the whole frame and over a 3 x 3 grid of regions (each ~11 % of the
 * screen - the WCAG "25 % of 10 degrees of view" area at typical viewing distance), worst region wins.
 */

export const FLASH_GRID = 3;
export const REGIONS = 1 + FLASH_GRID * FLASH_GRID;

export interface FrameLight {
  /** Mean relative luminance per region: [whole frame, then grid row-major]. */
  luminance: number[];
  /** Share of saturated-red pixels per region. */
  red: number[];
}

/** Measure one RGBA frame (display-encoded, 0-255 or 0-1 values; `scale` = max value). */
export function measureFrame(
  rgba: ArrayLike<number>,
  width: number,
  height: number,
  scale = 255,
  step = 2,
): FrameLight {
  const lum = new Array<number>(REGIONS).fill(0);
  const red = new Array<number>(REGIONS).fill(0);
  const cnt = new Array<number>(REGIONS).fill(0);
  for (let y = 0; y < height; y += step) {
    const gy = Math.min(FLASH_GRID - 1, Math.floor((y / height) * FLASH_GRID));
    for (let x = 0; x < width; x += step) {
      const gx = Math.min(FLASH_GRID - 1, Math.floor((x / width) * FLASH_GRID));
      const i = (y * width + x) * 4;
      const r = rgba[i]! / scale;
      const g = rgba[i + 1]! / scale;
      const b = rgba[i + 2]! / scale;
      const l = relativeLuminance(r, g, b);
      const sum = r + g + b;
      const isRed = sum > 0.15 && r / sum >= 0.8 ? 1 : 0;
      for (const k of [0, 1 + gy * FLASH_GRID + gx]) {
        lum[k]! += l;
        red[k]! += isRed;
        cnt[k]!++;
      }
    }
  }
  return {
    luminance: lum.map((v, k) => v / Math.max(1, cnt[k]!)),
    red: red.map((v, k) => v / Math.max(1, cnt[k]!)),
  };
}

/** Times (s) of luminance "changes": monotonic swings between extremes of >= 10 %, darker < 0.80. */
export function luminanceChanges(series: number[], fps: number, minDelta = 0.1, darkMax = 0.8): number[] {
  const changes: number[] = [];
  if (series.length < 2) return changes;
  let anchor = series[0]!; // value at the last extreme
  let dir = 0; // direction of the current swing (+1 / -1), 0 before the first move
  const close = (end: number, at: number): void => {
    if (Math.abs(end - anchor) >= minDelta && Math.min(end, anchor) < darkMax) changes.push(at / fps);
    anchor = end;
  };
  let extreme = 0; // index where the current swing last moved (its end, timestamped there)
  for (let i = 1; i < series.length; i++) {
    const step = Math.sign(series[i]! - series[i - 1]!);
    if (step === 0) continue; // plateau: the swing goes on
    if (dir !== 0 && step !== dir) close(series[extreme]!, extreme); // reversal: the swing ended
    dir = step;
    extreme = i;
  }
  close(series[extreme]!, extreme);
  return changes;
}

/** Times of red transitions: the red share crossing 20 % of the region in either direction. */
export function redChanges(series: number[], fps: number, threshold = 0.2): number[] {
  const out: number[] = [];
  for (let i = 1; i < series.length; i++) {
    if (series[i - 1]! >= threshold !== series[i]! >= threshold) out.push(i / fps);
  }
  return out;
}

/** Most flashes (pairs of changes) in any 1 s window. */
export function maxFlashesPerSecond(changes: number[]): number {
  let best = 0;
  let a = 0;
  for (let b = 0; b < changes.length; b++) {
    while (changes[b]! - changes[a]! >= 1) a++;
    best = Math.max(best, Math.floor((b - a + 1) / 2));
  }
  return best;
}

export interface FlashReport {
  pass: boolean;
  frames: number;
  fps: number;
  /** Worst general flashes per second over all regions. */
  generalPerSecond: number;
  redPerSecond: number;
  /** Region index of the worst result (0 = whole frame). */
  worstRegion: number;
  /** Largest frame-to-frame change of whole-frame luminance. */
  maxStep: number;
}

export function flashReport(frames: FrameLight[], fps: number, limit = 3): FlashReport {
  let general = 0;
  let red = 0;
  let worst = 0;
  for (let k = 0; k < REGIONS; k++) {
    const g = maxFlashesPerSecond(
      luminanceChanges(
        frames.map((f) => f.luminance[k]!),
        fps,
      ),
    );
    const r = maxFlashesPerSecond(
      redChanges(
        frames.map((f) => f.red[k]!),
        fps,
      ),
    );
    if (g > general || r > red) worst = k;
    general = Math.max(general, g);
    red = Math.max(red, r);
  }
  let maxStep = 0;
  for (let i = 1; i < frames.length; i++)
    maxStep = Math.max(maxStep, Math.abs(frames[i]!.luminance[0]! - frames[i - 1]!.luminance[0]!));
  return {
    pass: general <= limit && red <= limit,
    frames: frames.length,
    fps,
    generalPerSecond: general,
    redPerSecond: red,
    worstRegion: worst,
    maxStep,
  };
}
