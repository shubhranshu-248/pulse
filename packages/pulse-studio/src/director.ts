import { clamp, prng, seedFrom } from './platform';

/**
 * Art director (8.3, ADR-013): from the song's analysis it proposes 3 treatments - scene family
 * from the mood, intensity per section with smooth ramps, ONE drop moment, outro fade, a seed -
 * and the owner curates one. Pure and deterministic: same analysis + song hash = same proposals.
 */

/** The fields of song.analysis.json the director reads (SongAnalysis satisfies this). */
export interface AnalysisLike {
  durationSec: number;
  frameRate: number;
  bpm: number;
  bpmConfidence: number;
  beatConfidence: number[];
  beats: number[];
  downbeats: number[];
  energy: number[];
  centroid: number[];
  sections: { start: number; end: number; label: string; energy: number }[];
  drops: number[];
}

/** Channel scenes (never X-RAY - 8.2). P6 adds ORBIT, HORIZON, FIELD, PRISM. */
export const CHANNEL_SCENES = ['COLUMNS', 'DRIFT', 'ORBIT', 'HORIZON', 'FIELD', 'PRISM'] as const;
export type ChannelScene = (typeof CHANNEL_SCENES)[number];
/** Scene families: rhythmic scenes want a confident beat grid; ambient scenes are energy-driven. */
export const RHYTHMIC: readonly ChannelScene[] = ['COLUMNS', 'ORBIT', 'PRISM'];
export const AMBIENT: readonly ChannelScene[] = ['DRIFT', 'FIELD', 'HORIZON'];

export const PROFILES = { steady: 0.8, restrained: 0.68, bold: 0.88 } as const;
export type Profile = keyof typeof PROFILES;

export interface IntensitySpan {
  start: number;
  end: number;
  level: number;
}

export interface Treatment {
  id: 'A' | 'B' | 'C';
  scene: ChannelScene;
  seed: number;
  profile: Profile;
  /** Intensity per section (0-1); ramps of RAMP_SEC are applied between spans. */
  spans: IntensitySpan[];
  /** The one big moment (seconds) or null when the song has no drop. */
  dropAt: number | null;
  /** The outro fades to the base colour over this many seconds (7.5). */
  fadeOutSec: number;
  rationale: string;
}

export interface Mood {
  rhythmic: boolean;
  ambient: boolean;
  beatConfidence: number;
  energyMean: number;
  energySpread: number;
  brightness: number;
}

export interface DirectorOptions {
  /** sha256 of the song file - the seed source. */
  songHash: string;
  /** Scenes the owner has approved for the channel (COLUMNS only after its look approval). */
  scenes: readonly ChannelScene[];
  /** Scenes of the most recent videos, newest first (variety - reused-content risk). */
  recent?: readonly string[];
}

export const RAMP_SEC = 2;
export const OUTRO_FADE_SEC = 2;

const mean = (a: ArrayLike<number>): number => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] ?? 0;
  return a.length ? s / a.length : 0;
};
function quantile(a: ArrayLike<number>, q: number): number {
  if (!a.length) return 0;
  const s = Array.from(a).sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))] ?? 0;
}

export function mood(a: AnalysisLike): Mood {
  const beatConfidence = a.beatConfidence.length ? mean(a.beatConfidence) : a.bpmConfidence;
  const energyMean = mean(a.energy);
  const energySpread = quantile(a.energy, 0.9) - quantile(a.energy, 0.1);
  const rhythmic = a.bpmConfidence >= 0.5 && beatConfidence >= 0.45 && a.bpm >= 60;
  const ambient = !rhythmic || energyMean < 0.22;
  return { rhythmic, ambient, beatConfidence, energyMean, energySpread, brightness: mean(a.centroid) };
}

/** The drop that carries the big moment: the one with the loudest 4 s after it. */
export function mainDrop(a: AnalysisLike): number | null {
  let best: number | null = null;
  let bestE = -1;
  for (const d of a.drops) {
    if (d < 0 || d >= a.durationSec) continue;
    const i0 = Math.floor(d * a.frameRate);
    const i1 = Math.min(a.energy.length, Math.floor((d + 4) * a.frameRate));
    const e = i1 > i0 ? mean(a.energy.slice(i0, i1)) : 0;
    if (e > bestE) {
      bestE = e;
      best = d;
    }
  }
  return best;
}

/** Intensity per section: louder sections a little higher; the drop section is the single maximum. */
export function sectionSpans(a: AnalysisLike, base: number, dropAt: number | null): IntensitySpan[] {
  const secs = a.sections.length
    ? a.sections
    : [{ start: 0, end: a.durationSec, label: 'A', energy: mean(a.energy) }];
  const es = secs.map((s) => s.energy);
  const lo = Math.min(...es);
  const hi = Math.max(...es);
  const top = clamp(base + 0.12, 0, 1);
  const dropIdx = dropAt === null ? -1 : secs.findIndex((s) => dropAt >= s.start && dropAt < s.end);
  return secs.map((s, i) => {
    const rel = hi > lo ? (s.energy - lo) / (hi - lo) : 0.5;
    let level = base * (0.85 + 0.2 * rel);
    if (i === dropIdx) level = top;
    else if (dropIdx >= 0) level = Math.min(level, top - 0.06);
    return { start: s.start, end: s.end, level: Math.round(clamp(level, 0.3, 1) * 1000) / 1000 };
  });
}

const smooth = (x: number): number => {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
};

/** Intensity at time t: span levels joined by RAMP_SEC smoothstep ramps centred on each boundary. */
export function intensityAt(spans: readonly IntensitySpan[], t: number): number {
  if (!spans.length) return PROFILES.steady;
  let i = spans.findIndex((s) => t < s.end);
  if (i < 0) i = spans.length - 1;
  const cur = spans[i];
  if (!cur) return PROFILES.steady;
  const prev = spans[i - 1];
  const next = spans[i + 1];
  const h = RAMP_SEC / 2;
  if (prev && t < cur.start + h) {
    return prev.level + (cur.level - prev.level) * smooth((t - (cur.start - h)) / RAMP_SEC);
  }
  if (next && t > cur.end - h) {
    return cur.level + (next.level - cur.level) * smooth((t - (cur.end - h)) / RAMP_SEC);
  }
  return cur.level;
}

/** Three treatments for one song. */
export function propose(a: AnalysisLike, o: DirectorOptions): Treatment[] {
  const allowed = CHANNEL_SCENES.filter((s) => o.scenes.includes(s));
  if (!allowed.length) throw new Error('no approved channel scenes to propose');
  const m = mood(a);
  const fam = m.ambient ? AMBIENT : RHYTHMIC;
  const other = m.ambient ? RHYTHMIC : AMBIENT;
  const rand = prng(seedFrom(o.songHash, 11));
  const pick = (list: readonly ChannelScene[]): ChannelScene | null => {
    const c = list.filter((s) => allowed.includes(s));
    return c[Math.floor(rand() * c.length)] ?? null;
  };
  let first: ChannelScene = pick(fam) ?? pick(other) ?? allowed[0] ?? 'DRIFT';
  let second = pick(other) ?? first;
  // Variety: when the last two videos already used the first choice, lead with the other family
  // (only for songs that are not strongly one or the other).
  const recent = (o.recent ?? []).slice(0, 2);
  let rotated = false;
  if (
    recent.length === 2 &&
    recent.every((s) => s === first) &&
    second !== first &&
    m.beatConfidence < 0.75
  ) {
    [first, second] = [second, first];
    rotated = true;
  }
  const dropAt = mainDrop(a);
  const why = m.ambient
    ? `sparse or soft (beat confidence ${m.beatConfidence.toFixed(2)}, energy ${m.energyMean.toFixed(2)})`
    : `rhythmic (beat confidence ${m.beatConfidence.toFixed(2)}, ${Math.round(a.bpm)} BPM)`;
  const dropNote =
    dropAt === null
      ? 'no drop - energy-led, no big moment'
      : `drop at ${dropAt.toFixed(1)} s is the one big moment`;
  const make = (
    id: Treatment['id'],
    scene: ChannelScene,
    salt: number,
    profile: Profile,
    note: string,
  ): Treatment => ({
    id,
    scene,
    seed: seedFrom(o.songHash, salt) % 100_000,
    profile,
    spans: sectionSpans(a, PROFILES[profile], dropAt),
    dropAt,
    fadeOutSec: OUTRO_FADE_SEC,
    rationale: `${scene} ${profile}: ${note}; ${dropNote}.`,
  });
  const lead = rotated ? `rotated for variety (last two videos were ${recent[0]})` : `song reads as ${why}`;
  const bProfile: Profile = m.ambient ? 'restrained' : 'steady';
  const cProfile: Profile = m.energySpread > 0.35 ? 'bold' : 'restrained';
  const t = [
    make('A', first, 1, 'steady', lead),
    second !== first
      ? make('B', second, 2, bProfile, 'the other scene family, for contrast')
      : make('B', first, 2, 'restrained', 'same scene, calmer, new seed'),
    make(
      'C',
      first,
      3,
      cProfile === 'restrained' && second === first ? 'bold' : cProfile,
      'same scene, new seed, other intensity',
    ),
  ];
  return t;
}
