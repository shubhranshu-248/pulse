import { flashReport, REGIONS, type FlashReport, type FrameLight } from '@pulse/render';

/** A saved report (desktop --scene-test, later Studio renders) with a whole-frame luminance series. */
export interface LuminanceReport {
  fps: number;
  luminance: number[];
}

/** Re-run the general-flash check on a report's whole-frame luminance series (R12 gate in CI / P4). */
export function checkReport(r: LuminanceReport): FlashReport {
  if (!(r.fps > 0) || !Array.isArray(r.luminance)) throw new Error('report needs fps and a luminance array');
  const frames: FrameLight[] = r.luminance.map((l) => ({
    luminance: new Array<number>(REGIONS).fill(l),
    red: new Array<number>(REGIONS).fill(0),
  }));
  return flashReport(frames, r.fps);
}
