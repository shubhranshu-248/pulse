/**
 * Clocks (Section 10). Studio is deterministic: frame n of a render at `fps` is t = n / fps, and
 * temporal supersampling spreads sub-frame samples across the shutter interval around it.
 * Live uses the audio clock (heard time), which the host supplies.
 */
export function frameTime(n: number, fps: number): number {
  if (!(fps > 0)) throw new RangeError('fps must be positive');
  return n / fps;
}

/**
 * Sub-frame sample times for frame n: `samples` evenly spaced over `shutter` (0-1 of a frame)
 * centred on t = n / fps. shutter 0.5 = a 180-degree film shutter.
 */
export function subframeTimes(n: number, fps: number, samples: number, shutter = 0.5): number[] {
  if (samples < 1 || !Number.isInteger(samples)) throw new RangeError('samples must be a positive integer');
  const t = frameTime(n, fps);
  if (samples === 1) return [t];
  return Array.from({ length: samples }, (_, i) => t + ((i + 0.5) / samples - 0.5) * (shutter / fps));
}

/** Number of fixed simulation steps (stepHz) needed to go from tPrev to t, capped for Live hitches. */
export function fixedSteps(tPrev: number, t: number, stepHz = 60, maxSteps = 4): number {
  if (!(t > tPrev)) return 0;
  return Math.min(maxSteps, Math.max(1, Math.round((t - tPrev) * stepHz)));
}

/**
 * Fixed simulation steps whose tick (k / stepHz) falls in (tPrev, t]. Unlike `fixedSteps` this can be
 * 0, so Studio sub-frames inside one 60 Hz tick do not advance the simulation, and a 240 Hz display
 * steps once every 4 frames instead of 4x too fast. Capped for Live hitches.
 */
export function ticksBetween(tPrev: number, t: number, stepHz = 60, maxSteps = 4): number {
  if (!(t > tPrev)) return 0;
  const k = (x: number) => Math.floor(x * stepHz + 1e-6);
  return Math.min(maxSteps, k(t) - k(tPrev));
}
