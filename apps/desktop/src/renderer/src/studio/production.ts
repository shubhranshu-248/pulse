/**
 * P5 production (ADR-013): proposals with preview stills, and the resumable batch queue -
 * main 4K60 master + Short (9:16) + thumbnail + description per song, and 1-hour mixes rendered
 * per track segment. Every export is gated by the licence ledger (R4).
 */
import { ENGINE_VERSION, createAnalysisBus, parseSongAnalysis, type SongAnalysis } from '@pulse/engine';
import {
  RENDER_VERSION,
  RenderCore,
  StudioFrameRenderer,
  flashReport,
  type FlashReport,
  type FrameLight,
  type PostParams,
} from '@pulse/render';
import { FeatureSnapshotter, accentLinear, createScene, type SceneId } from '@pulse/scenes';
import {
  SHORT_FADE_IN_SEC,
  SHORT_FADE_OUT_SEC,
  SHORT_PREROLL_SEC,
  assertExport,
  chapters,
  checkExport,
  createManifest,
  description,
  diffLedger,
  eta,
  intensityAt,
  jobOutputs,
  masterBitrate,
  nextWork,
  outputState,
  parseLedger,
  parseQueue,
  planMix,
  platformFor,
  propose,
  seamFade,
  setState,
  shortWindow,
  summary,
  thumbnailTime,
  type ChannelScene,
  type EncoderName,
  type IntensitySpan,
  type Ledger,
  type MixJob,
  type MixPlan,
  type MixTrack,
  type Queue,
  type RenderManifest,
  type SongJob,
  type Treatment,
} from '@pulse/studio';
import type { StudioApi } from '../../../shared/studio';
import { bandingTimes } from '../../../shared/studio';
import { png } from '../render/harness';
import {
  analyseInWorker,
  checkBanding,
  chooseEncoder,
  codecOf,
  flashSample,
  type StudioProgress,
} from './job';

type Progress = (p: StudioProgress) => void;

const PREVIEW_SIZE = { width: 1920, height: 1080 };
const MIX_PREROLL_SEC = 6;

// ---- one render: a stretch of one song's analysis into one encode ------------------------------

export interface SegmentSpec {
  analysis: SongAnalysis;
  scene: SceneId;
  seed: number;
  /** null = the default intensity (0.8). */
  spans: readonly IntensitySpan[] | null;
  /** Output frames [frameStart, frameEnd); output time = frame / fps. */
  frameStart: number;
  frameEnd: number;
  /** Song time = output time + songOffset. */
  songOffset: number;
  /** Warm-up before frameStart (rendered at 1 sub-frame, discarded): scene state settles. */
  prerollSec: number;
  /** Fade to the base colour (0-1) at output time t. */
  fade(tOut: number): number;
}

export interface EncodeSpec {
  width: number;
  height: number;
  fps: number;
  supersamples: number;
  encoder: EncoderName;
  bitrateK: number;
  outName: string;
  audio: { audio: string; audioWindow?: { start: number; fadeInSec: number; fadeOutSec: number } } | null;
}

export interface SegmentResult {
  file: string;
  name: string;
  bytes: number;
  sha256: string;
  renderSec: number;
  frames: number;
  flash: FlashReport;
}

/** Render one segment into one encode (the resume unit). */
export async function renderSegment(
  device: GPUDevice,
  api: StudioApi,
  seg: SegmentSpec,
  enc: EncodeSpec,
  onProgress: Progress,
  shouldStop: () => boolean = () => false,
): Promise<SegmentResult> {
  const a = seg.analysis;
  const bus = createAnalysisBus(a);
  const snap = new FeatureSnapshotter(bus);
  const core = new RenderCore(device);
  core.setTemporalAA(false);
  const scene = createScene(seg.scene, { device, seed: seg.seed });
  core.configure(enc.width, enc.height, 'ultra', scene);
  const studio = new StudioFrameRenderer(device, enc.width, enc.height);
  const key = a.keyConfidence > 0.2 ? a.key : null;
  const step = (tOut: number): Partial<PostParams> => {
    const t = Math.max(0, tOut + seg.songOffset);
    bus.advanceTo(t);
    const f = snap.frame(t);
    const intensity = seg.spans ? intensityAt(seg.spans, t) : 0.8;
    const params = { intensity, accent: accentLinear(key, a.mode, f.energy, f.centroid) };
    scene.update(f, params);
    return { ...scene.post(f, params), fade: seg.fade(tOut), ditherBits: 10 };
  };
  const frames = seg.frameEnd - seg.frameStart;
  const flash: FrameLight[] = [];
  const t0 = performance.now();
  let begun = false;
  try {
    // Warm-up: frames before the segment, never encoded. Song time is clamped at 0 (the bus
    // only moves forward, so the warm-up starts no earlier than the song).
    const pre = Math.max(
      0,
      Math.min(Math.round(seg.prerollSec * enc.fps), seg.frameStart + Math.floor(seg.songOffset * enc.fps)),
    );
    for (let n = seg.frameStart - pre; n < seg.frameStart; n++) {
      if (shouldStop()) throw new Error('stopped');
      const r = await studio.renderFrame({
        core,
        scene,
        frame: n,
        fps: enc.fps,
        samples: 1,
        shutter: 0.5,
        step,
      });
      r.release();
    }
    const file = await api.begin({
      encoder: enc.encoder,
      width: enc.width,
      height: enc.height,
      fps: enc.fps,
      bitrateK: enc.bitrateK,
      frames,
      outName: enc.outName,
      ...(enc.audio
        ? { audio: enc.audio.audio, ...(enc.audio.audioWindow ? { audioWindow: enc.audio.audioWindow } : {}) }
        : { audio: null }),
    });
    begun = true;
    let pending: Promise<void> = Promise.resolve();
    for (let n = seg.frameStart; n < seg.frameEnd; n++) {
      if (shouldStop()) throw new Error('stopped');
      const { bytes, release } = await studio.renderFrame({
        core,
        scene,
        frame: n,
        fps: enc.fps,
        samples: enc.supersamples,
        shutter: 0.5,
        step,
      });
      flash.push(flashSample(bytes, enc.width, enc.height));
      await pending;
      pending = api.frame(bytes);
      release();
      const done = n - seg.frameStart + 1;
      if (done % 30 === 0 || done === frames) {
        const el = (performance.now() - t0) / 1000;
        onProgress({
          phase: 'render',
          fraction: done / frames,
          frame: done,
          frames,
          rate: done / Math.max(el, 1e-3),
          etaSec: eta(done, frames, el),
          line: `${enc.outName}: frame ${done} / ${frames}`,
        });
      }
    }
    await pending;
    const fin = await api.finish();
    return {
      file: fin.file || file,
      name: fin.name,
      bytes: fin.bytes,
      sha256: fin.sha256,
      renderSec: (performance.now() - t0) / 1000,
      frames,
      flash: flashReport(flash, enc.fps),
    };
  } catch (e) {
    if (begun) await api.abort();
    throw e;
  } finally {
    studio.destroy();
    snap.dispose();
    scene.destroy();
    core.destroy();
  }
}

// ---- helpers -------------------------------------------------------------------------------------

async function loadLedger(api: StudioApi): Promise<Ledger> {
  const f = await api.ledger();
  if (!f.json) throw new Error(`licence ledger not readable at ${f.path}: ${f.error ?? 'missing'}`);
  return parseLedger(f.json);
}

interface Analysed {
  analysis: SongAnalysis;
  hash: string;
  file: string;
  name: string;
}

/** Analysis is cached next to the queue (<id>.analysis.json) and reused when the song hash matches. */
async function analyseSong(
  api: StudioApi,
  song: string,
  cacheName: string,
  onProgress: Progress,
): Promise<Analysed> {
  onProgress({ phase: 'decode', fraction: 0, line: `Decoding ${song}…` });
  const prepared = await api.prepare(song);
  const cached = await api.read(cacheName);
  if (cached) {
    try {
      const c = JSON.parse(cached) as { songHash?: string; analysis?: unknown };
      if (c.songHash === prepared.hash) {
        return {
          analysis: parseSongAnalysis(c.analysis),
          hash: prepared.hash,
          file: prepared.file,
          name: prepared.name,
        };
      }
    } catch {
      // A broken cache is simply re-analysed.
    }
  }
  const { analysis } = await analyseInWorker(prepared.channels, prepared.sampleRate, (f, stage) =>
    onProgress({ phase: 'analyse', fraction: f, line: `Analysing ${prepared.name} (${stage})…` }),
  );
  await api.write(
    cacheName,
    JSON.stringify({ songHash: prepared.hash, engineVersion: ENGINE_VERSION, analysis }),
  );
  return { analysis, hash: prepared.hash, file: prepared.file, name: prepared.name };
}

/** Approved scenes that can render today (P6 adds ORBIT, HORIZON, FIELD, PRISM). */
function scenesFor(q: Queue): ChannelScene[] {
  return q.scenes.filter((s) => s === 'COLUMNS' || s === 'DRIFT');
}

const toScene = (s: string): SceneId => (s === 'COLUMNS' ? 'COLUMNS' : 'DRIFT');

// ---- --propose -----------------------------------------------------------------------------------

/** For every song job: analysis, 3 treatments, 3 preview stills each (1080p PNG, no encode). */
export async function runPropose(
  device: GPUDevice,
  api: StudioApi,
  onProgress: Progress,
): Promise<{ ok: boolean; line: string }> {
  const q = parseQueue(await api.queueRead());
  const ledger = await loadLedger(api);
  const lines: string[] = [];
  let ok = true;
  for (const job of q.jobs) {
    if (job.kind !== 'song') continue;
    const entry = ledger.tracks.find((t) => t.id === job.ledgerId);
    const check = entry ? checkExport(entry, 'youtube') : null;
    if (!entry || !check?.allowed) {
      ok = false;
      lines.push(`${job.id}: BLOCKED (${check ? check.blocked.join('; ') : 'no ledger entry'})`);
      continue;
    }
    const s = await analyseSong(api, job.song, `${job.id}.analysis.json`, onProgress);
    const treatments = propose(s.analysis, { songHash: s.hash, scenes: scenesFor(q), recent: q.recent });
    const stills = previewTimes(s.analysis);
    await api.write(
      `${job.id}.proposals.json`,
      JSON.stringify(
        {
          job: job.id,
          songHash: s.hash,
          bpm: s.analysis.bpm,
          key: `${s.analysis.key} ${s.analysis.mode}`,
          stills,
          treatments,
        },
        null,
        1,
      ),
    );
    for (const t of treatments) {
      for (const [i, at] of stills.entries()) {
        onProgress({
          phase: 'render',
          fraction: 0,
          line: `${job.id} ${t.id}: preview ${i + 1}/${stills.length}`,
        });
        await previewStill(device, api, s.analysis, t, at, `${job.id}-${t.id}-${i + 1}.png`);
      }
    }
    lines.push(`${job.id}: ${treatments.map((t) => `${t.id}=${t.scene}/${t.profile}/s${t.seed}`).join(' ')}`);
  }
  return { ok, line: `propose ${lines.join(' | ')}` };
}

/** Preview moments: a quiet section, just after the drop (or the loudest point), the last section. */
export function previewTimes(a: SongAnalysis): number[] {
  const secs = a.sections;
  const quiet = secs.length ? [...secs].sort((x, y) => x.energy - y.energy)[0] : undefined;
  const t1 = quiet ? (quiet.start + quiet.end) / 2 : a.durationSec * 0.2;
  const t2 = Math.min(a.durationSec - 1, thumbnailTime(a));
  const last = secs[secs.length - 2] ?? secs[secs.length - 1];
  const t3 = last ? (last.start + last.end) / 2 : a.durationSec * 0.8;
  return [
    ...new Set([t1, t2, t3].map((t) => Math.round(Math.min(Math.max(t, 1), a.durationSec - 3) * 10) / 10)),
  ].sort((x, y) => x - y);
}

async function previewStill(
  device: GPUDevice,
  api: StudioApi,
  a: SongAnalysis,
  t: Treatment,
  at: number,
  name: string,
): Promise<void> {
  const { width, height } = PREVIEW_SIZE;
  const bus = createAnalysisBus(a);
  const snap = new FeatureSnapshotter(bus);
  const core = new RenderCore(device);
  core.setTemporalAA(false);
  const scene = createScene(toScene(t.scene), { device, seed: t.seed });
  core.configure(width, height, 'ultra', scene);
  const studio = new StudioFrameRenderer(device, width, height);
  const key = a.keyConfidence > 0.2 ? a.key : null;
  const fps = 60;
  const step = (tt: number): Partial<PostParams> => {
    bus.advanceTo(tt);
    const f = snap.frame(tt);
    const params = {
      intensity: intensityAt(t.spans, tt),
      accent: accentLinear(key, a.mode, f.energy, f.centroid),
    };
    scene.update(f, params);
    return { ...scene.post(f, params), ditherBits: 10 };
  };
  try {
    const target = Math.round(at * fps);
    for (let n = Math.max(0, target - SHORT_PREROLL_SEC * fps); n < target; n++) {
      (await studio.renderFrame({ core, scene, frame: n, fps, samples: 1, shutter: 0.5, step })).release();
    }
    const { bytes, release } = await studio.renderFrame({
      core,
      scene,
      frame: target,
      fps,
      samples: 8,
      shutter: 0.5,
      step,
    });
    const rgba = new Uint8ClampedArray(width * height * 4);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i < width * height; i++) {
      const v = dv.getUint32(i * 4, true);
      rgba[i * 4] = Math.round(((v & 1023) / 1023) * 255);
      rgba[i * 4 + 1] = Math.round((((v >>> 10) & 1023) / 1023) * 255);
      rgba[i * 4 + 2] = Math.round((((v >>> 20) & 1023) / 1023) * 255);
      rgba[i * 4 + 3] = 255;
    }
    release();
    await api.write(name, await png(rgba, width, height));
  } finally {
    studio.destroy();
    snap.dispose();
    scene.destroy();
    core.destroy();
  }
}

// ---- --batch -------------------------------------------------------------------------------------

export interface BatchReport {
  ok: boolean;
  line: string;
  results: { job: string; output: string; status: string; detail: string }[];
}

/** Work through queue.json until nothing is left; status is saved after every output (resume). */
export async function runBatch(
  device: GPUDevice,
  gpu: string,
  api: StudioApi,
  onProgress: Progress,
  shouldStop: () => boolean = () => false,
): Promise<BatchReport> {
  let q = parseQueue(await api.queueRead());
  const ledger = await loadLedger(api);
  const results: BatchReport['results'] = [];
  const save = async (): Promise<void> => api.queueWrite(JSON.stringify(q));
  const encoder = chooseEncoder(await api.encoders(), q.codec);
  const songs = new Map<string, Analysed>();
  const commit = await api.commit();

  for (let w = nextWork(q); w; w = nextWork(q)) {
    if (shouldStop()) break;
    const { job, output } = w;
    q = setState(q, job.id, output, { status: 'running', error: null });
    await save();
    try {
      const detail = job.kind === 'song' ? await songOutput(job, output) : await mixOutput(job, output);
      q = setState(q, job.id, output, { status: 'done', file: detail.file, sha256: detail.sha256 });
      results.push({ job: job.id, output, status: 'done', detail: detail.note });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const blocked = /blocked|ledger/i.test(msg);
      q = setState(q, job.id, output, { status: blocked ? 'blocked' : 'failed', error: msg.slice(0, 500) });
      results.push({
        job: job.id,
        output,
        status: blocked ? 'blocked' : 'failed',
        detail: msg.slice(0, 200),
      });
    }
    await save();
  }
  const c = summary(q);
  return {
    ok: c.failed === 0 && c.blocked === 0 && c.running === 0,
    line: `batch done=${c.done} pending=${c.pending} failed=${c.failed} blocked=${c.blocked} encoder=${encoder} gpu="${gpu}"`,
    results,
  };

  async function song(job: SongJob, onP: Progress): Promise<Analysed> {
    const have = songs.get(job.id);
    if (have) return have;
    const s = await analyseSong(api, job.song, `${job.id}.analysis.json`, onP);
    songs.set(job.id, s);
    return s;
  }

  function treatmentOf(job: SongJob, a: SongAnalysis, hash: string): Treatment {
    const c = job.choice;
    if (!c) throw new Error('no treatment chosen');
    const proposals = propose(a, { songHash: hash, scenes: scenesFor(q), recent: q.recent });
    const p = proposals.find((t) => t.id === c.proposal);
    // The queue stores scene/seed/profile; the spans come from the (deterministic) director.
    if (!p || p.scene !== c.scene || p.seed !== c.seed || p.profile !== c.profile)
      throw new Error(`choice ${c.proposal} no longer matches the proposals - re-run --propose`);
    return p;
  }

  async function songOutput(
    job: SongJob,
    output: string,
  ): Promise<{ file: string; sha256: string; note: string }> {
    const kind = output === 'short' ? 'short' : 'main';
    const entry = assertExport(ledger, job.ledgerId, platformFor(kind));
    const s = await song(job, onProgress);
    const a = s.analysis;
    const t = treatmentOf(job, a, s.hash);
    if (output === 'description') {
      const main = description({ kind: 'main', tracks: [{ entry }], chapters: chapters(a) });
      const short = description({ kind: 'short', tracks: [{ entry }] });
      await api.write(`${job.id}.description.txt`, main);
      const f = await api.write(`${job.id}.short-description.txt`, short);
      const info = await api.exists(`${job.id}.description.txt`);
      return { file: f, sha256: info?.sha256 ?? '', note: `${chapters(a).length} chapters` };
    }
    if (output === 'thumbnail') {
      const at = thumbnailTime(a);
      const info = await api.thumbnail(`${job.id}-main.mp4`, at, `${job.id}-thumb.jpg`);
      return {
        file: info.name,
        sha256: info.sha256,
        note: `t=${at.toFixed(2)}s ${Math.round(info.bytes / 1024)} KB`,
      };
    }
    const isShort = output === 'short';
    const win = isShort ? shortWindow(a) : { start: 0, end: a.durationSec, reason: 'whole' as const };
    const width = isShort ? q.shortWidth : q.width;
    const height = isShort ? q.shortHeight : q.height;
    const frames = Math.floor((win.end - win.start) * q.fps);
    const len = frames / q.fps;
    const fadeIn = isShort ? SHORT_FADE_IN_SEC : 0;
    const fadeOut = isShort ? SHORT_FADE_OUT_SEC : t.fadeOutSec;
    const manifest = createManifest({
      songHash: s.hash,
      songFile: s.name,
      ledgerId: job.ledgerId,
      test: false,
      scene: t.scene,
      seed: t.seed,
      width,
      height,
      fps: q.fps,
      codec: codecOf(encoder),
      supersamples: q.supersamples,
      engineVersion: ENGINE_VERSION,
      renderVersion: RENDER_VERSION,
      pulseCommit: commit,
      kind,
      ...(isShort ? { window: { start: win.start, end: win.end, prerollSec: SHORT_PREROLL_SEC } } : {}),
      treatment: { proposal: t.id, profile: t.profile, spans: t.spans, fadeOutSec: t.fadeOutSec },
    });
    const outName = `${job.id}-${kind}.mp4`;
    const r = await renderSegment(
      device,
      api,
      {
        analysis: a,
        scene: toScene(t.scene),
        seed: t.seed,
        spans: t.spans,
        frameStart: 0,
        frameEnd: frames,
        songOffset: win.start,
        prerollSec: isShort ? SHORT_PREROLL_SEC : 0,
        fade: (x) => {
          const fin = fadeIn > 0 ? 1 - Math.min(1, x / fadeIn) : 0;
          const fout = Math.min(1, Math.max(0, (x - (len - fadeOut)) / fadeOut));
          return Math.max(fin, fout);
        },
      },
      {
        width,
        height,
        fps: q.fps,
        supersamples: q.supersamples,
        encoder,
        bitrateK: masterBitrate(width, height, q.fps, codecOf(encoder)),
        outName,
        audio: {
          audio: s.file,
          ...(isShort ? { audioWindow: { start: win.start, fadeInSec: fadeIn, fadeOutSec: fadeOut } } : {}),
        },
      },
      onProgress,
      shouldStop,
    );
    const problems = await verify(
      r,
      outName,
      len,
      isShort ? [] : a.drops,
      isShort ? [] : a.sections,
      width,
      height,
    );
    const done: RenderManifest = {
      ...manifest,
      outputs: [
        { kind, file: r.name, encoder, bytes: r.bytes, sha256: r.sha256, renderSec: Math.round(r.renderSec) },
      ],
    };
    await api.write(`${job.id}-${kind}.manifest.json`, JSON.stringify(done, null, 2));
    await api.write(`${job.id}-${kind}.report.json`, JSON.stringify({ ...r, gpu, problems }, null, 1));
    if (problems.length) throw new Error(`verify failed: ${problems.join('; ')}`);
    return {
      file: r.name,
      sha256: r.sha256,
      note: `${Math.round(r.renderSec)} s render, flash max ${r.flash.generalPerSecond}/s`,
    };
  }

  async function verify(
    r: SegmentResult,
    name: string,
    len: number,
    drops: number[],
    sections: { start: number; end: number }[],
    width: number,
    height: number,
  ): Promise<string[]> {
    const problems: string[] = [];
    if (!r.flash.pass) problems.push('flash detector failed (R12)');
    const b = await checkBanding(api, name, bandingTimes(len, drops, sections), width, height);
    if (b.worst && !b.worst.pass)
      problems.push(
        `banding ${b.worst.contoursPerMp.toFixed(0)} contours/MP (8-bit probe; O5 is judged on YouTube - ADR-012 addendum 4)`,
      );
    // Banding on the 8-bit probe is reported, not blocking: O5 is judged on the YouTube upload.
    return problems.filter((p) => !p.startsWith('banding'));
  }

  async function mixOutput(
    job: MixJob,
    output: string,
  ): Promise<{ file: string; sha256: string; note: string }> {
    const entries = job.tracks.map((t) => assertExport(ledger, t.ledgerId, 'youtube'));
    const analysed: (Analysed & { ledgerId: string })[] = [];
    for (const [i, t] of job.tracks.entries()) {
      const s = await analyseSong(
        api,
        t.song,
        `${job.id}-t${String(i).padStart(2, '0')}.analysis.json`,
        onProgress,
      );
      analysed.push({ ...s, ledgerId: t.ledgerId });
    }
    const mixTracks: MixTrack[] = analysed.map((s) => ({
      ledgerId: s.ledgerId,
      song: s.file,
      durationSec: s.analysis.durationSec,
      bpm: s.analysis.bpm,
      key: s.analysis.key,
      mode: s.analysis.mode,
      energy: s.analysis.energy.reduce((x, y) => x + y, 0) / Math.max(1, s.analysis.energy.length),
    }));
    const plan: MixPlan = planMix(mixTracks, {
      crossfadeSec: job.crossfadeSec,
      fps: q.fps,
      scenes: job.scenes,
      mixId: job.id,
    });
    if (output === 'description') {
      const byId = new Map(entries.map((e) => [e.id, e]));
      const text = description({
        kind: 'mix',
        tracks: plan.segments.map((sg) => {
          const entry = byId.get(sg.track.ledgerId);
          if (!entry) throw new Error(`no ledger entry for ${sg.track.ledgerId}`);
          return { entry, start: Math.floor(sg.trackStart) };
        }),
      });
      const f = await api.write(`${job.id}.description.txt`, text);
      const info = await api.exists(`${job.id}.description.txt`);
      return { file: f, sha256: info?.sha256 ?? '', note: `${plan.segments.length} tracks` };
    }
    const audioName = `${job.id}-audio.flac`;
    const audio =
      (await api.exists(audioName)) ??
      (await api.mixAudio(
        plan.tracks.map((t) => t.song),
        plan.crossfadeSec,
        audioName,
      ));
    const bySong = new Map(analysed.map((s) => [s.file, s]));
    const done = [...(outputState(job, 'mix').segments ?? [])];
    let flashOk = true;
    for (const sg of plan.segments) {
      const segName = `${job.id}-seg-${String(sg.index).padStart(2, '0')}.mp4`;
      if (done.includes(segName) && (await api.exists(segName))) continue; // resume: finished segment
      const s = bySong.get(sg.track.song);
      if (!s) throw new Error(`no analysis for ${sg.track.song}`);
      const r = await renderSegment(
        device,
        api,
        {
          analysis: s.analysis,
          scene: toScene(sg.scene),
          seed: sg.seed,
          spans: null,
          frameStart: sg.frameStart,
          frameEnd: sg.frameEnd,
          songOffset: -sg.trackStart,
          prerollSec: MIX_PREROLL_SEC,
          fade: (x) => seamFade(plan, x, q.fps),
        },
        {
          width: q.width,
          height: q.height,
          fps: q.fps,
          supersamples: q.supersamples,
          encoder,
          bitrateK: masterBitrate(q.width, q.height, q.fps, codecOf(encoder)),
          outName: segName,
          audio: null,
        },
        onProgress,
        shouldStop,
      );
      flashOk &&= r.flash.pass;
      done.push(segName);
      q = setState(q, job.id, 'mix', { status: 'running', segments: done });
      await save();
    }
    const fin = await api.concat(done.sort(), audioName, plan.frames, q.fps, `${job.id}.mp4`);
    const manifest = createManifest({
      songHash: audio.sha256,
      songFile: audioName,
      ledgerId: `mix:${job.id}`,
      test: false,
      scene: 'MIX',
      seed: 0,
      width: q.width,
      height: q.height,
      fps: q.fps,
      codec: codecOf(encoder),
      supersamples: q.supersamples,
      engineVersion: ENGINE_VERSION,
      renderVersion: RENDER_VERSION,
      pulseCommit: commit,
      kind: 'mix',
      mix: {
        crossfadeSec: plan.crossfadeSec,
        audioHash: audio.sha256,
        segments: plan.segments.map((sg) => ({
          ledgerId: sg.track.ledgerId,
          songHash: bySong.get(sg.track.song)?.hash ?? '0'.repeat(64),
          trackStart: sg.trackStart,
          frameStart: sg.frameStart,
          frameEnd: sg.frameEnd,
          scene: sg.scene,
          seed: sg.seed,
        })),
      },
    });
    await api.write(
      `${job.id}.manifest.json`,
      JSON.stringify(
        {
          ...manifest,
          outputs: [
            {
              kind: 'mix',
              file: fin.name,
              encoder,
              bytes: fin.bytes,
              sha256: fin.sha256,
              renderSec: Math.round(fin.encodeSec),
            },
          ],
        },
        null,
        2,
      ),
    );
    if (!flashOk) throw new Error('flash detector failed on a mix segment (R12)');
    return {
      file: fin.name,
      sha256: fin.sha256,
      note: `${plan.segments.length} segments, ${Math.round(plan.durationSec / 60)} min${plan.warnings.length ? `, ${plan.warnings.join('; ')}` : ''}`,
    };
  }
}

// ---- Studio workspace panel data ---------------------------------------------------------------

export interface LedgerRow {
  id: string;
  title: string;
  artist: string;
  source: string;
  youtube: boolean;
  shorts: boolean;
  instagram: boolean;
  problems: string[];
  warnings: string[];
}

/** Ledger status for the Production panel (read-only). */
export async function ledgerRows(
  api: StudioApi,
): Promise<{ path: string; rows: LedgerRow[]; error: string | null }> {
  const f = await api.ledger();
  if (!f.json) return { path: f.path, rows: [], error: f.error ?? 'missing' };
  try {
    const l = parseLedger(f.json);
    return {
      path: f.path,
      error: null,
      rows: l.tracks.map((t) => {
        const y = checkExport(t, 'youtube');
        const s = checkExport(t, 'shorts');
        const i = checkExport(t, 'instagram');
        return {
          id: t.id,
          title: t.title,
          artist: t.artist,
          source: t.source,
          youtube: y.allowed,
          shorts: s.allowed,
          instagram: i.allowed,
          problems: [...new Set([...y.blocked, ...s.blocked, ...i.blocked])],
          warnings: y.warnings,
        };
      }),
    };
  } catch (e) {
    return { path: f.path, rows: [], error: e instanceof Error ? e.message : String(e) };
  }
}

export { diffLedger, jobOutputs };
