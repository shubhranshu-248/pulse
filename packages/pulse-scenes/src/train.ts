import type { FeatureFrame } from './features';

/**
 * The COLUMNS bar train (ADR-012, owner request 1 Dec 2026). Each bar is one moment of the song:
 * the newest bar enters at the right edge and the whole row glides left along the timeline, so
 * the screen shows the last few seconds as a moving train of bars.
 *
 * - One slot = one eighth note when the beat is confident (bars line up with the music), else a
 *   calm fixed rate. The rate is smoothed and the position integrated, so the speed never jumps.
 * - A slot's height is the loudest moment inside it (a kick is never missed): the sustained body,
 *   mapped inside the song's own range (squared), plus the beat grid on top - beats stand tall,
 *   the bars between them sit low-to-mid. Silent slots (song end) stay empty. 30 ms attack on the entering bar; finished slots freeze.
 * - Deterministic: the state depends only on the frames fed in order (Studio = Live = same code).
 */
export const TRAIN_FALLBACK_RATE = 3; // slots per second when the tempo is unsure
export const TRAIN_MIN_RATE = 2;
export const TRAIN_MAX_RATE = 6;
const RATE_TAU = 2; // s: tempo changes ease the speed over a couple of seconds
const MIN_RANGE = 0.12; // never stretch near-silence into full-height bars

export function trainRate(f: Pick<FeatureFrame, 'bpm' | 'confident'>): number {
  if (!f.confident || !(f.bpm > 0)) return TRAIN_FALLBACK_RATE;
  return Math.min(TRAIN_MAX_RATE, Math.max(TRAIN_MIN_RATE, (2 * f.bpm) / 60));
}

/** Body of one frame, 0-1: overall energy + the spectrum level (the sustained part). */
export function frameBody(f: Pick<FeatureFrame, 'energy' | 'bands'>): number {
  let sum = 0;
  for (const v of f.bands) sum += v;
  const mean = f.bands.length > 0 ? sum / f.bands.length : 0;
  return Math.min(1, Math.max(0, 0.5 * f.energy + 0.5 * mean));
}

/**
 * Hit of one frame, 0-1: the beat grid when the beat is confident (downbeat strongest), plain
 * onsets otherwise. Not the kick detector: on bass-heavy songs the bass line triggers it every
 * ~0.13 s, so every slot got a hit and the row read as a wall (Card 19 round 3). Squared, so the
 * slot after a beat keeps little of it: beat slots stand tall, the ones between sit lower.
 */
export function frameHit(f: Pick<FeatureFrame, 'beat' | 'downbeat' | 'onset' | 'confident'>): number {
  return f.confident ? Math.max(0.85 * f.beat * f.beat, f.downbeat * f.downbeat) : 0.5 * f.onset;
}

/** Below this body (and with no hit) the music has stopped: the slot stays empty. */
export const SILENCE = 0.02;

export class BarTrain {
  /** levels[0] = oldest (left) ... levels[bars] = the entering bar (right). 0-1. */
  readonly levels: Float32Array;
  private pos = 0;
  private rate = TRAIN_FALLBACK_RATE;
  private slotMax = -1;
  private cur = 0;
  private lo = 0;
  private hi = 0.5;
  private started = false;

  constructor(readonly bars: number) {
    // -1 = no bar yet (the train is still arriving from the right): drawn as nothing.
    this.levels = new Float32Array(bars + 1).fill(-1);
  }

  /** 0-1: how far the row has glided into the current slot (sub-pixel smooth scroll). */
  get scroll(): number {
    return this.pos - Math.floor(this.pos);
  }

  /** Advance by one frame. dt is clamped by the caller (seek / first frame). */
  step(f: FeatureFrame, dt: number): void {
    const body = frameBody(f);
    const target = trainRate(f);
    if (!this.started) {
      this.rate = target;
      this.started = true;
    } else {
      this.rate += (target - this.rate) * (1 - Math.exp(-dt / RATE_TAU));
    }
    // The song's own range: ceiling follows loud parts fast and lets go slowly, floor the reverse.
    // Bodies are mapped inside it with a curve, so sustained parts sit low-to-mid and the drums
    // stand out - a skyline, not a wall (Card 19 look note).
    const fast = 1 - Math.exp(-dt / 0.4);
    this.hi += (body - this.hi) * (body > this.hi ? fast : 1 - Math.exp(-dt / 8));
    // The floor rises very slowly, so a long loud chorus keeps its height instead of sinking.
    this.lo += (body - this.lo) * (body < this.lo ? fast : 1 - Math.exp(-dt / 12));
    const range = Math.max(MIN_RANGE, this.hi - this.lo);
    const bodyN = Math.min(1, Math.max(0, (body - this.lo) / range));
    const hit = frameHit(f);
    // Body sits low-to-mid (squared curve inside the song's range, plus a little of the absolute
    // level so a fade-out lowers the bars gently instead of leaving equal stubs); beats on top.
    const silent = body < SILENCE && hit < 0.05;
    const shown = silent
      ? -1
      : f.confident
        ? Math.min(1, 0.03 + 0.12 * body + 0.38 * bodyN ** 2 + 0.47 * hit)
        : Math.min(1, 0.03 + 0.12 * body + 0.65 * bodyN ** 2 + 0.2 * hit);

    const before = Math.floor(this.pos);
    this.pos += this.rate * dt;
    const crossed = Math.floor(this.pos) - before;
    if (crossed > 0) {
      // Freeze the finished slot, shift the row left; slots skipped by a long frame repeat it.
      const n = Math.min(crossed, this.bars + 1);
      this.levels.copyWithin(0, n);
      const frozen = this.slotMax < 0 ? -1 : this.cur;
      for (let i = this.bars + 1 - n; i < this.bars; i++) this.levels[i] = frozen;
      this.slotMax = -1;
      this.cur = 0;
    }
    this.slotMax = Math.max(this.slotMax, shown);
    if (this.slotMax < 0) {
      // Nothing audible in this slot yet (song end, silence): draw nothing.
      this.cur = 0;
      this.levels[this.bars] = -1;
      return;
    }
    this.cur += (this.slotMax - this.cur) * (1 - Math.exp(-dt / 0.03));
    this.levels[this.bars] = this.cur;
  }
}
