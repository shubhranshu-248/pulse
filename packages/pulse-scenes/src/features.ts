import type { FeatureBus, FeatureEvent, FeatureEventType } from '@pulse/engine';

/**
 * Everything a scene may read for one frame (Section 10: scenes see features, never a clock).
 * Envelopes are closed-form functions of (t - last event time), so the same events and the same t
 * always give the same frame - Studio renders are reproducible (P3, R19).
 */
export interface FeatureFrame {
  /** Seconds on the scene clock (Studio n / fps, Live heard audio time + calibration). */
  t: number;
  /** Seconds since the previous frame (0 on the first). */
  dt: number;
  energy: number;
  centroid: number;
  bands: Float32Array;
  chroma: Float32Array;
  /** Decaying envelopes 0-1 (1 at the event). */
  kick: number;
  snare: number;
  hat: number;
  onset: number;
  beat: number;
  downbeat: number;
  /** The drop: fast attack, slow settle (the single big moment, 8.2 / storyboard 1). */
  drop: number;
  /** 0-1 through the current beat and the current 4-beat bar. */
  beatPhase: number;
  barPhase: number;
  bpm: number;
  /** False when beats are too unsure: scenes use energy-driven motion (8.1 fallback). */
  confident: boolean;
  /** Seconds since the last kick / drop (Infinity before the first). */
  sinceKick: number;
  sinceDrop: number;
  /** How many hats so far (seeds the shimmer subset). */
  hatCount: number;
}

/** Envelope time constants (s). Restraint (P5): kicks nudge, the drop is the only big moment. */
export const ENVELOPES: Readonly<Record<FeatureEventType, number>> = {
  kick: 0.12,
  snare: 0.15,
  hat: 0.06,
  onset: 0.08,
  beat: 0.2,
  downbeat: 0.35,
  drop: 1.4,
  section: 1,
};
export const DROP_ATTACK = 0.06;

export function decay(since: number, tau: number): number {
  return since >= 0 && Number.isFinite(since) ? Math.exp(-since / tau) : 0;
}

/** The drop envelope: smooth 60 ms rise, then a slow settle. */
export function dropEnvelope(since: number): number {
  if (!(since >= 0) || !Number.isFinite(since)) return 0;
  if (since < DROP_ATTACK) {
    const x = since / DROP_ATTACK;
    return x * x * (3 - 2 * x);
  }
  return Math.exp(-(since - DROP_ATTACK) / ENVELOPES.drop);
}

/**
 * Builds FeatureFrames from a feature bus. Events that arrive early (Live publishes predicted beats
 * ~100 ms ahead) wait until their time: visuals land ON the beat (P1).
 */
export class FeatureSnapshotter {
  private readonly pending: FeatureEvent[] = [];
  private readonly last = new Map<FeatureEventType, number>();
  private readonly beatTimes: number[] = [];
  private barStart = -Infinity;
  private beatsInBar = 0;
  private beatStrength = 0;
  private hats = 0;
  private prevT: number | null = null;
  private readonly off: (() => void)[] = [];

  constructor(private readonly bus: FeatureBus) {
    for (const type of ['onset', 'kick', 'snare', 'hat', 'beat', 'downbeat', 'drop', 'section'] as const) {
      this.off.push(bus.subscribe(type, (e) => this.pending.push(e)));
    }
  }

  dispose(): void {
    for (const o of this.off) o();
  }

  /** Forget everything (seek, source change). */
  reset(): void {
    this.pending.length = 0;
    this.last.clear();
    this.beatTimes.length = 0;
    this.barStart = -Infinity;
    this.beatsInBar = 0;
    this.hats = 0;
    this.prevT = null;
  }

  frame(t: number): FeatureFrame {
    // Apply due events in time order (stable for equal times).
    this.pending.sort((a, b) => a.time - b.time);
    let n = 0;
    while (n < this.pending.length && this.pending[n]!.time <= t) n++;
    for (const e of this.pending.splice(0, n)) this.apply(e);
    const since = (type: FeatureEventType): number => t - (this.last.get(type) ?? -Infinity);
    const period = this.period();
    const lastBeat = this.last.get('beat');
    const beatPhase = period > 0 && lastBeat !== undefined ? Math.min(1, (t - lastBeat) / period) : 0;
    const barPhase =
      Number.isFinite(this.barStart) && period > 0 ? Math.min(1, (t - this.barStart) / (4 * period)) : 0;
    const dt = this.prevT === null ? 0 : Math.max(0, t - this.prevT);
    this.prevT = t;
    return {
      t,
      dt,
      energy: this.bus.sample('energy', t),
      centroid: this.bus.sample('centroid', t),
      bands: this.bus.sample('bands', t),
      chroma: this.bus.sample('chroma', t),
      kick: decay(since('kick'), ENVELOPES.kick),
      snare: decay(since('snare'), ENVELOPES.snare),
      hat: decay(since('hat'), ENVELOPES.hat),
      onset: decay(since('onset'), ENVELOPES.onset),
      beat: decay(since('beat'), ENVELOPES.beat),
      downbeat: decay(since('downbeat'), ENVELOPES.downbeat),
      drop: dropEnvelope(since('drop')),
      beatPhase,
      barPhase,
      bpm: period > 0 ? 60 / period : 0,
      confident: period > 0 && this.beatStrength > 0.3 && t - (lastBeat ?? -Infinity) < 2.5 * period,
      sinceKick: since('kick'),
      sinceDrop: since('drop'),
      hatCount: this.hats,
    };
  }

  private apply(e: FeatureEvent): void {
    this.last.set(e.type, e.time);
    if (e.type === 'hat') this.hats++;
    if (e.type === 'beat') {
      this.beatTimes.push(e.time);
      if (this.beatTimes.length > 9) this.beatTimes.shift();
      this.beatStrength = e.strength;
      this.beatsInBar++;
      if (e.detail === 0 || this.beatsInBar > 4) {
        this.barStart = e.time;
        this.beatsInBar = 1;
      }
    }
    if (e.type === 'downbeat') {
      this.barStart = e.time;
      this.beatsInBar = 1;
    }
  }

  /** Median of the recent beat intervals (seconds); 0 when unknown. */
  private period(): number {
    const b = this.beatTimes;
    if (b.length < 2) return 0;
    const d = b
      .slice(1)
      .map((x, i) => x - b[i]!)
      .sort((x, y) => x - y);
    return d[d.length >> 1]!;
  }
}
