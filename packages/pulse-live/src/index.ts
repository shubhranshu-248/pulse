/** pulse-live - stage mode, latency calibration, remote, crowd sync, game, haptics, lights, coach. */
export const LIVE_VERSION = '0.1.0';
/** Build order (CLAUDE.md 8.4). Only stage mode is v1; the rest are v1.x (P9-P11). */
export const LIVE_MODES = [
  'stage',
  'remote',
  'crowd-sync',
  'rhythm-game',
  'haptics',
  'lights',
  'coach',
] as const;
export type LiveMode = (typeof LIVE_MODES)[number];
