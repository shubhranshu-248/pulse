/** Command-line X-RAY options passed from main to the renderer (Card 13 captures). */
export interface XrayArgs {
  file?: { name: string; bytes: Uint8Array };
  /** Start playback this many seconds into the song. */
  seek?: number;
  /** Play silently (still analysed). */
  mute?: boolean;
}

/** Permissions the app may grant: microphone / system audio capture and fullscreen. Everything else is denied (P8). */
export const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set(['media', 'display-capture', 'fullscreen']);

/** Parse `--xray-seek` safely: a finite, non-negative number of seconds or undefined. */
export function parseSeek(v: string | undefined): number | undefined {
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}
