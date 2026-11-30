import { LiveAnalyser } from './live-analyser';
import type { FromWorker, ToWorker } from './protocol';
import { RingReader } from './ring-buffer';

/** The minimum a worker scope must offer (DedicatedWorkerGlobalScope or a test double). */
export interface WorkerScopeLike {
  postMessage(message: FromWorker): void;
  onmessage: ((e: { data: ToWorker }) => void) | null;
}

/**
 * Body of the live analysis worker: polls the ring buffer every few ms, analyses every complete
 * hop and posts one update per poll. The desktop worker entry just calls this with `self`.
 */
export function runLiveWorker(scope: WorkerScopeLike, pollMs = 4): void {
  let reader: RingReader | null = null;
  let analyser: LiveAnalyser | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let block = new Float32Array(0);
  let lookahead = 0.1;

  const poll = (): void => {
    timer = setTimeout(poll, pollMs);
    if (!reader || !analyser) return;
    // Never fall more than 0.5 s behind: skip ahead (and report it) rather than lag forever.
    const skipped = reader.catchUp(Math.round(reader.sampleRate * 0.5));
    const avail = reader.available();
    if (avail < 128) return;
    if (block.length !== avail) block = new Float32Array(avail);
    if (!reader.copy(reader.position, block)) {
      reader.position = reader.written;
      return;
    }
    const t0 = performance.now();
    const start = reader.timeOf(reader.position);
    reader.position += avail;
    const u = analyser.push(block, start);
    const newest = reader.timeOf(reader.written);
    scope.postMessage({
      type: 'update',
      events: u.events,
      frames: u.frames,
      state: u.state,
      backlogMs: (newest - u.state.time) * 1000,
      analysisMs: performance.now() - t0,
      skipped,
    });
  };

  scope.onmessage = (e) => {
    const m = e.data;
    try {
      if (m.type === 'start') {
        reader = new RingReader(m.ring);
        reader.position = reader.written;
        lookahead = m.lookaheadSec ?? 0.1;
        analyser = new LiveAnalyser(m.ring.sampleRate, { lookaheadSec: lookahead });
        if (!timer) poll();
      } else if (m.type === 'reset') {
        if (reader) {
          reader.position = reader.written;
          analyser = new LiveAnalyser(reader.sampleRate, { lookaheadSec: lookahead });
        }
      } else {
        if (timer) clearTimeout(timer);
        timer = null;
        reader = null;
        analyser = null;
      }
    } catch (err) {
      scope.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  };
}
