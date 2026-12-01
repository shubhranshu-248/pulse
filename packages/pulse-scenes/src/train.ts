import type { FeatureFrame } from './features';

/**
 * The COLUMNS bar train (ADR-012, owner request 1 Dec 2026). Each bar is one moment of the song:
 * the newest bar enters at the right edge and the whole row glides left along the timeline, so
 * the screen shows the last few seconds as a moving train of bars.
 *
 * - One slot = one eighth note when the beat is confident (bars line up with the music), else a
 *   calm fixed rate. The rate is smoothed and the position integrated, so the speed never jumps.
 * - A slot's height is the loudest moment inside it (a kick is never missed), with a 30 ms attack
 *   on the entering bar so it grows instead of popping. Finished slots are frozen.
 * - Deterministic: the state depends only on the frames fed in order (Studio = Live = same code).
 */
export const TRAIN_FALLBACK_RATE = 3; // slots per second when the tempo is unsure
export const TRAIN_MIN_RATE = 2;
export const TRAIN_MAX_RATE = 6;
const RATE_TAU = 2; // s: tempo changes ease the speed over a couple of seconds
const RANGE = 0.42; // display range below the following peak (same feel as the old spectrum)

export function trainRate(f: Pick<FeatureFrame, 'bpm' | 'confident'>): number {
  if (!f.confident || !(f.bpm > 0)) return TRAIN_FALLBACK_RATE;
  return Math.min(TRAIN_MAX_RATE, Math.max(TRAIN_MIN_RATE, (2 * f.bpm) / 60));
}

/** Loudness of one frame, 0-1: overall energy + the spectrum level + a little kick punch. */
export function frameLoudness(f: Pick<FeatureFrame, 'energy' | 'bands' | 'kick' | 'confident'>): number {
  let sum = 0;
  for (const v of f.bands) sum += v;
  const mean = f.bands.length > 0 ? sum / f.bands.length : 0;
  const punch = f.confident ? 0.2 * f.kick : 0;
  return Math.min(1, 0.5 * f.energy + 0.5 * mean + punch);
}

export class BarTrain {
  /** levels[0] = oldest (left) ... levels[bars] = the entering bar (right). 0-1. */
  readonly levels: Float32Array;
  private pos = 0;
  private rate = TRAIN_FALLBACK_RATE;
  private slotMax = 0;
  private cur = 0;
  private peak = 0.6;
  private started = false;

  constructor(readonly bars: number) {
    this.levels = new Float32Array(bars + 1);
  }

  /** 0-1: how far the row has glided into the current slot (sub-pixel smooth scroll). */
  get scroll(): number {
    return this.pos - Math.floor(this.pos);
  }

  /** Advance by one frame. dt is clamped by the caller (seek / first frame). */
  step(f: FeatureFrame, dt: number): void {
    const raw = frameLoudness(f);
    const target = trainRate(f);
    if (!this.started) {
      this.rate = target;
      this.started = true;
    } else {
      this.rate += (target - this.rate) * (1 - Math.exp(-dt / RATE_TAU));
    }
    // Peak follows fast up, slowly down: quiet songs still fill the stage, loud ones don't clip.
    this.peak += (raw - this.peak) * (raw > this.peak ? 1 - Math.exp(-dt / 0.3) : 1 - Math.exp(-dt / 6));
    const x = Math.max(0, (raw - (this.peak - RANGE)) / RANGE);
    const shown = Math.min(1, (1 - Math.exp(-1.6 * x ** 1.2)) / (1 - Math.exp(-1.6 * 1.25)));

    const before = Math.floor(this.pos);
    this.pos += this.rate * dt;
    const crossed = Math.floor(this.pos) - before;
    if (crossed > 0) {
      // Freeze the finished slot, shift the row left; slots skipped by a long frame repeat it.
      const n = Math.min(crossed, this.bars + 1);
      this.levels.copyWithin(0, n);
      for (let i = this.bars + 1 - n; i < this.bars; i++) this.levels[i] = this.cur;
      this.slotMax = 0;
      this.cur = 0;
    }
    this.slotMax = Math.max(this.slotMax, shown);
    this.cur += (this.slotMax - this.cur) * (1 - Math.exp(-dt / 0.03));
    this.levels[this.bars] = this.cur;
  }
}
