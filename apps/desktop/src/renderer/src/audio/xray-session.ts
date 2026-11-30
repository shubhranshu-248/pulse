import {
  createFeatureBus,
  createRingBuffer,
  type FeatureEvent,
  type FromWorker,
  type LiveFeatureBus,
  type LiveState,
  type RingBufferHandle,
  type SignalFrame,
  type SongAnalysis,
} from '@pulse/engine';
import workletUrl from './capture.worklet?worker&url';
import LiveWorker from './live.worker?worker';
import AnalyseWorker from './analyse.worker?worker';
import type { AnalyseReply } from './analyse.worker';

export type SourceKind = 'file' | 'mic' | 'tab';

export interface XrayStats {
  source: SourceKind | null;
  sourceName: string;
  sampleRate: number;
  /** AudioContext output + base latency (ms) - what the speakers add after rendering. */
  outputLatencyMs: number;
  baseLatencyMs: number;
  /** Newest captured sample minus newest analysed frame (ms). */
  backlogMs: number;
  /** Worker time per batch (ms, smoothed). */
  analysisMs: number;
  skippedSamples: number;
  /** Seconds from source start to beat lock (NaN until locked). */
  lockSec: number;
  /** Live predicted beats vs offline beats of the same file (song time, last 32 beats). */
  liveVsOffline: { n: number; meanMs: number; meanAbsMs: number; maxAbsMs: number; offGrid: number } | null;
  offline: {
    status: 'idle' | 'running' | 'done' | 'error';
    fraction: number;
    stage: string;
    ms: number;
    error?: string;
  };
  error: string;
}

/** Everything the X-RAY canvas draws, on the AudioContext clock. */
export interface XrayHistory {
  events: FeatureEvent[];
  frames: SignalFrame[];
}

const HISTORY_SEC = 12;

/**
 * One listening session for the Engine workspace: AudioContext + capture worklet + SAB ring +
 * live analysis worker, plus the offline analyser for files. Sources: a local file (played and
 * analysed), the microphone, or tab / system audio.
 */
export class XraySession {
  readonly bus: LiveFeatureBus = createFeatureBus(HISTORY_SEC);
  readonly history: XrayHistory = { events: [], frames: [] };
  state: LiveState | null = null;
  analysis: SongAnalysis | null = null;
  /** AudioContext time at which song time 0 plays (file source). */
  songStart = 0;
  stats: XrayStats;
  private readonly ctx: AudioContext;
  private readonly node: AudioWorkletNode;
  private readonly worker: Worker;
  private readonly ring: RingBufferHandle;
  private source: AudioNode | null = null;
  private stream: MediaStream | null = null;
  private sourceStart = 0;
  private analyseWorker: Worker | null = null;
  private readonly diffs: (number | null)[] = [];
  private readonly listeners = new Set<() => void>();

  private constructor(ctx: AudioContext, node: AudioWorkletNode) {
    this.ctx = ctx;
    this.node = node;
    this.ring = createRingBuffer(1 << 17, ctx.sampleRate);
    node.port.postMessage({ type: 'ring', ring: this.ring });
    this.worker = new LiveWorker();
    this.worker.onmessage = (e: MessageEvent<FromWorker>) => this.onWorker(e.data);
    this.worker.postMessage({ type: 'start', ring: this.ring, lookaheadSec: 0.1 });
    this.stats = {
      source: null,
      sourceName: '',
      sampleRate: ctx.sampleRate,
      outputLatencyMs: 0,
      baseLatencyMs: 0,
      backlogMs: 0,
      analysisMs: 0,
      skippedSamples: 0,
      lockSec: NaN,
      liveVsOffline: null,
      offline: { status: 'idle', fraction: 0, stage: '', ms: 0 },
      error: '',
    };
  }

  static async create(): Promise<XraySession> {
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    await ctx.audioWorklet.addModule(workletUrl);
    const node = new AudioWorkletNode(ctx, 'pulse-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 2,
      channelCountMode: 'explicit',
    });
    // The worklet must be pulled by the graph to run: route it into a silent gain.
    const sink = ctx.createGain();
    sink.gain.value = 0;
    node.connect(sink).connect(ctx.destination);
    return new XraySession(ctx, node);
  }

  get context(): AudioContext {
    return this.ctx;
  }

  /** Subscribe to stats / source changes (the React panels re-render on these). */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }

  /** The AudioContext time being HEARD right now (output latency compensated, P1). */
  heardTime(): number {
    const ts = this.ctx.getOutputTimestamp();
    if (ts.contextTime !== undefined && ts.performanceTime !== undefined && ts.contextTime > 0) {
      return ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
    }
    return this.ctx.currentTime - (this.ctx.outputLatency || 0);
  }

  async playFile(
    name: string,
    bytes: ArrayBuffer,
    opts: { offsetSec?: number | undefined; mute?: boolean | undefined } = {},
  ): Promise<void> {
    await this.ctx.resume();
    const buffer = await this.ctx.decodeAudioData(bytes);
    this.stopSource();
    this.startOffline(buffer);
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    const gain = this.ctx.createGain();
    gain.gain.value = opts.mute ? 0 : 1;
    src.connect(this.node);
    src.connect(gain).connect(this.ctx.destination);
    const offset = Math.max(0, Math.min(buffer.duration - 1, opts.offsetSec ?? 0));
    const when = this.ctx.currentTime + 0.05;
    src.start(when, offset);
    this.songStart = when - offset;
    src.onended = () => {
      if (this.source === src) this.emit();
    };
    this.begin('file', name, src);
  }

  async useMic(): Promise<void> {
    await this.ctx.resume();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    this.useStream('mic', stream.getAudioTracks()[0]?.label || 'Microphone', stream);
  }

  async useTabAudio(): Promise<void> {
    await this.ctx.resume();
    const stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
    for (const v of stream.getVideoTracks()) v.stop();
    if (stream.getAudioTracks().length === 0)
      throw new Error('No audio track: system audio capture is not available here');
    this.useStream('tab', 'System audio', stream);
  }

  private useStream(kind: SourceKind, name: string, stream: MediaStream): void {
    this.stopSource();
    this.stream = stream;
    const src = this.ctx.createMediaStreamSource(stream);
    src.connect(this.node); // analysed only - never played back (no feedback)
    this.analysis = null;
    this.stats.offline = { status: 'idle', fraction: 0, stage: '', ms: 0 };
    this.begin(kind, name, src);
  }

  private begin(kind: SourceKind, name: string, node: AudioNode): void {
    this.source = node;
    this.sourceStart = this.ctx.currentTime;
    this.history.events = [];
    this.history.frames = [];
    this.diffs.length = 0;
    this.state = null;
    this.worker.postMessage({ type: 'reset' });
    Object.assign(this.stats, {
      source: kind,
      sourceName: name,
      lockSec: NaN,
      liveVsOffline: null,
      error: '',
      skippedSamples: 0,
    });
    this.emit();
  }

  stopSource(): void {
    if (this.source instanceof AudioBufferSourceNode) {
      try {
        this.source.stop();
      } catch {
        // already stopped
      }
    }
    this.source?.disconnect();
    this.source = null;
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    this.stream = null;
    this.analyseWorker?.terminate();
    this.analyseWorker = null;
    this.stats.source = null;
    this.emit();
  }

  private startOffline(buffer: AudioBuffer): void {
    this.analysis = null;
    this.analyseWorker?.terminate();
    const w = new AnalyseWorker();
    this.analyseWorker = w;
    this.stats.offline = { status: 'running', fraction: 0, stage: 'frames', ms: 0 };
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) =>
      buffer.getChannelData(i).slice(),
    );
    w.onmessage = (e: MessageEvent<AnalyseReply>) => {
      const m = e.data;
      if (m.type === 'progress') Object.assign(this.stats.offline, { fraction: m.fraction, stage: m.stage });
      else if (m.type === 'done') {
        this.analysis = m.analysis;
        this.stats.offline = { status: 'done', fraction: 1, stage: 'done', ms: m.ms };
        w.terminate();
      } else {
        this.stats.offline = { status: 'error', fraction: 0, stage: '', ms: 0, error: m.message };
        w.terminate();
      }
      this.emit();
    };
    w.postMessage(
      { channels, sampleRate: buffer.sampleRate },
      channels.map((c) => c.buffer),
    );
  }

  private onWorker(m: FromWorker): void {
    if (m.type === 'error') {
      this.stats.error = m.message;
      this.emit();
      return;
    }
    this.state = m.state;
    for (const f of m.frames) {
      this.bus.pushFrame(f);
      this.history.frames.push(f);
    }
    for (const e of m.events) {
      this.bus.publish(e);
      this.history.events.push(e);
      if (e.type === 'beat') this.compareBeat(e.time);
    }
    const cutoff = m.state.time - HISTORY_SEC;
    while (this.history.frames.length && (this.history.frames[0]?.time ?? Infinity) < cutoff)
      this.history.frames.shift();
    while (this.history.events.length && (this.history.events[0]?.time ?? Infinity) < cutoff)
      this.history.events.shift();
    const s = this.stats;
    s.backlogMs = m.backlogMs;
    s.analysisMs = s.analysisMs * 0.95 + m.analysisMs * 0.05;
    s.skippedSamples += m.skipped;
    s.outputLatencyMs = (this.ctx.outputLatency || 0) * 1000;
    s.baseLatencyMs = (this.ctx.baseLatency || 0) * 1000;
    if (Number.isNaN(s.lockSec) && m.state.locked) s.lockSec = m.state.time - this.sourceStart;
  }

  /** Live beat (audio clock) vs the nearest offline beat of the same file (song time). */
  private compareBeat(ctxTime: number): void {
    const a = this.analysis;
    if (!a || this.stats.source !== 'file' || a.beats.length === 0) return;
    const t = ctxTime - this.songStart;
    let lo = 0;
    let hi = a.beats.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((a.beats[mid] ?? Infinity) < t) lo = mid + 1;
      else hi = mid;
    }
    const near = [a.beats[lo - 1], a.beats[lo]].filter((x): x is number => x !== undefined);
    const best = near.reduce((b, x) => (Math.abs(x - t) < Math.abs(b - t) ? x : b));
    const d = t - best;
    // > 100 ms from every offline beat = off the grid (wrong octave or phase) - counted, not averaged.
    this.diffs.push(Math.abs(d) > 0.1 ? null : d * 1000);
    if (this.diffs.length > 32) this.diffs.shift();
    const hits = this.diffs.filter((x): x is number => x !== null);
    const n = hits.length;
    this.stats.liveVsOffline = {
      n,
      meanMs: n ? hits.reduce((x, y) => x + y, 0) / n : NaN,
      meanAbsMs: n ? hits.reduce((x, y) => x + Math.abs(y), 0) / n : NaN,
      maxAbsMs: n ? Math.max(...hits.map(Math.abs)) : NaN,
      offGrid: this.diffs.length - n,
    };
  }

  dispose(): void {
    this.stopSource();
    this.worker.postMessage({ type: 'stop' });
    this.worker.terminate();
    void this.ctx.close();
  }
}
