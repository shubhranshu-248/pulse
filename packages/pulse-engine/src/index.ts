/**
 * pulse-engine - the listening engine (CLAUDE.md 8.1). One frame pipeline, two paths:
 * analyseSong() for Studio (song.analysis.json) and LiveAnalyser for Live (worker + ring buffer).
 */
export { ENGINE_VERSION } from './version';
export * from './bus';
export {
  ANALYSIS,
  BAND_COUNT,
  DRUM_BANDS,
  FrameAnalyser,
  analyseFrames,
  analysisFrameRate,
  centroidToUnit,
  frameTime,
  rmsToUnit,
} from './frame';
export type { FrameFeatures } from './frame';
export { OnsetDetector, pickOnsets } from './onsets';
export type { Onset, PeakOptions } from './onsets';
export { estimateTempo, tempoCurve, TEMPO_MAX_BPM, TEMPO_MIN_BPM } from './tempo';
export type { TempoEstimate } from './tempo';
export { trackBeats } from './beats';
export type { BeatTrack } from './beats';
export { beatAccents, downbeatPhase } from './downbeats';
export { PITCH_CLASSES, accumulateChroma, estimateKey } from './key';
export type { KeyEstimate, Mode, PitchClass } from './key';
export { findDrops, findSections, footeNovelty } from './sections';
export type { Section } from './sections';
export { LOW_BEAT_CONFIDENCE, ONSET_BIAS_SEC, analyseSong, downmix } from './analyse';
export type { AnalyseInput, AnalyseOptions } from './analyse';
export {
  ANALYSIS_SCHEMA_VERSION,
  SongAnalysisSchema,
  packRows,
  parseSongAnalysis,
  unpackRows,
} from './schema';
export type { SongAnalysis } from './schema';
export { RingReader, RingWriter, createRingBuffer } from './live/ring-buffer';
export type { RingBufferHandle } from './live/ring-buffer';
export { BeatPredictor, combPhase } from './live/predictor';
export type { PredictorState } from './live/predictor';
export { LiveAnalyser } from './live/live-analyser';
export type { LiveOptions, LiveState, LiveUpdate } from './live/live-analyser';
export { runLiveWorker } from './live/worker-loop';
export type { WorkerScopeLike } from './live/worker-loop';
export type { CaptureStats, FromWorker, ToWorker } from './live/protocol';
