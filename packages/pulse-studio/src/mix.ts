import { clamp, seedFrom, timestamp } from './platform';
import type { ChannelScene } from './director';

/**
 * 1-hour mix builder (8.3, ADR-013): 10-15 ledger-cleared tracks, never a repeat, ordered for
 * key (Camelot neighbours) and an energy arc; FFmpeg crossfades the audio into one FLAC; the
 * video is one segment per track (its own analysis, local time), fading through the base
 * colour at each seam so segments are independent and resumable.
 */
export const MIX_MIN_TRACKS = 10;
export const MIX_MAX_TRACKS = 15;
/** Visual fade through the base colour on each side of a seam. */
export const SEAM_FADE_SEC = 1.2;

const PITCHES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

export interface MixTrack {
  ledgerId: string;
  song: string;
  durationSec: number;
  bpm: number;
  key: string;
  mode: 'major' | 'minor';
  /** Mean energy 0-1 from the track's analysis. */
  energy: number;
}

/** Camelot wheel position: C major = 8B, A minor = 8A. */
export function camelot(key: string, mode: 'major' | 'minor'): { n: number; letter: 'A' | 'B' } {
  const pc = PITCHES.indexOf(key as (typeof PITCHES)[number]);
  if (pc < 0) throw new Error(`unknown key "${key}"`);
  const major = mode === 'major' ? pc : (pc + 3) % 12;
  const fifths = (major * 7) % 12;
  return { n: ((fifths + 7) % 12) + 1, letter: mode === 'major' ? 'B' : 'A' };
}

/** Harmonic distance on the wheel: 0 same key, 1 neighbour or relative major/minor. */
export function camelotDistance(a: MixTrack, b: MixTrack): number {
  const x = camelot(a.key, a.mode);
  const y = camelot(b.key, b.mode);
  const d = Math.min(Math.abs(x.n - y.n), 12 - Math.abs(x.n - y.n));
  return x.letter === y.letter ? d : d + 1;
}

/** Energy arc: settle in, rise to a peak around 60 %, ease out. */
export const energyTarget = (p: number): number => 0.35 + 0.4 * Math.sin(Math.PI * clamp(p, 0, 1) ** 0.85);

/** Order the tracks: start from the calmest, then greedily follow key + energy + tempo. */
export function orderTracks(tracks: readonly MixTrack[]): MixTrack[] {
  validateTracks(tracks);
  const left = [...tracks];
  left.sort((a, b) => a.energy - b.energy || a.ledgerId.localeCompare(b.ledgerId));
  const head = left.shift();
  if (!head) return [];
  const out: MixTrack[] = [head];
  for (let cur = head; left.length;) {
    const target = energyTarget(out.length / (tracks.length - 1));
    let bi = 0;
    let bc = Infinity;
    left.forEach((c, i) => {
      const cost = camelotDistance(cur, c) + 4 * Math.abs(c.energy - target) + Math.abs(c.bpm - cur.bpm) / 40;
      if (cost < bc - 1e-9 || (Math.abs(cost - bc) < 1e-9 && c.ledgerId < (left[bi]?.ledgerId ?? ''))) {
        bc = cost;
        bi = i;
      }
    });
    const next = left.splice(bi, 1)[0];
    if (!next) break;
    out.push(next);
    cur = next;
  }
  return out;
}

export function validateTracks(tracks: readonly MixTrack[]): void {
  if (tracks.length < MIX_MIN_TRACKS || tracks.length > MIX_MAX_TRACKS)
    throw new Error(`a mix needs ${MIX_MIN_TRACKS}-${MIX_MAX_TRACKS} tracks (got ${tracks.length})`);
  const ids = new Set(tracks.map((t) => t.ledgerId));
  const songs = new Set(tracks.map((t) => t.song));
  if (ids.size !== tracks.length || songs.size !== tracks.length)
    throw new Error('a mix never repeats a track (8.3)');
}

export interface MixSegment {
  index: number;
  track: MixTrack;
  /** Where the track's audio starts in the mix (seconds). */
  trackStart: number;
  /** This segment's frames [frameStart, frameEnd) in the mix video. */
  frameStart: number;
  frameEnd: number;
  scene: ChannelScene;
  seed: number;
}

export interface MixPlan {
  tracks: MixTrack[];
  crossfadeSec: number;
  durationSec: number;
  frames: number;
  segments: MixSegment[];
  /** Not blocking: e.g. shorter or longer than about an hour. */
  warnings: string[];
}

export function planMix(
  tracks: readonly MixTrack[],
  o: { crossfadeSec: number; fps: number; scenes: readonly ChannelScene[]; mixId: string },
): MixPlan {
  const order = orderTracks(tracks);
  const xf = o.crossfadeSec;
  for (const t of order)
    if (t.durationSec < 3 * xf + 2 * SEAM_FADE_SEC)
      throw new Error(`"${t.ledgerId}" is too short for the crossfade`);
  const starts: number[] = [];
  let at = 0;
  for (const t of order) {
    starts.push(at);
    at += t.durationSec - xf;
  }
  const durationSec = at + xf;
  const frames = Math.floor(durationSec * o.fps);
  // Seams at the middle of each crossfade, on a frame.
  const seamFrames = starts.slice(1).map((s) => Math.round((s + xf / 2) * o.fps));
  const hex = Array.from(o.mixId, (c) => c.charCodeAt(0).toString(16))
    .join('')
    .padEnd(8, '0');
  const segments = order.map((track, i) => ({
    index: i,
    track,
    trackStart: starts[i] ?? 0,
    frameStart: i === 0 ? 0 : (seamFrames[i - 1] ?? 0),
    frameEnd: i === order.length - 1 ? frames : (seamFrames[i] ?? frames),
    scene: o.scenes[i % o.scenes.length] ?? 'DRIFT',
    seed: seedFrom(hex, 100 + i) % 100_000,
  }));
  const warnings: string[] = [];
  if (durationSec < 50 * 60 || durationSec > 70 * 60)
    warnings.push(`mix is ${timestamp(durationSec)} - aim for about an hour`);
  return { tracks: order, crossfadeSec: xf, durationSec, frames, segments, warnings };
}

/** Visual fade (0 = picture, 1 = base colour) at mix time t, around every seam. */
export function seamFade(plan: MixPlan, t: number, fps: number): number {
  let f = 0;
  for (const s of plan.segments.slice(1)) {
    const seam = s.frameStart / fps;
    const d = Math.abs(t - seam);
    if (d < SEAM_FADE_SEC) f = Math.max(f, 1 - d / SEAM_FADE_SEC);
  }
  const end = plan.durationSec - 2;
  if (t > end) f = Math.max(f, Math.min(1, (t - end) / 2));
  return f;
}

/** FFmpeg args: crossfade every track (48 kHz stereo, in mix order) into one FLAC. */
export function mixAudioArgs(songs: readonly string[], crossfadeSec: number, out: string): string[] {
  const args = ['-hide_banner', '-loglevel', 'error', '-y'];
  for (const s of songs) args.push('-i', s);
  const n = songs.length;
  const f: string[] = [];
  for (let i = 0; i < n; i++)
    f.push(`[${i}:a:0]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[s${i}]`);
  let prev = 's0';
  for (let i = 1; i < n; i++) {
    const label = i === n - 1 ? 'mix' : `x${i}`;
    f.push(`[${prev}][s${i}]acrossfade=d=${crossfadeSec}:c1=tri:c2=tri[${label}]`);
    prev = label;
  }
  args.push('-filter_complex', f.join(';'), '-map', '[mix]', '-c:a', 'flac', '-ar', '48000', out);
  return args;
}

/** FFmpeg concat-demuxer list for the finished segment files (plain names in one folder). */
export function concatList(files: readonly string[]): string {
  return files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n') + '\n';
}

/** FFmpeg args: join the segments (stream copy) and mux the mix audio, cut at frames / fps. */
export function concatMuxArgs(
  list: string,
  audio: string,
  frames: number,
  fps: number,
  out: string,
): string[] {
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    list,
    '-i',
    audio,
    '-map',
    '0:v:0',
    '-map',
    '1:a:0',
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-b:a',
    '320k',
    '-ar',
    '48000',
    '-t',
    (frames / fps).toFixed(6),
    '-movflags',
    '+faststart',
    out,
  ];
}

/** Tracklist chapters for the mix description (track starts, rounded down). */
export function mixTrackStarts(plan: MixPlan): { ledgerId: string; start: number }[] {
  return plan.segments.map((s) => ({ ledgerId: s.track.ledgerId, start: Math.floor(s.trackStart) }));
}
