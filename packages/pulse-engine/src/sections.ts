import { cosine } from './downbeats';
import { mean } from './dsp/stats';

export interface Section {
  start: number;
  end: number;
  /** 'A', 'B', 'C' ... - sections that sound alike share a letter. */
  label: string;
  /** Mean loudness 0-1. */
  energy: number;
}

export interface Unit {
  start: number;
  end: number;
  /** Feature vector (any length, same for every unit). */
  features: number[];
  energy: number;
}

/** Normalise each dimension across units (z-score), then each vector to unit length. */
function standardise(units: Unit[]): number[][] {
  const d = units[0]?.features.length ?? 0;
  const mu = new Array<number>(d).fill(0);
  const sd = new Array<number>(d).fill(0);
  for (const u of units) u.features.forEach((v, i) => (mu[i] = mu[i]! + v / units.length));
  for (const u of units) u.features.forEach((v, i) => (sd[i] = sd[i]! + (v - mu[i]!) ** 2 / units.length));
  return units.map((u) => u.features.map((v, i) => (v - mu[i]!) / (Math.sqrt(sd[i]!) + 1e-6)));
}

/** Foote novelty: checkerboard kernel (Gaussian taper) slid along the self-similarity diagonal. */
export function footeNovelty(vectors: number[][], half: number): Float64Array {
  const n = vectors.length;
  const nov = new Float64Array(n);
  const sim = (i: number, j: number): number => cosine(vectors[i]!, vectors[j]!);
  const sigma = half / 2;
  for (let c = 0; c < n; c++) {
    let s = 0;
    let wsum = 0;
    for (let i = -half; i < half; i++) {
      const a = c + i;
      if (a < 0 || a >= n) continue;
      for (let j = -half; j < half; j++) {
        const b = c + j;
        if (b < 0 || b >= n) continue;
        const sign = i < 0 === j < 0 ? 1 : -1;
        const w = Math.exp(-((i + 0.5) ** 2 + (j + 0.5) ** 2) / (2 * sigma * sigma));
        s += sign * w * sim(a, b);
        wsum += w;
      }
    }
    nov[c] = wsum > 0 ? Math.max(0, s / wsum) : 0;
  }
  return nov;
}

export interface SectionOptions {
  /** Kernel half-width in units (16 beats = 4 bars). */
  half?: number;
  /** Minimum section length, seconds. */
  minSec?: number;
  /** Downbeat times to snap boundaries to (optional). */
  downbeats?: number[];
  durationSec: number;
}

/** Sections from beat-synchronous (or fixed-block) units. Always covers [0, duration]. */
export function findSections(units: Unit[], o: SectionOptions): Section[] {
  const dur = o.durationSec;
  if (units.length < 8) return [{ start: 0, end: dur, label: 'A', energy: mean(units.map((u) => u.energy)) }];
  const half = o.half ?? 16;
  const minSec = o.minSec ?? 8;
  const vecs = standardise(units);
  const nov = footeNovelty(vecs, half);
  const m = mean(nov);
  let sd = 0;
  for (const v of nov) sd += (v - m) ** 2;
  sd = Math.sqrt(sd / nov.length);
  const thr = m + 0.5 * sd;
  const peaks: { i: number; v: number }[] = [];
  for (let i = 1; i < nov.length - 1; i++) {
    if (nov[i]! > thr && nov[i]! >= nov[i - 1]! && nov[i]! > nov[i + 1]!) peaks.push({ i, v: nov[i]! });
  }
  // Strongest first; keep peaks at least minSec apart and away from both ends.
  peaks.sort((a, b) => b.v - a.v);
  const bounds: number[] = [];
  for (const p of peaks) {
    let t = units[p.i]!.start;
    if (o.downbeats && o.downbeats.length > 0) {
      const near = o.downbeats.reduce((b, d) => (Math.abs(d - t) < Math.abs(b - t) ? d : b));
      if (Math.abs(near - t) < 2) t = near;
    }
    if (t < minSec / 2 || dur - t < minSec / 2) continue;
    if (bounds.every((b) => Math.abs(b - t) >= minSec)) bounds.push(t);
  }
  bounds.sort((a, b) => a - b);
  const edges = [0, ...bounds, dur];
  const sections: Section[] = [];
  const reps: { label: string; vec: number[] }[] = [];
  for (let s = 0; s < edges.length - 1; s++) {
    const a = edges[s]!;
    const b = edges[s + 1]!;
    const idx = units.map((u, i) => (u.start >= a - 1e-6 && u.start < b ? i : -1)).filter((i) => i >= 0);
    const d = vecs[0]!.length;
    const vec = new Array<number>(d).fill(0);
    for (const i of idx) vecs[i]!.forEach((v, k) => (vec[k] = vec[k]! + v));
    let label = '';
    for (const r of reps) if (cosine(r.vec, vec) >= 0.85) label = r.label;
    if (!label) {
      label = String.fromCharCode(65 + Math.min(25, reps.length));
      reps.push({ label, vec });
    }
    sections.push({ start: a, end: b, label, energy: mean(idx.map((i) => units[i]!.energy)) });
  }
  return sections;
}

export interface DropOptions {
  fps: number;
  /** Candidate times (downbeats, or a 1 s grid when there are no beats). */
  candidates: number[];
  /** Minimum time between drops, seconds. */
  minGapSec?: number;
}

/**
 * Drops (8.1): a jump in loudness + low end right after a build or a breakdown. `drive` is a
 * per-frame 0-1 signal (loudness blended with sub-150 Hz energy).
 */
export function findDrops(drive: ArrayLike<number>, o: DropOptions): number[] {
  const n = drive.length;
  if (n === 0) return [];
  const at = (t: number): number => Math.max(0, Math.min(n, Math.round(t * o.fps)));
  const meanOver = (a: number, b: number): number => mean(drive, at(a), Math.max(at(a) + 1, at(b)));
  const sorted = Array.from(drive).sort((a, b) => a - b);
  const peak = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
  const scored: { t: number; jump: number }[] = [];
  for (const t of o.candidates) {
    if (t < 4 || t > n / o.fps - 4) continue;
    const after = meanOver(t + 0.1, t + 4);
    const before = meanOver(t - 2, t - 0.05);
    const jump = after - before;
    if (jump >= 0.15 && after >= 0.85 * peak) scored.push({ t, jump });
  }
  scored.sort((a, b) => b.jump - a.jump);
  const gap = o.minGapSec ?? 20;
  const drops: number[] = [];
  for (const s of scored) if (drops.every((d) => Math.abs(d - s.t) >= gap)) drops.push(s.t);
  return drops.sort((a, b) => a - b);
}
