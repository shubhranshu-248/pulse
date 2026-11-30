import { ONSET_BIAS_SEC, lowBand } from '../analyse';
import type { FeatureEvent, SignalFrame } from '../bus';
import { Smoother } from '../dsp/stats';
import { ANALYSIS, FrameAnalyser, analysisFrameRate, centroidToUnit, rmsToUnit } from '../frame';
import { estimateKey, type Mode, type PitchClass } from '../key';
import { OnsetDetector } from '../onsets';
import { estimateTempo } from '../tempo';
import { BeatPredictor, combPhase } from './predictor';

export interface LiveState {
  /** Audio-clock time of the newest analysed frame. */
  time: number;
  bpm: number;
  bpmConfidence: number;
  locked: boolean;
  /** Predicted next beat on the audio clock (NaN until locked). */
  nextBeatTime: number;
  /** Bar position of the next beat (0 = downbeat). */
  nextBarPos: number;
  key: PitchClass;
  mode: Mode;
  keyConfidence: number;
  energy: number;
  centroid: number;
  /** True when scenes should use energy-driven motion instead of beats (8.1 fallback). */
  lowConfidence: boolean;
}

export interface LiveUpdate {
  events: FeatureEvent[];
  frames: SignalFrame[];
  state: LiveState;
}

export interface LiveOptions {
  /** Publish predicted beats this far ahead of time (seconds). */
  lookaheadSec?: number;
  /** Tempo history used by the rolling estimator (seconds). */
  tempoHistorySec?: number;
}

const RING = 16384;

/**
 * The live listening pipeline (8.1, 8.4): consumes raw mono blocks stamped on the AudioContext
 * clock and produces feature-bus events + per-hop snapshots. Same FrameAnalyser as the offline
 * path; causal onset picking; rolling tempo; PLL beat predictor; running downbeat phase;
 * energy-jump drop detector; slow key estimate. Pure TypeScript - runs in the analysis worker
 * and in Node tests alike.
 */
export class LiveAnalyser {
  readonly sampleRate: number;
  readonly fps: number;
  private readonly fa: FrameAnalyser;
  private readonly ring = new Float32Array(RING);
  private total = 0;
  private nextCentre = ANALYSIS.windowSize / 2;
  private blockTime = 0;
  private blockIndex = 0;
  private readonly frame = new Float32Array(ANALYSIS.windowSize);
  private readonly det = {
    all: new OnsetDetector(0),
    kick: new OnsetDetector(0),
    snare: new OnsetDetector(0),
    hat: new OnsetDetector(0),
  };
  private readonly predictor = new BeatPredictor();
  private readonly eS = new Smoother(0.05, 0.3);
  private readonly cS = new Smoother(0.1, 0.3);
  private env: number[] = [];
  private envTimes: number[] = [];
  private kickEnv: number[] = [];
  private readonly histLen: number;
  private framesSinceTempo = 0;
  private framesSinceKey = 0;
  private bpmConf = 0;
  private readonly accent = [0, 0, 0, 0];
  private barPhase = 0;
  private pendingAccents: { time: number; index: number }[] = [];
  private readonly chromaAcc = new Float64Array(12);
  private key: ReturnType<typeof estimateKey> = estimateKey(new Float64Array(12));
  private drive: number[] = [];
  private drivePeak = 0;
  private fluxPeak = 0;
  private readonly lowHold = new Smoother(0.01, 0.6);
  private lastDrop = -Infinity;
  private lastState: LiveState;
  private readonly o: Required<LiveOptions>;

  constructor(sampleRate: number, opts: LiveOptions = {}) {
    this.sampleRate = sampleRate;
    this.fps = analysisFrameRate(sampleRate);
    this.fa = new FrameAnalyser(sampleRate);
    this.o = { lookaheadSec: 0.1, tempoHistorySec: 8, ...opts };
    this.histLen = Math.round(this.o.tempoHistorySec * this.fps);
    this.det = {
      all: new OnsetDetector(this.fps),
      kick: new OnsetDetector(this.fps, { delta: 0.12, minGapSec: 0.08 }),
      snare: new OnsetDetector(this.fps, { delta: 0.12, minGapSec: 0.08 }),
      hat: new OnsetDetector(this.fps, { delta: 0.1, minGapSec: 0.05 }),
    };
    this.lastState = this.makeState(0, 0, 0);
  }

  get state(): LiveState {
    return this.lastState;
  }

  /** Feed one block of mono samples; `startTime` = audio-clock time of samples[0]. */
  push(samples: Float32Array, startTime: number): LiveUpdate {
    this.blockTime = startTime;
    this.blockIndex = this.total;
    for (let i = 0; i < samples.length; i++) this.ring[(this.total + i) % RING] = samples[i]!;
    this.total += samples.length;
    const events: FeatureEvent[] = [];
    const frames: SignalFrame[] = [];
    const half = ANALYSIS.windowSize / 2;
    while (this.nextCentre + half <= this.total) {
      const start = this.nextCentre - half;
      for (let i = 0; i < ANALYSIS.windowSize; i++) {
        const idx = start + i;
        this.frame[i] = idx >= 0 && idx >= this.total - RING ? this.ring[idx % RING]! : 0;
      }
      const t = this.timeOf(this.nextCentre);
      this.step(t, events, frames);
      this.nextCentre += ANALYSIS.hopSize;
    }
    return { events, frames, state: this.lastState };
  }

  private timeOf(index: number): number {
    return this.blockTime + (index - this.blockIndex) / this.sampleRate;
  }

  private step(t: number, events: FeatureEvent[], frames: SignalFrame[]): void {
    const f = this.fa.process(this.frame);
    const dt = 1 / this.fps;
    const energy = this.eS.step(rmsToUnit(f.rms), dt);
    const centroid = this.cS.step(f.rms > 1e-4 ? centroidToUnit(f.centroidHz) : 0, dt);
    this.fluxPeak = Math.max(f.flux, this.fluxPeak * Math.exp(-dt / 8));
    const onset = this.fluxPeak > 1e-9 ? f.flux / this.fluxPeak : 0;
    frames.push({ time: t, energy, centroid, bands: f.bands, chroma: f.chroma, onset });

    // Onsets (stamped on the attack: frame centre + bias, confirmed one frame later).
    const tb = t + ONSET_BIAS_SEC;
    for (const type of ['all', 'kick', 'snare', 'hat'] as const) {
      const hit = this.det[type].push(f[type === 'all' ? 'flux' : type], tb);
      if (!hit) continue;
      events.push({ type: type === 'all' ? 'onset' : type, time: hit.time, strength: hit.strength });
      if (type === 'all') this.predictor.onOnset(hit.time, hit.strength);
    }

    // Rolling onset envelope for tempo and phase.
    this.env.push(f.flux);
    this.envTimes.push(tb);
    this.kickEnv.push(f.kick);
    if (this.env.length > this.histLen) {
      this.env.shift();
      this.envTimes.shift();
      this.kickEnv.shift();
    }
    if (++this.framesSinceTempo >= Math.round(this.fps / 2) && this.env.length >= this.fps * 4) {
      this.framesSinceTempo = 0;
      // Always the musical prior (120 BPM): centring it on the current tempo would let a wrong
      // octave reinforce itself. Stability comes from the predictor's agreement counters.
      const est = estimateTempo(this.env, { fps: this.fps });
      this.bpmConf = est.confidence;
      if (est.bpm > 0) {
        const recent = Math.round(this.fps * 4);
        const phase = combPhase(this.env.slice(-recent), this.envTimes.slice(-recent), 60 / est.bpm);
        this.predictor.onTempo(est.bpm, est.confidence, phase, tb);
      }
    }

    // Beats: published `lookaheadSec` before they happen (scheduled, not chased).
    for (const b of this.predictor.advance(tb, this.o.lookaheadSec)) {
      const barPos = (((b.index - this.barPhase) % 4) + 4) % 4;
      const strength = this.predictor.state.confidence;
      events.push({ type: 'beat', time: b.time, strength, detail: barPos });
      if (barPos === 0) events.push({ type: 'downbeat', time: b.time, strength });
      this.pendingAccents.push(b);
    }
    // Downbeat phase: once a beat is 60 ms in the past, measure its low-end accent.
    while (this.pendingAccents.length && this.pendingAccents[0]!.time < tb - 0.06) {
      const b = this.pendingAccents.shift()!;
      let a = 0;
      for (let i = this.envTimes.length - 1; i >= 0; i--) {
        const d = this.envTimes[i]! - b.time;
        if (d < -0.03) break;
        if (d <= 0.03) a = Math.max(a, this.kickEnv[i]!);
      }
      for (let k = 0; k < 4; k++) this.accent[k] = this.accent[k]! * 0.97;
      const slot = b.index % 4;
      this.accent[slot] = this.accent[slot]! + a;
      let best = 0;
      for (let k = 1; k < 4; k++) if (this.accent[k]! > this.accent[best]!) best = k;
      this.barPhase = best;
    }

    // Key: slow chroma accumulation (~20 s memory), re-estimated once a second.
    const decay = Math.exp(-dt / 20);
    for (let i = 0; i < 12; i++) this.chromaAcc[i] = this.chromaAcc[i]! * decay + f.chroma[i]! * energy;
    if (++this.framesSinceKey >= Math.round(this.fps)) {
      this.framesSinceKey = 0;
      this.key = estimateKey(this.chromaAcc);
    }

    // Live drop detector (8.1): loudness + low end jump vs the previous 4 s.
    const d = 0.3 * energy + 0.7 * this.lowHold.step(lowBand(f.bands), dt);
    this.drive.push(d);
    const maxLen = Math.round(this.fps * 4.5);
    if (this.drive.length > maxLen) this.drive.shift();
    this.drivePeak = Math.max(d, this.drivePeak * Math.exp(-dt / 60));
    if (this.drive.length === maxLen && tb - this.lastDrop > 16) {
      const shortN = Math.round(this.fps * 0.5);
      const short = avg(this.drive, maxLen - shortN, maxLen);
      const long = avg(this.drive, 0, maxLen - shortN);
      if (short - long > 0.15 && short >= 0.85 * this.drivePeak) {
        this.lastDrop = tb;
        events.push({ type: 'drop', time: tb - 0.25, strength: Math.min(1, (short - long) / 0.3) });
      }
    }

    this.lastState = this.makeState(t, energy, centroid);
  }

  private makeState(t: number, energy: number, centroid: number): LiveState {
    const p = this.predictor.state;
    return {
      time: t,
      bpm: p.bpm,
      bpmConfidence: p.confidence,
      locked: p.locked,
      nextBeatTime: p.nextBeatTime,
      nextBarPos: p.locked ? (((p.nextBeatIndex - this.barPhase) % 4) + 4) % 4 : 0,
      key: this.key.key,
      mode: this.key.mode,
      keyConfidence: this.key.confidence,
      energy,
      centroid,
      lowConfidence: !p.locked || p.confidence < 0.3 || this.bpmConf < 0.15,
    };
  }
}

function avg(a: number[], from: number, to: number): number {
  let s = 0;
  for (let i = from; i < to; i++) s += a[i]!;
  return to > from ? s / (to - from) : 0;
}
