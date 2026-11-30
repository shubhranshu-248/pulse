import type { SongAnalysis } from '@pulse/engine';

/** What the golden set pins (a subset of song.analysis.json - small, readable diffs). */
export interface GoldenRecord {
  id: string;
  engineVersion: string;
  bpm: number;
  key: string;
  beats: number[];
  downbeats: number[];
  drops: number[];
  sections: { start: number; label: string }[];
}

/** R18: no beat may move more than 10 ms. */
export const BEAT_TOLERANCE_SEC = 0.01;

export function toRecord(id: string, a: SongAnalysis): GoldenRecord {
  return {
    id,
    engineVersion: a.engineVersion,
    bpm: a.bpm,
    key: `${a.key} ${a.mode}`,
    beats: a.beats,
    downbeats: a.downbeats,
    drops: a.drops,
    sections: a.sections.map((s) => ({ start: s.start, label: s.label })),
  };
}

/** Differences between an expected record and a fresh one; empty = pass. */
export function compareRecords(expected: GoldenRecord, actual: GoldenRecord): string[] {
  const out: string[] = [];
  const times = (name: string, e: number[], a: number[], tol: number): void => {
    if (e.length !== a.length) {
      out.push(`${name}: count ${e.length} -> ${a.length}`);
      return;
    }
    let worst = 0;
    let at = -1;
    e.forEach((t, i) => {
      const d = Math.abs(t - a[i]!);
      if (d > worst) {
        worst = d;
        at = i;
      }
    });
    if (worst > tol) out.push(`${name}[${at}] moved ${(worst * 1000).toFixed(1)} ms (${e[at]} -> ${a[at]})`);
  };
  times('beats', expected.beats, actual.beats, BEAT_TOLERANCE_SEC);
  times('downbeats', expected.downbeats, actual.downbeats, BEAT_TOLERANCE_SEC);
  times('drops', expected.drops, actual.drops, 0.05);
  if (Math.abs(expected.bpm - actual.bpm) > 0.5) out.push(`bpm ${expected.bpm} -> ${actual.bpm}`);
  if (expected.key !== actual.key) out.push(`key ${expected.key} -> ${actual.key}`);
  const sl = (s: GoldenRecord['sections']) => s.map((x) => x.label).join('');
  if (sl(expected.sections) !== sl(actual.sections))
    out.push(`sections ${sl(expected.sections)} -> ${sl(actual.sections)}`);
  else
    times(
      'sections',
      expected.sections.map((s) => s.start),
      actual.sections.map((s) => s.start),
      0.5,
    );
  return out;
}
