/** HSL (deg, %, %) -> linear-ish 0-1 sRGB triplet for shader uniforms. */
export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const S = s / 100,
    L = l / 100,
    k = (n: number): number => (n + h / 30) % 12,
    a = S * Math.min(L, 1 - L);
  const f = (n: number): number => L - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4)];
}
