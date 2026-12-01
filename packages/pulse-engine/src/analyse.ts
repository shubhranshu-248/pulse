import { trackBeats } from './beats';
import { Smoother, round } from './dsp/stats';
import { beatAccents, downbeatPhase } from './downbeats';
import {
  ANALYSIS,
  BAND_COUNT,
  analyseFrames,
  analysisFrameRate,
  centroidToUnit,
  rmsToUnit,
  type FrameFeatures,
} from './frame';
import { accumulateChroma, estimateKey } from './key';
import { pickOnsets } from './onsets';
import { ANALYSIS_SCHEMA_VERSION, packRows, type SongAnalysis } from './schema';
import { findDrops, findSections, type Unit } from './sections';
import { estimateTempo, tempoCurve } from './tempo';
import { ENGINE_VERSION } from './version';

/**
 * Spectral flux peaks lag the true attack by a near-constant amount; measured on synthetic clicks
 * and drums (4-10 ms early, frame-centred stamps) and corrected here so events land on the attack.
 * Pinned by onsets.test.ts.
 */
export const ONSET_BIAS_SEC = 0.006;

/** Below this beat confidence scenes fall back to energy-driven motion (8.1). */
export const LOW_BEAT_CONFIDENCE = 0.3;

export interface AnalyseInput {
  /** One Float32Array per channel (downmixed to mono) or a mono signal. */
  channels: Float32Array[] | Float32Array;
  sampleRate: number;
}

export interface AnalyseOptions {
  /** Called with 0-1 progress between stages. */
  onProgress?: (fraction: number, stage: string) => void;
}

export function downmix(channels: Float32Array[] | Float32Array): Float32Array {
  if (channels instanceof Float32Array) return channels;
  if (channels.length === 1) return channels[0]!;
  const n = Math.min(...channels.map((c) => c.length));
  const y = new Float32Array(n);
  const g = 1 / channels.length;
  for (const c of channels) for (let i = 0; i < n; i++) y[i] = y[i]! + c[i]! * g;
  return y;
}

/** Full offline analysis -> song.analysis.json (CLAUDE.md 8.1 + Section 9). Deterministic. */
export function analyseSong(input: AnalyseInput, opts: AnalyseOptions = {}): SongAnalysis {
  const sr = input.sampleRate;
  const mono = downmix(input.channels);
  const fps = analysisFrameRate(sr);
  const progress = opts.onProgress ?? (() => undefined);
  progress(0, 'frames');
  const frames: FrameFeatures[] = analyseFrames(mono, sr);
  const n = frames.length;
  progress(0.5, 'onsets');

  const flux = frames.map((f) => f.flux);
  const t0 = ONSET_BIAS_SEC;
  const times = (os: { time: number }[]): number[] => os.map((o) => round(Math.max(0, o.time), 4));
  const onsets = {
    all: times(pickOnsets(flux, { fps, t0 })),
    kick: times(
      pickOnsets(
        frames.map((f) => f.kick),
        { fps, t0, delta: 0.12, minGapSec: 0.08 },
      ),
    ),
    snare: times(
      pickOnsets(
        frames.map((f) => f.snare),
        { fps, t0, delta: 0.12, minGapSec: 0.08 },
      ),
    ),
    hat: times(
      pickOnsets(
        frames.map((f) => f.hat),
        { fps, t0, delta: 0.1, minGapSec: 0.05 },
      ),
    ),
  };

  // Smoothed continuous signals (attack fast, release slow).
  const eS = new Smoother(0.05, 0.3);
  const cS = new Smoother(0.1, 0.3);
  const dt = 1 / fps;
  const energy = frames.map((f) => eS.step(rmsToUnit(f.rms), dt));
  const centroid = frames.map((f) => cS.step(f.rms > 1e-4 ? centroidToUnit(f.centroidHz) : 0, dt));

  progress(0.6, 'tempo');
  const tempo = estimateTempo(flux, { fps });
  const periods = tempoCurve(flux, fps, tempo.bpm > 0 ? tempo.bpm : 120);
  const beats =
    tempo.confidence > 0.1
      ? trackBeats(flux, { fps, periods, t0 })
      : { times: [], confidence: [], frames: [] };

  progress(0.7, 'downbeats');
  const chroma = frames.map((f) => f.chroma);
  const accents = beatAccents({ beatFrames: beats.frames, kick: frames.map((f) => f.kick), energy, chroma });
  const db = downbeatPhase(accents);
  const downbeats = beats.times.filter((_, i) => i % 4 === db.phase);

  progress(0.75, 'key');
  const key = estimateKey(accumulateChroma(chroma, energy));

  progress(0.8, 'sections');
  const durationSec = mono.length / sr;
  const units = buildUnits(frames, energy, beats.frames, fps, n);
  const sections = findSections(units, { durationSec, downbeats, half: beats.frames.length > 32 ? 16 : 12 });

  progress(0.9, 'drops');
  const drive = dropDrive(frames, energy, fps);
  // Every beat is a candidate (not only downbeats: right after a breakdown the bar phase can be off,
  // and a drop reported a bar late would put the big visual moment a second after the music).
  const candidates =
    beats.times.length > 16
      ? beats.times
      : Array.from({ length: Math.floor(durationSec * 4) }, (_, i) => i / 4);
  const drops = findDrops(drive, { fps, candidates });

  progress(1, 'done');
  return {
    schemaVersion: ANALYSIS_SCHEMA_VERSION,
    engineVersion: ENGINE_VERSION,
    sampleRate: sr,
    durationSec: round(durationSec, 4),
    hop: ANALYSIS.hopSize,
    frameRate: fps,
    // No usable pulse (ambient): report 0 BPM rather than a meaningless number.
    bpm: beats.times.length > 0 ? round(tempo.bpm, 2) : 0,
    bpmConfidence: beats.times.length > 0 ? round(tempo.confidence, 3) : 0,
    key: key.key,
    mode: key.mode,
    keyConfidence: round(key.confidence, 3),
    beats: beats.times.map((t) => round(t, 4)),
    beatConfidence: beats.confidence.map((c) => round(c, 3)),
    downbeats: downbeats.map((t) => round(t, 4)),
    onsets,
    energy: energy.map((v) => round(v, 3)),
    centroid: centroid.map((v) => round(v, 3)),
    bands64Hop: packRows(
      frames.map((f) => f.bands),
      BAND_COUNT,
    ),
    chroma12Hop: packRows(chroma, 12),
    sections: sections.map((s) => ({
      ...s,
      start: round(s.start, 3),
      end: round(s.end, 3),
      energy: round(s.energy, 3),
    })),
    drops: drops.map((t) => round(t, 4)),
  };
}

/**
 * Drop drive: held low-end level (bands below ~150 Hz, fast attack, 0.6 s release so a kick
 * pattern reads as steady) blended with loudness. A drop = the low end arriving after a build.
 */
export function dropDrive(frames: FrameFeatures[], energy: number[], fps: number): number[] {
  const hold = new Smoother(0.01, 0.6);
  return frames.map((f, i) => 0.3 * energy[i]! + 0.7 * hold.step(lowBand(f.bands), 1 / fps));
}

/** Mean of the 14 lowest log bands (30 - ~150 Hz), 0-1. */
export function lowBand(bands: Float32Array): number {
  let s = 0;
  for (let b = 0; b < 14; b++) s += bands[b]!;
  return s / 14;
}

/** Beat-synchronous units (or 0.5 s blocks when there are too few beats) for section finding. */
function buildUnits(
  frames: FrameFeatures[],
  energy: number[],
  beatFrames: number[],
  fps: number,
  n: number,
): Unit[] {
  const edges =
    beatFrames.length > 16
      ? [0, ...beatFrames, n]
      : Array.from({ length: Math.ceil(n / (fps * 0.5)) + 1 }, (_, i) =>
          Math.min(n, Math.round(i * fps * 0.5)),
        );
  const units: Unit[] = [];
  for (let u = 0; u < edges.length - 1; u++) {
    const a = edges[u]!;
    const b = Math.max(a + 1, edges[u + 1]!);
    if (a >= n) break;
    const feat = new Array<number>(12 + 16 + 1).fill(0);
    let e = 0;
    let count = 0;
    for (let f = a; f < Math.min(b, n); f++) {
      const fr = frames[f]!;
      for (let i = 0; i < 12; i++) feat[i] = feat[i]! + fr.chroma[i]!;
      for (let i = 0; i < 16; i++) {
        let s = 0;
        for (let k = 0; k < 4; k++) s += fr.bands[i * 4 + k]!;
        feat[12 + i] = feat[12 + i]! + s / 4;
      }
      e += energy[f]!;
      count++;
    }
    for (let i = 0; i < feat.length - 1; i++) feat[i] = feat[i]! / count;
    feat[28] = e / count;
    units.push({ start: a / fps, end: b / fps, features: feat, energy: e / count });
  }
  return units;
}
