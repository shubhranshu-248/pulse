import type { FeatureEvent, SignalFrame } from '../bus';
import type { RingBufferHandle } from './ring-buffer';
import type { LiveState } from './live-analyser';

/** Messages from the page to the live analysis worker. */
export type ToWorker =
  { type: 'start'; ring: RingBufferHandle; lookaheadSec?: number } | { type: 'reset' } | { type: 'stop' };

/** Messages from the live analysis worker to the page. */
export type FromWorker =
  | {
      type: 'update';
      events: FeatureEvent[];
      frames: SignalFrame[];
      state: LiveState;
      /** How far the newest analysed frame trails the newest captured sample (ms). */
      backlogMs: number;
      /** Worker time spent analysing this batch (ms). */
      analysisMs: number;
      /** Samples dropped because the worker fell behind (should stay 0). */
      skipped: number;
    }
  | { type: 'error'; message: string };

/** Messages from the AudioWorklet node's port (capture health). */
export interface CaptureStats {
  type: 'stats';
  /** Blocks seen with more than one input channel (downmixed). */
  channels: number;
}
