/**
 * Accent colour rule - CLAUDE.md 7.1 + ADR-007.
 * Hue = the key's position on the circle of fifths x 30 deg (C = 0, G = 30, ...).
 * Minor keys take their relative major's position. Saturation follows energy, lightness follows
 * brightness, both clamped so every accent stays tasteful.
 */
export const CIRCLE_OF_FIFTHS = ['C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'A#', 'F'] as const;
export type MajorKey = (typeof CIRCLE_OF_FIFTHS)[number];
export type Mode = 'major' | 'minor';

const PITCH_CLASS: Readonly<Record<string, number>> = {
  C: 0,
  'B#': 0,
  'C#': 1,
  Db: 1,
  D: 2,
  'D#': 3,
  Eb: 3,
  E: 4,
  Fb: 4,
  F: 5,
  'E#': 5,
  'F#': 6,
  Gb: 6,
  G: 7,
  'G#': 8,
  Ab: 8,
  A: 9,
  'A#': 10,
  Bb: 10,
  B: 11,
  Cb: 11,
};

export const SATURATION = { min: 32, max: 68 } as const;
export const LIGHTNESS = { min: 54, max: 72 } as const;

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/** Pitch class (0-11) of a note name such as "C#", "Db" or "A". Throws on unknown names. */
export function pitchClass(note: string): number {
  const pc = PITCH_CLASS[note];
  if (pc === undefined) throw new Error(`Unknown note name: ${note}`);
  return pc;
}

/** Position 0-11 on the circle of fifths. Minor keys use their relative major (3 semitones up). */
export function fifthsPosition(tonic: string, mode: Mode): number {
  const majorPc = (pitchClass(tonic) + (mode === 'minor' ? 3 : 0)) % 12;
  return (majorPc * 7) % 12; // walking up in fifths: 7 semitones per step
}

export interface Accent {
  readonly hue: number;
  readonly saturation: number;
  readonly lightness: number;
  readonly css: string;
}

/** The accent for a song: key + mood (energy and brightness, each 0-1). */
export function accentFor(tonic: string, mode: Mode, energy: number, brightness: number): Accent {
  const hue = fifthsPosition(tonic, mode) * 30;
  const saturation = Math.round(SATURATION.min + (SATURATION.max - SATURATION.min) * clamp01(energy));
  const lightness = Math.round(LIGHTNESS.min + (LIGHTNESS.max - LIGHTNESS.min) * clamp01(brightness));
  return { hue, saturation, lightness, css: `hsl(${hue} ${saturation}% ${lightness}%)` };
}

/** App chrome accent when no song is loaded (tokens.json accent.appDefault). */
export const APP_DEFAULT_ACCENT: Accent = {
  hue: 180,
  saturation: 40,
  lightness: 62,
  css: 'hsl(180 40% 62%)',
};
