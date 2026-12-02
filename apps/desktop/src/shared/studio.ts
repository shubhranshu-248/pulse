import type { EncodeJob, EncoderName } from '@pulse/studio';

/** Studio IPC payloads (main <-> renderer). */
export interface EncoderTest {
  encoder: EncoderName;
  ok: boolean;
  ms: number;
  error?: string;
}

export interface EncoderReport {
  tests: EncoderTest[];
  ffmpeg: string;
  version: string;
}

export interface PreparedSong {
  file: string;
  name: string;
  /** sha256 of the original file (the manifest's songHash). */
  hash: string;
  sampleRate: number;
  durationSec: number;
  channels: Float32Array[];
  decodeMs: number;
}

export interface StudioFinish {
  file: string;
  name: string;
  bytes: number;
  sha256: string;
  encodeSec: number;
}

export interface SyncCapture {
  samples: Float32Array;
  sampleRate: number;
  levels: number[];
}

/** Command-line Studio job (Card 19): --studio-render / --sync-test / --encoders. */
export interface StudioArgs {
  /** propose / batch (P5): read the queue.json at `queue`; the render folder is its folder. */
  mode: 'studio-render' | 'sync-test' | 'encoders' | 'propose' | 'batch';
  queue: string | null;
  song: string | null;
  scene: string;
  seed: number;
  width: number;
  height: number;
  fps: number;
  codec: 'hevc' | 'av1' | 'auto';
  supersamples: number;
  /** Render only the first N seconds (0 = the whole song). */
  seconds: number;
  /** --sync-test --from=<s>: test an excerpt starting at s (the Short's audio seek). */
  from: number;
}

/** Normalise sync-square levels to 0 (off) .. 1 (on) using robust low / high percentiles. */
export function normaliseLevels(levels: number[]): number[] {
  if (levels.length === 0) return [];
  const s = [...levels].sort((a, b) => a - b);
  const lo = s[Math.floor(s.length * 0.05)] ?? 0;
  const hi = s[Math.min(s.length - 1, Math.floor(s.length * 0.995))] ?? 1;
  const span = Math.max(1e-6, hi - lo);
  return levels.map((v) => Math.max(0, Math.min(1, (v - lo) / span)));
}

/** Banding probe times: the drop, mid-sections and the quiet start (where banding shows first). */
export function bandingTimes(
  durationSec: number,
  drops: number[],
  sections: { start: number; end: number }[],
): number[] {
  const t = new Set<number>();
  t.add(Math.min(2, durationSec / 4));
  for (const d of drops.slice(0, 2)) t.add(d + 0.5);
  for (const s of sections.slice(0, 4)) t.add((s.start + s.end) / 2);
  t.add(Math.max(0, durationSec - 2.5));
  return [...t]
    .filter((x) => x >= 0 && x < durationSec - 0.1)
    .sort((a, b) => a - b)
    .map((x) => Math.round(x * 100) / 100);
}

export type BeginJob = Omit<EncodeJob, 'out' | 'audio'> & {
  outName: string;
  audioName?: string;
  audio?: string | null;
};

/** The licence ledger as the main process read it (read-only; the renderer parses + checks it). */
export interface LedgerFile {
  path: string;
  json: string | null;
  error: string | null;
}

export interface FileInfo {
  name: string;
  bytes: number;
  sha256: string;
}

/** window.pulse.studio (preload bridge). */
export interface StudioApi {
  args(): Promise<StudioArgs | null>;
  encoders(force?: boolean): Promise<EncoderReport>;
  pickSong(): Promise<string | null>;
  pickOut(): Promise<string | null>;
  defaultOut(): Promise<string>;
  setOut(dir: string): Promise<string>;
  prepare(file: string): Promise<PreparedSong>;
  begin(job: BeginJob): Promise<string>;
  frame(bytes: Uint8Array): Promise<void>;
  finish(): Promise<StudioFinish>;
  abort(): Promise<void>;
  captureSync(name: string, square: [number, number, number, number]): Promise<SyncCapture>;
  grabGrey(name: string, times: number[], w: number, h: number): Promise<Uint8Array[]>;
  write(name: string, data: Uint8Array | string): Promise<string>;
  commit(): Promise<string>;
  reveal(file: string): Promise<void>;
  /** P5 production. */
  ledger(): Promise<LedgerFile>;
  queueRead(): Promise<string>;
  queueWrite(json: string): Promise<void>;
  /** A text file in the render folder (plain name), or null. */
  read(name: string): Promise<string | null>;
  exists(name: string): Promise<FileInfo | null>;
  thumbnail(master: string, t: number, outName: string): Promise<FileInfo>;
  mixAudio(songs: string[], crossfadeSec: number, outName: string): Promise<FileInfo>;
  concat(
    segments: string[],
    audioName: string,
    frames: number,
    fps: number,
    outName: string,
  ): Promise<StudioFinish>;
}
