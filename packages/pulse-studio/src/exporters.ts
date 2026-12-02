import type { AnalysisLike } from './director';
import { mainDrop } from './director';
import type { LedgerEntry } from './ledger';
import { clamp, timestamp } from './platform';

// ---- Short (8.3: 2160x3840, <= 60 s around the drop) -------------------------------------------

export const SHORT_SIZE = { width: 2160, height: 3840 } as const;
export const SHORT_MAX_SEC = 58;
export const SHORT_PREROLL_SEC = 6;
export const SHORT_FADE_IN_SEC = 0.5;
export const SHORT_FADE_OUT_SEC = 1.5;

export interface Window {
  start: number;
  end: number;
  /** Why this window (the drop, or the loudest stretch). */
  reason: 'drop' | 'loudest' | 'whole';
}

/** Nearest time in `grid` to t, within maxShift; otherwise t. */
function snap(t: number, grid: readonly number[], maxShift: number): number {
  let best = t;
  let d = maxShift;
  for (const g of grid) {
    const e = Math.abs(g - t);
    if (e <= d) {
      d = e;
      best = g;
    }
  }
  return best;
}

/** The Short's window: the drop ~40 % in, snapped to downbeats; no drop -> the loudest stretch. */
export function shortWindow(a: AnalysisLike, maxSec = SHORT_MAX_SEC): Window {
  const dur = a.durationSec;
  if (dur <= maxSec) return { start: 0, end: dur, reason: 'whole' };
  const grid = a.downbeats.length ? a.downbeats : a.beats;
  const len = Math.min(maxSec, 45 + Math.min(13, dur / 20));
  const drop = mainDrop(a);
  let start: number;
  let reason: Window['reason'];
  if (drop !== null) {
    start = drop - 0.4 * len;
    reason = 'drop';
  } else {
    // Loudest stretch of `len` seconds (sliding mean of energy).
    const fr = a.frameRate;
    const n = Math.max(1, Math.floor(len * fr));
    let sum = 0;
    let best = 0;
    let bestI = 0;
    for (let i = 0; i < a.energy.length; i++) {
      sum += a.energy[i] ?? 0;
      if (i >= n) sum -= a.energy[i - n] ?? 0;
      if (i >= n - 1 && sum > best) {
        best = sum;
        bestI = i - n + 1;
      }
    }
    start = bestI / fr;
    reason = 'loudest';
  }
  start = clamp(start, 0, dur - len);
  start = snap(start, grid, 2);
  let end = snap(start + len, grid, 2);
  if (end - start > maxSec) end = start + maxSec;
  if (end > dur) end = dur;
  start = Math.max(0, start);
  return { start: round3(start), end: round3(end), reason };
}

const round3 = (x: number): number => Math.round(x * 1000) / 1000;

// ---- Thumbnail (7.6: 1280x720 full-bleed peak frame, no text) ----------------------------------

export const THUMB_SIZE = { width: 1280, height: 720 } as const;

/** The peak-intensity moment: inside the drop's first 8 s if there is one, never the first/last 10 %. */
export function thumbnailTime(a: AnalysisLike): number {
  const fr = a.frameRate;
  const e = a.energy;
  const w = Math.max(1, Math.round(fr)); // 1 s smoothing
  const dur = a.durationSec;
  const drop = mainDrop(a);
  let lo = 0.1 * dur;
  let hi = 0.9 * dur;
  if (drop !== null && drop + 1 > lo && drop + 1 < hi) {
    lo = drop + 1;
    hi = Math.min(hi, drop + 8);
  }
  const i0 = Math.max(0, Math.floor(lo * fr));
  const i1 = Math.min(e.length - 1, Math.floor(hi * fr));
  let bestI = i0;
  let best = -1;
  let sum = 0;
  for (let i = i0; i <= i1; i++) {
    sum += e[i] ?? 0;
    if (i - i0 >= w) sum -= e[i - w] ?? 0;
    if (sum > best) {
      best = sum;
      bestI = i - Math.floor(Math.min(w, i - i0 + 1) / 2);
    }
  }
  return round3(clamp(bestI / fr, 0, Math.max(0, dur - 0.1)));
}

/** FFmpeg args: one still from the master at t -> 1280x720 JPEG (quality 2, 4:4:4, dithered). */
export function thumbnailArgs(master: string, t: number, out: string, quality = 2): string[] {
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-ss',
    t.toFixed(3),
    '-i',
    master,
    '-frames:v',
    '1',
    '-vf',
    `scale=${THUMB_SIZE.width}:${THUMB_SIZE.height}:flags=lanczos+accurate_rnd+full_chroma_int:sws_dither=ed,format=yuvj444p`,
    '-q:v',
    String(quality),
    out,
  ];
}

// ---- Chapters + description (8.3, 15) -----------------------------------------------------------

export interface Chapter {
  start: number;
  title: string;
}

/** YouTube chapter rules: first at 0:00, at least 3, each at least 10 s. */
export const MIN_CHAPTER_SEC = 10;

/** Chapters from sections: short sections merge into the previous one; names from the music's shape. */
export function chapters(a: AnalysisLike): Chapter[] {
  const secs = a.sections.length ? a.sections : [{ start: 0, end: a.durationSec, label: 'A', energy: 0.5 }];
  const merged: { start: number; end: number; energy: number }[] = [];
  for (const s of secs) {
    const last = merged[merged.length - 1];
    if (last && (s.end - s.start < MIN_CHAPTER_SEC || last.end - last.start < MIN_CHAPTER_SEC)) {
      const la = last.end - last.start;
      const lb = s.end - s.start;
      last.energy = (last.energy * la + s.energy * lb) / Math.max(1e-6, la + lb);
      last.end = s.end;
    } else merged.push({ start: s.start, end: s.end, energy: s.energy });
  }
  // The tail may still be short: fold it into the one before.
  for (;;) {
    const tail = merged[merged.length - 1];
    const before = merged[merged.length - 2];
    if (!tail || !before || tail.end - tail.start >= MIN_CHAPTER_SEC) break;
    merged.pop();
    before.end = tail.end;
  }
  const head = merged[0];
  if (merged.length < 3 || !head) return [];
  head.start = 0;
  const drop = mainDrop(a);
  const dropIdx = drop === null ? -1 : merged.findIndex((s) => drop >= s.start - 0.5 && drop < s.end);
  const maxE = Math.max(...merged.map((s) => s.energy));
  const used = new Map<string, number>();
  return merged.map((s, i) => {
    let name: string;
    if (i === 0) name = 'intro';
    else if (i === merged.length - 1) name = 'outro';
    else if (i === dropIdx) name = 'drop';
    else if (dropIdx >= 0 && i === dropIdx - 1) name = 'build';
    else if (dropIdx >= 0 && i > dropIdx && s.energy < 0.8 * maxE) name = 'breakdown';
    else name = s.energy >= 0.85 * maxE ? 'peak' : 'groove';
    const n = (used.get(name) ?? 0) + 1;
    used.set(name, n);
    return { start: Math.floor(s.start), title: n > 1 ? `${name} ${toRoman(n)}` : name };
  });
}

function toRoman(n: number): string {
  return ['', 'i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x'][n] ?? String(n);
}

export function chapterLines(ch: readonly Chapter[]): string[] {
  return ch.map((c) => `${timestamp(c.start)} ${c.title}`);
}

export const PULSE_REPO_URL = 'https://github.com/shubhranshu-248/pulse';

export interface DescriptionInput {
  /** One entry per track in order (one for a song, 10-15 for a mix). */
  tracks: { entry: LedgerEntry; start?: number }[];
  chapters?: Chapter[];
  kind: 'main' | 'short' | 'mix';
}

/** The upload description: credits copied verbatim from the ledger, chapters, the channel line. */
export function description(d: DescriptionInput): string {
  const first = d.tracks[0]?.entry;
  if (!first) throw new Error('no tracks');
  const out: string[] = [];
  if (d.kind === 'mix') out.push('a one-hour mix, made visible.');
  else out.push(`${first.title} - ${first.artist}, made visible.`);
  out.push('');
  if (d.kind === 'mix') {
    out.push('tracklist');
    for (const t of d.tracks) out.push(`${timestamp(t.start ?? 0)} ${t.entry.artist} - ${t.entry.title}`);
    out.push('');
  } else if (d.chapters && d.chapters.length >= 3) {
    out.push(...chapterLines(d.chapters));
    out.push('');
  }
  out.push('music');
  for (const t of d.tracks) {
    const e = t.entry;
    if (e.attribution.trim()) out.push(e.attribution.trim());
    else out.push(`${e.artist} - ${e.title} (${e.source})`);
    if (d.tracks.length > 1) out.push('');
  }
  if (d.tracks.length === 1) out.push('');
  out.push('visuals: PULSE, an open-source music visualiser that listens for the beat.');
  out.push(PULSE_REPO_URL);
  out.push('');
  out.push('visible sound - music, made visible');
  return (
    out
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trimEnd() + '\n'
  );
}
