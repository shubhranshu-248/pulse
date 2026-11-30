/**
 * pulse-engine - the listening engine (P2). P1 ships only the shared contract (CLAUDE.md
 * Sections 8.1, 9, 10) so the desktop shell and later phases build against stable types.
 */
export const ENGINE_VERSION = '0.1.0';

/** Discrete musical events published on the feature bus. */
export type FeatureEventType = 'onset' | 'kick' | 'snare' | 'hat' | 'beat' | 'downbeat' | 'section' | 'drop';
/** Continuous signals sampled on the feature bus. */
export type FeatureSignal = 'energy' | 'centroid' | 'bands' | 'chroma';

export interface FeatureEvent {
  readonly type: FeatureEventType;
  /** Seconds on the AudioContext clock (Live) or n / fps (Studio deterministic clock). */
  readonly time: number;
  /** 0-1 strength; beats also carry the tracker confidence here. */
  readonly strength: number;
}

export type Unsubscribe = () => void;

/** Section 10: every timestamp is on the audio clock; Studio drives the same bus from frame time. */
export interface FeatureBus {
  subscribe(type: FeatureEventType, handler: (event: FeatureEvent) => void): Unsubscribe;
  sample(signal: 'energy' | 'centroid', audioTime: number): number;
  sample(signal: 'bands' | 'chroma', audioTime: number): Float32Array;
}

/** Analysis frame settings (8.1): 2048-sample Hann window, 512 hop. */
export const ANALYSIS = { windowSize: 2048, hopSize: 512, minOnsetGapSec: 0.03 } as const;

/** Frames per second of analysis for a sample rate (~86 at 44.1 kHz, ~94 at 48 kHz). */
export function analysisFrameRate(sampleRate: number): number {
  if (!(sampleRate > 0)) throw new RangeError('sampleRate must be positive');
  return sampleRate / ANALYSIS.hopSize;
}
