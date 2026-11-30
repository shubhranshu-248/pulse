import type { SongAnalysis } from './schema';
import { unpackRows } from './schema';

/** Discrete musical events published on the feature bus. */
export type FeatureEventType = 'onset' | 'kick' | 'snare' | 'hat' | 'beat' | 'downbeat' | 'section' | 'drop';
export const FEATURE_EVENT_TYPES: readonly FeatureEventType[] = [
  'onset',
  'kick',
  'snare',
  'hat',
  'beat',
  'downbeat',
  'section',
  'drop',
];
/** Continuous signals sampled on the feature bus. */
export type FeatureSignal = 'energy' | 'centroid' | 'bands' | 'chroma';

export interface FeatureEvent {
  readonly type: FeatureEventType;
  /** Seconds on the AudioContext clock (Live) or n / fps (Studio deterministic clock). */
  readonly time: number;
  /** 0-1 strength; beats also carry the tracker confidence here. */
  readonly strength: number;
  /** Beat index within the bar (0 = downbeat) for beat events; section label for sections. */
  readonly detail?: number | string;
}

export type Unsubscribe = () => void;

/** Section 10: every timestamp is on the audio clock; Studio drives the same bus from frame time. */
export interface FeatureBus {
  subscribe(type: FeatureEventType, handler: (event: FeatureEvent) => void): Unsubscribe;
  sample(signal: 'energy' | 'centroid', audioTime: number): number;
  sample(signal: 'bands' | 'chroma', audioTime: number): Float32Array;
}

/** One continuous-signal snapshot (Live: one per analysis hop). */
export interface SignalFrame {
  time: number;
  energy: number;
  centroid: number;
  bands: Float32Array;
  chroma: Float32Array;
  /** Onset envelope 0-1 (flux over its running peak) - for the X-RAY onset lane. */
  onset?: number;
}

type Handlers = Map<FeatureEventType, Set<(e: FeatureEvent) => void>>;

function makeHandlers(): Handlers {
  return new Map(FEATURE_EVENT_TYPES.map((t) => [t, new Set()]));
}

function deliver(handlers: Handlers, e: FeatureEvent): void {
  for (const h of handlers.get(e.type) ?? []) h(e);
}

function subscribeTo(handlers: Handlers, type: FeatureEventType, h: (e: FeatureEvent) => void): Unsubscribe {
  const set = handlers.get(type)!;
  set.add(h);
  return () => set.delete(h);
}

/**
 * Live feature bus: the analysis worker's events and snapshots are pushed in; scenes subscribe and
 * sample. Keeps ~`historySec` of snapshots for sampling; sample() returns the latest snapshot at
 * or before audioTime (energy and centroid are interpolated).
 */
export interface LiveFeatureBus extends FeatureBus {
  publish(event: FeatureEvent): void;
  pushFrame(frame: SignalFrame): void;
  readonly latest: SignalFrame | null;
}

export function createFeatureBus(historySec = 10): LiveFeatureBus {
  const handlers = makeHandlers();
  const frames: SignalFrame[] = [];
  const empty12 = new Float32Array(12);
  const empty64 = new Float32Array(64);
  const find = (t: number): number => {
    let lo = 0;
    let hi = frames.length - 1;
    if (hi < 0 || frames[0]!.time > t) return -1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (frames[mid]!.time <= t) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  function sample(signal: 'energy' | 'centroid', t: number): number;
  function sample(signal: 'bands' | 'chroma', t: number): Float32Array;
  function sample(signal: FeatureSignal, t: number): number | Float32Array {
    const i = find(t);
    if (signal === 'bands' || signal === 'chroma') {
      if (i < 0) return signal === 'bands' ? empty64 : empty12;
      return frames[i]![signal];
    }
    if (i < 0) return 0;
    const a = frames[i]!;
    const b = frames[i + 1];
    if (!b) return a[signal];
    const f = (t - a.time) / (b.time - a.time || 1);
    return a[signal] + (b[signal] - a[signal]) * f;
  }
  return {
    subscribe: (type, h) => subscribeTo(handlers, type, h),
    sample,
    publish: (e) => deliver(handlers, e),
    pushFrame(frame) {
      frames.push(frame);
      const cutoff = frame.time - historySec;
      while (frames.length > 2 && frames[0]!.time < cutoff) frames.shift();
    },
    get latest() {
      return frames[frames.length - 1] ?? null;
    },
  };
}

/**
 * Studio feature bus driven by a deterministic clock (Section 10): build it from
 * song.analysis.json, then call advanceTo(n / fps) once per rendered frame. Events with
 * time in (previous, t] fire in time order. No wall clock anywhere.
 */
export interface AnalysisFeatureBus extends FeatureBus {
  advanceTo(t: number): void;
  /** Rewind to before the song start (no events fired yet). */
  reset(): void;
  readonly events: readonly FeatureEvent[];
}

export function analysisEvents(a: SongAnalysis): FeatureEvent[] {
  const ev: FeatureEvent[] = [];
  const conf = a.beatConfidence;
  const downs = new Set(a.downbeats);
  let barPos = 0;
  a.beats.forEach((t, i) => {
    if (downs.has(t)) barPos = 0;
    ev.push({ type: 'beat', time: t, strength: conf[i] ?? 1, detail: barPos });
    barPos = (barPos + 1) % 4;
  });
  for (const t of a.downbeats) ev.push({ type: 'downbeat', time: t, strength: 1 });
  for (const t of a.onsets.all) ev.push({ type: 'onset', time: t, strength: 1 });
  for (const t of a.onsets.kick) ev.push({ type: 'kick', time: t, strength: 1 });
  for (const t of a.onsets.snare) ev.push({ type: 'snare', time: t, strength: 1 });
  for (const t of a.onsets.hat) ev.push({ type: 'hat', time: t, strength: 1 });
  for (const s of a.sections)
    ev.push({ type: 'section', time: s.start, strength: s.energy, detail: s.label });
  for (const t of a.drops) ev.push({ type: 'drop', time: t, strength: 1 });
  const order = new Map(FEATURE_EVENT_TYPES.map((t, i) => [t, i]));
  // Stable, fully deterministic order: by time, then by event type.
  return ev.sort((x, y) => x.time - y.time || order.get(x.type)! - order.get(y.type)!);
}

export function createAnalysisBus(a: SongAnalysis): AnalysisFeatureBus {
  const handlers = makeHandlers();
  const events = analysisEvents(a);
  const bands = unpackRows(a.bands64Hop, 64);
  const chroma = unpackRows(a.chroma12Hop, 12);
  let cursor = 0;
  let now = -Infinity;
  const fr = a.frameRate;
  const lerp = (arr: number[], t: number): number => {
    const x = t * fr;
    const i = Math.floor(x);
    if (i < 0) return arr[0] ?? 0;
    if (i >= arr.length - 1) return arr[arr.length - 1] ?? 0;
    return arr[i]! + (arr[i + 1]! - arr[i]!) * (x - i);
  };
  const row = (rows: Float32Array[], t: number, w: number): Float32Array =>
    rows[Math.max(0, Math.min(rows.length - 1, Math.floor(t * fr)))] ?? new Float32Array(w);
  function sample(signal: 'energy' | 'centroid', t: number): number;
  function sample(signal: 'bands' | 'chroma', t: number): Float32Array;
  function sample(signal: FeatureSignal, t: number): number | Float32Array {
    if (signal === 'energy') return lerp(a.energy, t);
    if (signal === 'centroid') return lerp(a.centroid, t);
    return signal === 'bands' ? row(bands, t, 64) : row(chroma, t, 12);
  }
  return {
    events,
    subscribe: (type, h) => subscribeTo(handlers, type, h),
    sample,
    advanceTo(t) {
      if (t < now) throw new RangeError('the analysis bus only moves forward; call reset() to rewind');
      now = t;
      while (cursor < events.length && events[cursor]!.time <= t) deliver(handlers, events[cursor++]!);
    },
    reset() {
      cursor = 0;
      now = -Infinity;
    },
  };
}
