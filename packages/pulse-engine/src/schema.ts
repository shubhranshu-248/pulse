import { z } from 'zod';
import { PITCH_CLASSES } from './key';

/** song.analysis.json (CLAUDE.md Section 9). Bump on any breaking change. */
export const ANALYSIS_SCHEMA_VERSION = 1;

const time = z.number().finite().nonnegative();
const unit = z.number().min(0).max(1);

export const SongAnalysisSchema = z.object({
  schemaVersion: z.literal(ANALYSIS_SCHEMA_VERSION),
  engineVersion: z.string(),
  sampleRate: z.number().positive(),
  durationSec: time,
  /** Analysis hop in samples (512); frame n is stamped n * hop / sampleRate (+ onset bias). */
  hop: z.number().int().positive(),
  /** sampleRate / hop - frames per second of the per-frame arrays. */
  frameRate: z.number().positive(),
  bpm: z.number().nonnegative(),
  bpmConfidence: unit,
  key: z.enum(PITCH_CLASSES),
  mode: z.enum(['major', 'minor']),
  keyConfidence: unit,
  beats: z.array(time),
  beatConfidence: z.array(unit),
  downbeats: z.array(time),
  onsets: z.object({ all: z.array(time), kick: z.array(time), snare: z.array(time), hat: z.array(time) }),
  /** Per-frame smoothed loudness 0-1. */
  energy: z.array(unit),
  /** Per-frame smoothed brightness 0-1 (log centroid). */
  centroid: z.array(unit),
  /** Per-frame 64 log bands, uint8 (0-255 = 0-1), base64, row-major frames x 64. */
  bands64Hop: z.string(),
  /** Per-frame 12-bin chroma, uint8, base64, row-major frames x 12. */
  chroma12Hop: z.string(),
  sections: z.array(z.object({ start: time, end: time, label: z.string(), energy: unit })),
  drops: z.array(time),
});

export type SongAnalysis = z.infer<typeof SongAnalysisSchema>;

/** Validate untrusted JSON (a file from disk) - throws a readable error. */
export function parseSongAnalysis(json: unknown): SongAnalysis {
  const r = SongAnalysisSchema.safeParse(json);
  if (!r.success) throw new Error(`song.analysis.json is invalid: ${z.prettifyError(r.error)}`);
  return r.data;
}

/** Pack 0-1 rows into a base64 uint8 matrix. */
export function packRows(rows: ArrayLike<ArrayLike<number>>, width: number): string {
  const bytes = new Uint8Array(rows.length * width);
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!;
    for (let c = 0; c < width; c++)
      bytes[r * width + c] = Math.round(Math.max(0, Math.min(1, row[c] ?? 0)) * 255);
  }
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(s);
}

/** Unpack a base64 uint8 matrix back into Float32 rows of `width`. */
export function unpackRows(b64: string, width: number): Float32Array[] {
  const s = atob(b64);
  const rows: Float32Array[] = [];
  for (let r = 0; r * width < s.length; r++) {
    const row = new Float32Array(width);
    for (let c = 0; c < width; c++) row[c] = s.charCodeAt(r * width + c) / 255;
    rows.push(row);
  }
  return rows;
}
