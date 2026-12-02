import { ENGINE_VERSION, createAnalysisBus, type SongAnalysis } from '@pulse/engine';
import {
  DEFAULT_POST,
  RENDER_VERSION,
  RenderCore,
  StudioFrameRenderer,
  flashReport,
  measureFrame,
  type FlashReport,
  type FrameLight,
  type PostParams,
  type RenderableScene,
} from '@pulse/render';
import { FeatureSnapshotter, SyncScene, accentLinear, createScene, type SceneId } from '@pulse/scenes';
import {
  bandingReport,
  clickTimes,
  createManifest,
  detectClicks,
  detectFlashes,
  eta,
  masterBitrate,
  synthClickTrack,
  syncReport,
  wavBytes,
  type BandingReport,
  type Codec,
  type EncoderName,
  type RenderManifest,
  type SyncReport,
} from '@pulse/studio';
import AnalyseWorker from '../audio/analyse.worker?worker';
import type { AnalyseReply } from '../audio/analyse.worker';
import { bandingTimes, normaliseLevels, type EncoderReport, type StudioApi } from '../../../shared/studio';

export interface StudioProgress {
  phase: 'encoders' | 'decode' | 'analyse' | 'render' | 'encode' | 'verify' | 'done';
  fraction: number;
  frame?: number;
  frames?: number;
  /** Rendered frames per second (wall clock). */
  rate?: number;
  etaSec?: number;
  line: string;
}

export interface RenderRequest {
  song: string;
  scene: SceneId;
  seed: number;
  width: number;
  height: number;
  fps: number;
  codec: Codec | 'auto';
  supersamples: number;
  /** Render only the first N seconds (0 = whole song). */
  seconds: number;
}

export interface StudioResult {
  ok: boolean;
  file: string;
  manifest: RenderManifest | null;
  encoder: EncoderName;
  renderSec: number;
  framesPerSec: number;
  frames: number;
  bytes: number;
  flash: FlashReport;
  banding: { worst: BandingReport | null; frames: BandingReport[] };
  sync?: SyncReport;
  gpu: string;
  analysisMs?: number;
  problems: string[];
}

const OUTRO_FADE_SEC = 2;
/** Flash measurement grid step (px): every 8th pixel of a 4K frame = 480 x 270 samples. */
const FLASH_STEP = 8;

export function chooseEncoder(r: EncoderReport, codec: Codec | 'auto'): EncoderName {
  const ok = r.tests.filter((t) => t.ok).map((t) => t.encoder);
  const pick =
    codec === 'auto'
      ? ok[0]
      : ok.find((e) => (codec === 'hevc' ? e.startsWith('hevc') : e.startsWith('av1') || e === 'libsvtav1'));
  if (!pick)
    throw new Error(
      `No working ${codec === 'auto' ? '' : `${codec} `}10-bit encoder (self-test: ${r.tests.map((t) => `${t.encoder} ${t.ok ? 'ok' : 'failed'}`).join(', ') || 'none found'})`,
    );
  return pick;
}

export const codecOf = (e: EncoderName): Codec => (e.startsWith('hevc') ? 'hevc' : 'av1');

export function analyseInWorker(
  channels: Float32Array[],
  sampleRate: number,
  onProgress: (f: number, stage: string) => void,
): Promise<{ analysis: SongAnalysis; ms: number }> {
  return new Promise((ok, fail) => {
    const w = new AnalyseWorker();
    w.onmessage = (e: MessageEvent<AnalyseReply>) => {
      const m = e.data;
      if (m.type === 'progress') onProgress(m.fraction, m.stage);
      else {
        w.terminate();
        if (m.type === 'done') ok({ analysis: m.analysis, ms: m.ms });
        else fail(new Error(m.message));
      }
    };
    w.postMessage(
      { channels, sampleRate },
      channels.map((c) => c.buffer),
    );
  });
}

/** x2bgr10le bytes -> a sparse 0-1 RGBA sample for the flash detector. */
export function flashSample(bytes: Uint8Array, w: number, h: number): FrameLight {
  const sw = Math.floor(w / FLASH_STEP);
  const sh = Math.floor(h / FLASH_STEP);
  const rgba = new Float32Array(sw * sh * 4);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let y = 0; y < sh; y++)
    for (let x = 0; x < sw; x++) {
      const v = dv.getUint32((y * FLASH_STEP * w + x * FLASH_STEP) * 4, true);
      const o = (y * sw + x) * 4;
      rgba[o] = (v & 1023) / 1023;
      rgba[o + 1] = ((v >>> 10) & 1023) / 1023;
      rgba[o + 2] = ((v >>> 20) & 1023) / 1023;
      rgba[o + 3] = 1;
    }
  return measureFrame(rgba, sw, sh, 1, 1);
}

interface LoopSpec {
  device: GPUDevice;
  api: StudioApi;
  scene: RenderableScene;
  core: RenderCore;
  width: number;
  height: number;
  fps: number;
  frames: number;
  supersamples: number;
  shutter: number;
  encoder: EncoderName;
  bitrateK: number;
  outName: string;
  audio: ({ audio: string } | { audioName: string }) & {
    audioWindow?: { start: number; fadeInSec: number; fadeOutSec: number };
  };
  step(t: number): Partial<PostParams>;
  onProgress(p: StudioProgress): void;
  shouldStop(): boolean;
}

/** Render frames 0..frames-1 into the FFmpeg helper (frame n+1 renders while n is written). */
async function renderLoop(s: LoopSpec): Promise<{ flash: FrameLight[]; renderSec: number; file: string }> {
  const studio = new StudioFrameRenderer(s.device, s.width, s.height);
  const file = await s.api.begin({
    encoder: s.encoder,
    width: s.width,
    height: s.height,
    fps: s.fps,
    bitrateK: s.bitrateK,
    frames: s.frames,
    outName: s.outName,
    ...s.audio,
  });
  const flash: FrameLight[] = [];
  const t0 = performance.now();
  let pending: Promise<void> = Promise.resolve();
  try {
    for (let n = 0; n < s.frames; n++) {
      if (s.shouldStop()) throw new Error('stopped');
      const { bytes, release } = await studio.renderFrame({
        core: s.core,
        scene: s.scene,
        frame: n,
        fps: s.fps,
        samples: s.supersamples,
        shutter: s.shutter,
        step: s.step,
      });
      flash.push(flashSample(bytes, s.width, s.height));
      await pending; // back-pressure: FFmpeg has taken frame n-1
      pending = s.api.frame(bytes); // the bytes are copied into the IPC message here
      release();
      if (n % 15 === 0 || n === s.frames - 1) {
        const el = (performance.now() - t0) / 1000;
        s.onProgress({
          phase: 'render',
          fraction: (n + 1) / s.frames,
          frame: n + 1,
          frames: s.frames,
          rate: (n + 1) / Math.max(el, 1e-3),
          etaSec: eta(n + 1, s.frames, el),
          line: `Rendering frame ${n + 1} / ${s.frames}`,
        });
      }
    }
    await pending;
  } catch (e) {
    await s.api.abort();
    studio.destroy();
    throw e;
  }
  studio.destroy();
  return { flash, renderSec: (performance.now() - t0) / 1000, file };
}

export async function checkBanding(api: StudioApi, name: string, times: number[], w: number, h: number) {
  const grey = await api.grabGrey(name, times, w, h);
  const frames = grey.map((g) => bandingReport(g, w, h));
  const worst = frames.reduce<BandingReport | null>(
    (m, r) => (!m || r.contoursPerMp > m.contoursPerMp ? r : m),
    null,
  );
  return { worst, frames };
}

export const stamp = (): string =>
  new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');

/** Studio render of a real song (8.3): one decode -> analysis -> frame-exact render -> encode -> verify. */
export async function runStudioRender(
  device: GPUDevice,
  gpu: string,
  api: StudioApi,
  req: RenderRequest,
  onProgress: (p: StudioProgress) => void,
  shouldStop: () => boolean = () => false,
): Promise<StudioResult> {
  onProgress({ phase: 'encoders', fraction: 0, line: 'Testing the encoders…' });
  const encoder = chooseEncoder(await api.encoders(), req.codec);
  onProgress({ phase: 'decode', fraction: 0, line: 'Decoding the song (FFmpeg)…' });
  const song = await api.prepare(req.song);
  const durationSec = song.durationSec;
  onProgress({ phase: 'analyse', fraction: 0, line: 'Analysing…' });
  const { analysis, ms: analysisMs } = await analyseInWorker(song.channels, song.sampleRate, (f, stage) =>
    onProgress({ phase: 'analyse', fraction: f, line: `Analysing (${stage})…` }),
  );
  const renderSeconds = req.seconds > 0 ? Math.min(req.seconds, durationSec) : durationSec;
  const frames = Math.floor(renderSeconds * req.fps);
  const codec = codecOf(encoder);
  const manifest = createManifest({
    songHash: song.hash,
    songFile: song.name,
    ledgerId: null,
    test: true,
    scene: req.scene,
    seed: req.seed,
    width: req.width,
    height: req.height,
    fps: req.fps,
    codec,
    supersamples: req.supersamples,
    engineVersion: ENGINE_VERSION,
    renderVersion: RENDER_VERSION,
    pulseCommit: await api.commit(),
  });
  const base = `${manifest.id}${req.seconds > 0 ? `-${Math.round(renderSeconds)}s` : ''}-${stamp()}`;
  await api.write(`${base}.analysis.json`, JSON.stringify(analysis));

  const bus = createAnalysisBus(analysis);
  const snap = new FeatureSnapshotter(bus);
  const core = new RenderCore(device);
  core.setTemporalAA(false);
  const scene = createScene(req.scene, { device, seed: req.seed });
  core.configure(req.width, req.height, 'ultra', scene);
  const key = analysis.keyConfidence > 0.2 ? analysis.key : null;
  // Only the true end of the song fades: a partial (--seconds) render stays comparable frame for
  // frame with the full render (R19 re-render check, Card 19).
  const fadeStart = durationSec - OUTRO_FADE_SEC;
  const step = (t: number): Partial<PostParams> => {
    bus.advanceTo(t);
    const f = snap.frame(t);
    const params = { intensity: 0.8, accent: accentLinear(key, analysis.mode, f.energy, f.centroid) };
    scene.update(f, params);
    // The outro fades to the base colour (7.5) over the last 2 s of the song.
    const fade = Math.min(1, Math.max(0, (t - fadeStart) / OUTRO_FADE_SEC));
    return { ...scene.post(f, params), fade, ditherBits: 10 };
  };
  let loop;
  try {
    loop = await renderLoop({
      device,
      api,
      scene,
      core,
      width: req.width,
      height: req.height,
      fps: req.fps,
      frames,
      supersamples: req.supersamples,
      shutter: manifest.shutter,
      encoder,
      bitrateK: manifest.bitrate,
      outName: `${base}.mp4`,
      audio: { audio: song.file },
      step,
      onProgress,
      shouldStop,
    });
  } finally {
    snap.dispose();
    scene.destroy();
    core.destroy();
  }
  onProgress({ phase: 'encode', fraction: 1, line: 'Finishing the encode…' });
  const fin = await api.finish();
  onProgress({ phase: 'verify', fraction: 0, line: 'Checking banding and flashes…' });
  const flash = flashReport(loop.flash, req.fps);
  const times = bandingTimes(renderSeconds, analysis.drops, analysis.sections);
  const banding = await checkBanding(api, fin.name, times, req.width, req.height);
  const done: RenderManifest = {
    ...manifest,
    outputs: [
      {
        kind: 'main',
        file: fin.name,
        encoder,
        bytes: fin.bytes,
        sha256: fin.sha256,
        renderSec: Math.round(loop.renderSec),
      },
    ],
  };
  await api.write(`${base}.manifest.json`, JSON.stringify(done, null, 2));
  const problems: string[] = [];
  if (!flash.pass) problems.push('flash detector failed (R12)');
  if (banding.worst && !banding.worst.pass)
    problems.push(`banding: ${banding.worst.contoursPerMp.toFixed(0)} contours/MP`);
  const result: StudioResult = {
    ok: problems.length === 0,
    file: fin.file,
    manifest: done,
    encoder,
    renderSec: loop.renderSec,
    framesPerSec: frames / loop.renderSec,
    frames,
    bytes: fin.bytes,
    flash,
    banding,
    gpu,
    analysisMs,
    problems,
  };
  await api.write(`${base}.report.json`, JSON.stringify({ ...result, flash: { ...flash } }, null, 1));
  onProgress({
    phase: 'done',
    fraction: 1,
    line: result.ok ? 'Done - all checks passed' : `Done - ${problems.join('; ')}`,
  });
  return result;
}

/**
 * A/V sync harness (O3, R18): a click track + the SYNC scene through the real render, encode and
 * mux; the MP4 is decoded and every flash must start within +-1 frame of its click.
 */
export async function runSyncTest(
  device: GPUDevice,
  gpu: string,
  api: StudioApi,
  o: {
    width: number;
    height: number;
    fps: number;
    codec: Codec | 'auto';
    supersamples: number;
    seconds: number;
    /**
     * Excerpt test (P5 Shorts): render song time [from, from + seconds) with the audio taken
     * through the same input seek the Short uses. 0 = from the start (P4 test).
     */
    from?: number;
  },
  onProgress: (p: StudioProgress) => void,
): Promise<StudioResult> {
  const encoder = chooseEncoder(await api.encoders(), o.codec);
  const seconds = o.seconds > 0 ? o.seconds : 10;
  const from = Math.max(0, o.from ?? 0);
  const clicks = clickTimes(from + seconds);
  const sr = 48000;
  const wavName = `sync-clicks-${from + seconds}s.wav`;
  await api.write(wavName, wavBytes(synthClickTrack(clicks, from + seconds, sr), sr));
  const core = new RenderCore(device);
  core.setTemporalAA(false);
  const scene = new SyncScene(device, clicks);
  core.configure(o.width, o.height, 'ultra', scene);
  const frames = Math.floor(seconds * o.fps);
  const base = `sync-${o.height}p${o.fps}-${codecOf(encoder)}${from > 0 ? `-from${from}` : ''}-${stamp()}`;
  const step = (t: number): Partial<PostParams> => {
    scene.update(t + from);
    return { ...DEFAULT_POST, ...scene.post(), ditherBits: 10 };
  };
  let loop;
  try {
    loop = await renderLoop({
      device,
      api,
      scene,
      core,
      width: o.width,
      height: o.height,
      fps: o.fps,
      frames,
      supersamples: o.supersamples,
      shutter: 0.5,
      encoder,
      bitrateK: masterBitrate(o.width, o.height, o.fps, codecOf(encoder)),
      outName: `${base}.mp4`,
      audio: {
        audioName: wavName,
        ...(from > 0 ? { audioWindow: { start: from, fadeInSec: 0, fadeOutSec: 0 } } : {}),
      },
      step,
      onProgress,
      shouldStop: () => false,
    });
  } finally {
    scene.destroy();
    core.destroy();
  }
  const fin = await api.finish();
  onProgress({ phase: 'verify', fraction: 0, line: 'Decoding the MP4 and matching flashes to clicks…' });
  const cap = await api.captureSync(fin.name, scene.square());
  const heard = detectClicks(cap.samples, cap.sampleRate);
  const seen = detectFlashes(normaliseLevels(cap.levels), o.fps, 0.1, 0.5);
  const sync = syncReport(heard, seen, o.fps);
  const flash = flashReport(loop.flash, o.fps);
  const problems: string[] = [];
  if (!sync.pass)
    problems.push(
      `sync: max ${sync.maxAbsErrorMs.toFixed(1)} ms (${sync.maxAbsErrorFrames.toFixed(2)} frames), missing ${sync.missing}, extra ${sync.extra}`,
    );
  const expected = clicks.filter((c) => c >= from && c < from + seconds - 0.05).length;
  if (heard.length !== expected)
    problems.push(`heard ${heard.length} of ${expected} clicks in the decoded audio`);
  const result: StudioResult = {
    ok: problems.length === 0,
    file: fin.file,
    manifest: null,
    encoder,
    renderSec: loop.renderSec,
    framesPerSec: frames / loop.renderSec,
    frames,
    bytes: fin.bytes,
    flash,
    banding: { worst: null, frames: [] },
    sync,
    gpu,
    problems,
  };
  await api.write(`${base}.report.json`, JSON.stringify({ ...result, levels: cap.levels.length }, null, 1));
  onProgress({
    phase: 'done',
    fraction: 1,
    line: result.ok ? 'Sync test passed' : `Sync test FAILED - ${problems.join('; ')}`,
  });
  return result;
}
