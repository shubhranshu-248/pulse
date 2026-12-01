/**
 * Colour helpers shared by the post chain (CPU reference of the WGSL) and scenes.
 * AgX: Troy Sobotka's AgX with Benjamin Wrensch's polynomial fit (MIT), Rec.709 primaries.
 */
export type Vec3 = [number, number, number];

const AGX_IN = [
  [0.842479062253094, 0.0423282422610123, 0.0423756549057051],
  [0.0784335999999992, 0.878468636469772, 0.0784336],
  [0.0792237451477643, 0.0791661274605434, 0.879142973793104],
] as const; // columns
const AGX_OUT = [
  [1.19687900512017, -0.0528968517574562, -0.0529716355144438],
  [-0.0980208811401368, 1.15190312990417, -0.0980434501171241],
  [-0.0990297440797205, -0.0989611768448433, 1.15107367264116],
] as const; // columns
export const AGX_MIN_EV = -12.47393;
export const AGX_MAX_EV = 4.026069;

function mulCols(m: readonly (readonly number[])[], v: Vec3): Vec3 {
  const [c0, c1, c2] = m as [readonly number[], readonly number[], readonly number[]];
  return [
    c0[0]! * v[0] + c1[0]! * v[1] + c2[0]! * v[2],
    c0[1]! * v[0] + c1[1]! * v[1] + c2[1]! * v[2],
    c0[2]! * v[0] + c1[2]! * v[1] + c2[2]! * v[2],
  ];
}

function agxContrast(x: number): number {
  const x2 = x * x;
  const x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}

/** Scene-linear Rec.709 -> display-linear Rec.709 through AgX (base look). */
export function agx(c: Vec3): Vec3 {
  const v = mulCols(AGX_IN, c).map((x) => {
    const l = (Math.log2(Math.max(x, 1e-10)) - AGX_MIN_EV) / (AGX_MAX_EV - AGX_MIN_EV);
    return agxContrast(Math.min(1, Math.max(0, l)));
  }) as Vec3;
  return mulCols(AGX_OUT, v).map((x) => Math.max(0, x) ** 2.2) as Vec3;
}

export function srgbEncode(x: number): number {
  const c = Math.min(1, Math.max(0, x));
  return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
}

export function srgbDecode(x: number): number {
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
}

/** sRGB hex (#RRGGBB) -> display-encoded 0-1 triplet. */
export function hexToRgb(hex: string): Vec3 {
  const v = parseInt(hex.replace('#', ''), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

/** HSL (deg, %, %) -> display-encoded sRGB 0-1. */
export function hslToSrgb(h: number, s: number, l: number): Vec3 {
  const S = s / 100;
  const L = l / 100;
  const k = (n: number): number => (n + h / 30) % 12;
  const a = S * Math.min(L, 1 - L);
  const f = (n: number): number => L - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4)];
}

/** WCAG relative luminance of display-encoded sRGB. */
export function relativeLuminance(r: number, g: number, b: number): number {
  return 0.2126 * srgbDecode(r) + 0.7152 * srgbDecode(g) + 0.0722 * srgbDecode(b);
}

/** IEEE 754 half -> float (read-back of rgba16float targets). */
export function halfToFloat(h: number): number {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const f = h & 0x3ff;
  if (e === 0) return s * 2 ** -14 * (f / 1024);
  if (e === 31) return f ? NaN : s * Infinity;
  return s * 2 ** (e - 15) * (1 + f / 1024);
}
