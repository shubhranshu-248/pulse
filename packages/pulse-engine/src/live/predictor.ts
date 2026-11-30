/**
 * Real-time beat predictor (8.1, P1 "predict, don't chase"): a phase-locked loop over the beat
 * grid. Tempo estimates set the period; onsets near a predicted beat nudge phase and period;
 * a sustained tempo disagreement resets and re-locks. Exposes nextBeatTime so visuals can be
 * scheduled ON the beat instead of 50-100 ms after it.
 */

export interface PredictorState {
  locked: boolean;
  bpm: number;
  /** Seconds on the audio clock; NaN when not locked. */
  nextBeatTime: number;
  /** Index of the next beat since lock (bar position = index mod 4 + phase). */
  nextBeatIndex: number;
  /** 0-1: tempo confidence x recent onset support. */
  confidence: number;
}

export interface PredictorOptions {
  /** Phase correction gain per matched onset. */
  phaseGain?: number;
  /** Period correction gain per matched onset. */
  periodGain?: number;
  /** Onset match window as a fraction of the period. */
  window?: number;
  /** Relative tempo disagreement that triggers a re-lock. */
  resetRatio?: number;
}

export class BeatPredictor {
  private period = 0;
  private next = NaN;
  private index = 0;
  private locked = false;
  private tempoConf = 0;
  private support: number[] = [];
  private disagree = 0;
  private octave = 0;
  private candidate = 0;
  private matchedThisBeat = false;
  private readonly o: Required<PredictorOptions>;

  constructor(opts: PredictorOptions = {}) {
    this.o = { phaseGain: 0.25, periodGain: 0.04, window: 0.15, resetRatio: 0.05, ...opts };
  }

  get state(): PredictorState {
    const support = this.support.length ? this.support.reduce((a, b) => a + b, 0) / this.support.length : 0;
    return {
      locked: this.locked,
      bpm: this.locked ? 60 / this.period : 0,
      nextBeatTime: this.locked ? this.next : NaN,
      nextBeatIndex: this.index,
      confidence: this.locked ? Math.min(1, this.tempoConf * (0.4 + 0.6 * support)) : 0,
    };
  }

  /**
   * A fresh tempo estimate. `phaseTime` is a time known to be on the beat grid (from the comb
   * search over recent onsets) used when (re)locking.
   */
  onTempo(bpm: number, confidence: number, phaseTime: number, now: number): void {
    if (!(bpm > 0) || confidence < 0.2) {
      if (this.locked && confidence < 0.1) this.tempoConf *= 0.9;
      return;
    }
    const p = 60 / bpm;
    if (!this.locked) {
      // First lock needs two estimates that agree (a single fluke in a riser must not lock).
      const agrees = this.candidate > 0 && Math.abs(p - this.candidate) / this.candidate < 0.04;
      this.candidate = p;
      if (agrees) this.lock(p, confidence, phaseTime, now);
      return;
    }
    this.tempoConf = confidence;
    const ratio = Math.abs(p - this.period) / this.period;
    const octave = Math.abs(p / this.period - 2) < 0.06 || Math.abs(this.period / p - 2) < 0.06;
    if (octave) {
      // An octave estimate is tolerated for a while (tempo estimates flicker between octaves), but
      // if it persists for ~3 s the current grid was the wrong octave: re-lock.
      this.disagree = 0;
      if (++this.octave >= 6) this.lock(p, confidence, phaseTime, now);
      return;
    }
    this.octave = 0;
    if (ratio > this.o.resetRatio) this.disagree++;
    else this.disagree = 0;
    if (this.disagree >= 2) this.lock(p, confidence, phaseTime, now);
  }

  private lock(period: number, conf: number, phaseTime: number, now: number): void {
    this.period = period;
    this.tempoConf = conf;
    const k = Math.ceil((now - phaseTime) / period + 1e-9);
    this.next = phaseTime + k * period;
    this.index = 0;
    this.locked = true;
    this.disagree = 0;
    this.octave = 0;
    this.candidate = 0;
    this.support = [];
    this.matchedThisBeat = false;
  }

  /** An onset at audio time t with strength 0-1. */
  onOnset(t: number, strength: number): void {
    if (!this.locked || strength < 0.15) return;
    // Nearest grid beat: the upcoming one or the one before it.
    const prev = this.next - this.period;
    const target = Math.abs(t - this.next) < Math.abs(t - prev) ? this.next : prev;
    const e = t - target;
    if (Math.abs(e) > this.o.window * this.period) return;
    const w = Math.min(1, strength * 1.5);
    this.next += this.o.phaseGain * w * e;
    this.period += this.o.periodGain * w * e;
    if (target === prev) this.matchedThisBeat = true;
  }

  /**
   * Advance the grid to `now + lookahead`. Returns the beats whose time is <= now + lookahead
   * (scheduled: they may still be slightly in the future), each once.
   */
  advance(now: number, lookahead = 0): { time: number; index: number }[] {
    const out: { time: number; index: number }[] = [];
    if (!this.locked) return out;
    while (this.next <= now + lookahead) {
      out.push({ time: this.next, index: this.index });
      this.support.push(this.matchedThisBeat ? 1 : 0);
      if (this.support.length > 8) this.support.shift();
      this.matchedThisBeat = false;
      this.next += this.period;
      this.index++;
    }
    return out;
  }

  reset(): void {
    this.locked = false;
    this.candidate = 0;
    this.next = NaN;
    this.period = 0;
    this.support = [];
  }
}

/**
 * Comb phase search: the offset (0..period) whose grid collects the most onset-envelope energy
 * over the recent history. Returns a time on the beat grid.
 */
export function combPhase(env: ArrayLike<number>, envTimes: ArrayLike<number>, period: number): number {
  const n = env.length;
  if (n === 0) return 0;
  const steps = 64;
  const tEnd = envTimes[n - 1]!;
  let best = 0;
  let bestS = -1;
  for (let s = 0; s < steps; s++) {
    const off = (s / steps) * period;
    let score = 0;
    for (let i = 0; i < n; i++) {
      const d = (((tEnd - off - envTimes[i]!) % period) + period) % period;
      const dist = Math.min(d, period - d) / period;
      score += env[i]! * Math.exp(-0.5 * (dist / 0.03) ** 2);
    }
    if (score > bestS) {
      bestS = score;
      best = off;
    }
  }
  // Refine the winner on a fine grid around it.
  let fine = best;
  for (let d = -0.5; d <= 0.5; d += 0.05) {
    const off = best + (d / steps) * period;
    let score = 0;
    for (let i = 0; i < n; i++) {
      const x = (((tEnd - off - envTimes[i]!) % period) + period) % period;
      const dist = Math.min(x, period - x) / period;
      score += env[i]! * Math.exp(-0.5 * (dist / 0.03) ** 2);
    }
    if (score > bestS) {
      bestS = score;
      fine = off;
    }
  }
  return tEnd - fine;
}
