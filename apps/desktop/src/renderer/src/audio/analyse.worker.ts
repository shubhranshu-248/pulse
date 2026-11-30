/** Offline analysis worker: decoded channels in, song.analysis.json out (Studio path, X-RAY files). */
import { analyseSong, type SongAnalysis } from '@pulse/engine';

export type AnalyseRequest = { channels: Float32Array[]; sampleRate: number };
export type AnalyseReply =
  | { type: 'progress'; fraction: number; stage: string }
  | { type: 'done'; analysis: SongAnalysis; ms: number }
  | { type: 'error'; message: string };

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<AnalyseRequest>) => void) | null;
  postMessage(m: AnalyseReply): void;
};

scope.onmessage = (e) => {
  try {
    const t0 = performance.now();
    const analysis = analyseSong(e.data, {
      onProgress: (fraction, stage) => scope.postMessage({ type: 'progress', fraction, stage }),
    });
    scope.postMessage({ type: 'done', analysis, ms: performance.now() - t0 });
  } catch (err) {
    scope.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
