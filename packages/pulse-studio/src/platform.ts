export type Platform = 'youtube' | 'shorts' | 'instagram';
export const OUTPUT_KINDS = ['main', 'short', 'thumbnail', 'description', 'mix'] as const;
export type OutputKind = (typeof OUTPUT_KINDS)[number];

/** Which ledger platform an output needs (Section 11): Shorts are their own platform flag. */
export function platformFor(kind: OutputKind): Platform {
  return kind === 'short' ? 'shorts' : 'youtube';
}

/** Shared helpers. */
export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** mulberry32 - small seeded PRNG (no Math.random anywhere in render decisions, Section 10). */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A stable 31-bit seed from a hex hash + salt. */
export function seedFrom(hex: string, salt = 0): number {
  const n = Number.parseInt(hex.slice(0, 8) || '0', 16) >>> 0;
  return ((n ^ Math.imul(salt + 1, 0x9e3779b1)) >>> 0) % 2_147_483_647;
}

/** "m:ss" or "h:mm:ss" (YouTube chapter format). */
export function timestamp(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}
