import { srgbDecode, hslToSrgb } from '@pulse/render';
import { APP_DEFAULT_ACCENT, accentFor, type Mode } from '@pulse/ui';

/**
 * Accent for a song in linear light: hue from the key (circle of fifths), saturation from energy,
 * lightness from brightness (7.1, ADR-007). Without a confident key: the app default accent.
 */
export function accentLinear(
  key: string | null,
  mode: Mode,
  energy: number,
  brightness: number,
): [number, number, number] {
  const a = key ? accentFor(key, mode, energy, brightness) : APP_DEFAULT_ACCENT;
  return hslToSrgb(a.hue, a.saturation, a.lightness).map(srgbDecode) as [number, number, number];
}
