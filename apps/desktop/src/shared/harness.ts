/** Render-harness options passed from main to the renderer (Card 16 measurements). */
export interface HarnessArgs {
  mode: 'scene-test' | 'benchmark' | 'soak' | null;
  scene: string;
  tier: string;
  width: number;
  height: number;
  fps: number;
  seconds: number;
  from: number;
  stills: number[];
}

/** Parse "WxH" (e.g. 1920x1080); falls back on anything malformed. */
export function parseSize(v: string | undefined, fallback: [number, number]): [number, number] {
  const m = /^(\d{2,5})x(\d{2,5})$/.exec(v ?? '');
  return m ? [Number(m[1]), Number(m[2])] : fallback;
}

/** Parse "2,10.5,24" into seconds (PowerShell turns a comma list into one space-separated argument). */
export function parseList(v: string | undefined): number[] {
  return (v ?? '')
    .split(/[\s,;]+/)
    .map((s) => Number(s))
    .filter((n) => Number.isFinite(n) && n >= 0);
}

/** Only plain file names may be written into the harness output folder (no paths). */
export function safeName(name: string): string | null {
  return /^[\w.-]{1,120}$/.test(name) && !name.startsWith('.') ? name : null;
}

/** A display the projector output can go to (stage mode). */
export interface DisplayInfo {
  id: number;
  label: string;
  primary: boolean;
}
