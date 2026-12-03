import { createAnalysisBus } from '@pulse/engine';
import {
  FrameStats,
  TIERS,
  createReadbackTarget,
  flashReport,
  halfToFloat,
  measureFrame,
  pickTier,
  readbackHalf,
  type FrameLight,
  type Tier,
  type TierBenchmark,
} from '@pulse/render';
import type { SceneId } from '@pulse/scenes';
import { fixtureAnalysis } from './fixture';
import { Stage } from './stage';

export interface SceneTestOptions {
  scene: SceneId;
  tier: Tier;
  width: number;
  height: number;
  fps: number;
  seconds: number;
  /** Start time in the fixture song (s). */
  from: number;
  /** Song times (s) to save as PNG stills. */
  stills: number[];
}

/** Half-float RGBA (display-encoded) -> 8-bit RGBA. */
export function halfToRgba8(half: Uint16Array): Uint8ClampedArray {
  const out = new Uint8ClampedArray(half.length);
  for (let i = 0; i < half.length; i++)
    out[i] = (i & 3) === 3 ? 255 : Math.round(halfToFloat(half[i]!) * 255);
  return out;
}

export async function png(rgba: Uint8ClampedArray, w: number, h: number): Promise<Uint8Array> {
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext('2d');
  if (!g) throw new Error('no 2d context');
  g.putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
  return new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
}

/**
 * Deterministic scene render of the fixture song (Card 16 + R12): every frame is read back,
 * measured for the flash detector; chosen frames are saved as PNG. Returns the report.
 */
/** Collect GPU validation errors (a bad shader must fail the run, not render black). */
export function watchGpuErrors(device: GPUDevice): string[] {
  const errors: string[] = [];
  device.addEventListener('uncapturederror', (e) =>
    errors.push((e as GPUUncapturedErrorEvent).error.message),
  );
  return errors;
}

export async function runSceneTest(
  device: GPUDevice,
  o: SceneTestOptions,
  save: (name: string, data: Uint8Array | string) => Promise<void>,
  onProgress: (f: number) => void,
): Promise<object> {
  const gpuErrors = watchGpuErrors(device);
  const a = fixtureAnalysis();
  const bus = createAnalysisBus(a);
  const stage = new Stage(device, bus, o.scene, 1);
  stage.controls = {
    ...stage.controls,
    key: a.keyConfidence > 0.2 ? a.key : null,
    mode: a.mode,
    intensity: 0.8,
  };
  stage.configure(o.width, o.height, o.tier);
  const out = createReadbackTarget(device, o.width, o.height);
  const frames: FrameLight[] = [];
  const times = new FrameStats(100000);
  const n0 = Math.round(o.from * o.fps);
  const total = Math.round(o.seconds * o.fps);
  const stillFrames = new Set(o.stills.map((s) => Math.round(s * o.fps)));
  // Warm the simulation from the song start so DRIFT's flow is settled (deterministic).
  for (let n = 0; n < n0; n++) {
    bus.advanceTo(n / o.fps);
    stage.render(n / o.fps, out);
  }
  for (let k = 0; k < total; k++) {
    const n = n0 + k;
    const t = n / o.fps;
    bus.advanceTo(t);
    const t0 = performance.now();
    stage.render(t, out);
    await device.queue.onSubmittedWorkDone();
    times.push(performance.now() - t0);
    const rgba = halfToRgba8(await readbackHalf(device, out));
    frames.push(measureFrame(rgba, o.width, o.height, 255, 4));
    if (stillFrames.has(n))
      await save(
        `${o.scene.toLowerCase()}-${o.tier}-${o.width}x${o.height}-t${t.toFixed(2)}.png`,
        await png(rgba, o.width, o.height),
      );
    if (k % 10 === 0) onProgress(k / total);
  }
  const flash = flashReport(frames, o.fps);
  if (gpuErrors.length) flash.pass = false;
  const report = {
    gpuErrors: gpuErrors.slice(0, 5),
    kind: 'scene-test',
    scene: o.scene,
    tier: o.tier,
    size: `${o.width}x${o.height}`,
    fps: o.fps,
    from: o.from,
    seconds: o.seconds,
    song: { bpm: a.bpm, key: `${a.key} ${a.mode}`, drops: a.drops },
    frameMs: times.summary(),
    flash,
    luminance: frames.map((f) => Math.round(f.luminance[0]! * 1e4) / 1e4),
  };
  await save(`${o.scene.toLowerCase()}-${o.tier}-flash.json`, JSON.stringify(report, null, 1));
  out.destroy();
  stage.destroy();
  return report;
}

/**
 * GPU benchmark (8.4): render each tier at the output size, wait for the GPU each frame, and pick
 * the highest tier whose p99 holds 60 fps.
 */
export async function runBenchmark(
  device: GPUDevice,
  scene: SceneId,
  width: number,
  height: number,
  frames = 90,
): Promise<{ results: (TierBenchmark & { p50Ms: number })[]; pick: Tier; gpuErrors: string[] }> {
  const gpuErrors = watchGpuErrors(device);
  const a = fixtureAnalysis();
  const results: (TierBenchmark & { p50Ms: number })[] = [];
  const out = createReadbackTarget(device, width, height);
  for (const tier of TIERS) {
    const bus = createAnalysisBus(a);
    const stage = new Stage(device, bus, scene, 1);
    stage.configure(width, height, tier);
    const st = new FrameStats(frames);
    const wall = new FrameStats(frames);
    const warm = 30; // shader compile + first allocations (Card 16: a first-run 17 ms p99 at Ultra was warm-up)
    let measuring = false;
    const gpuTimed = stage.core.onGpuTime((ms) => {
      if (measuring) st.push(ms);
    });
    const start = 18 * 60 - warm; // the busiest part, just before the drop
    for (let k = 0; k < frames + warm; k++) {
      const t = (start + k) / 60;
      bus.advanceTo(t);
      measuring = k >= warm;
      const t0 = performance.now();
      stage.render(t, out);
      await device.queue.onSubmittedWorkDone();
      if (k >= warm) wall.push(performance.now() - t0);
    }
    await new Promise((r) => setTimeout(r, 50)); // let the last timestamp read-backs land
    stage.core.onGpuTime(null);
    const used = gpuTimed && st.count > frames / 2 ? st : wall; // no timestamp-query: wall time per frame
    results.push({ tier, p99Ms: used.percentile(99), p50Ms: used.percentile(50) });
    stage.destroy();
  }
  out.destroy();
  return { results, pick: pickTier(results), gpuErrors: gpuErrors.slice(0, 5) };
}
