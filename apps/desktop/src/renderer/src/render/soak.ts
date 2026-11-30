import { createAnalysisBus, type FeatureBus } from '@pulse/engine';
import { FrameStats, TIERS, type Tier } from '@pulse/render';
import type { SceneId } from '@pulse/scenes';
import { getSession } from '../audio/session-store';
import { loopedAnalysis } from './fixture';
import { LiveRunner, windowGpu } from './live-runner';
import { DEFAULT_CONTROLS } from './stage';

export interface SoakOptions {
  scene: SceneId;
  /** A fixed tier, or 'auto' = benchmark pick + governor (the integrated-GPU case). */
  tier: Tier | 'auto';
  seconds: number;
  /** Optional song: played through the live analysis worker (realistic Live load). */
  file?: { name: string; bytes: Uint8Array };
}

/**
 * Soak test (O4): the real Live loop on screen for N seconds. Reports GPU work per frame (p50/p99),
 * frame pacing and every tier change. Pass = p99 work <= 16.7 ms at the final tier and, for a fixed
 * tier, no drops.
 */
export async function runSoak(
  canvas: HTMLCanvasElement,
  o: SoakOptions,
  onProgress: (f: number) => void,
): Promise<Record<string, unknown>> {
  const { info } = await windowGpu();
  let bus: FeatureBus;
  let time: () => number;
  if (o.file) {
    const session = await getSession();
    await session.playFile(o.file.name, o.file.bytes.buffer as ArrayBuffer, { mute: true });
    bus = session.bus;
    time = () => session.heardTime();
  } else {
    // The fixture analysis tiled to cover the whole soak: one monotonic clock, deterministic.
    const loop = createAnalysisBus(loopedAnalysis(o.seconds + 30));
    const t0 = performance.now() / 1000;
    bus = loop;
    time = () => {
      const t = performance.now() / 1000 - t0;
      loop.advanceTo(t);
      return t;
    };
  }
  let tier: Tier;
  let bench: unknown = null;
  if (o.tier === 'auto') {
    const b = await LiveRunner.benchmark(o.scene, canvas.width, canvas.height);
    bench = b;
    tier = b.pick;
  } else tier = o.tier;
  const work = new FrameStats(1_000_000);
  const pacing = new FrameStats(1_000_000);
  const changes: { atSec: number; tier: Tier }[] = [];
  let last: Tier = tier;
  const start = performance.now();
  const runner = new LiveRunner(canvas, bus, {
    time,
    controls: () => ({ ...DEFAULT_CONTROLS, intensity: 0.85 }),
    scene: () => o.scene,
    cued: () => null,
    onSwitched: () => undefined,
    onStats: () => undefined,
    onWork: (ms, t, interval) => {
      work.push(ms);
      if (interval > 0) pacing.push(interval);
      if (t !== last) {
        changes.push({ atSec: (performance.now() - start) / 1000, tier: t });
        last = t;
      }
    },
  });
  await runner.start(tier);
  await new Promise<void>((resolve) => {
    const id = setInterval(() => {
      const f = (performance.now() - start) / 1000 / o.seconds;
      onProgress(Math.min(1, f));
      if (f >= 1) {
        clearInterval(id);
        resolve();
      }
    }, 1000);
  });
  runner.stop();
  const p = pacing.summary();
  const w = work.summary();
  const fixed = o.tier !== 'auto';
  const pass = w.p99 <= 1000 / 60 && (!fixed || changes.length === 0);
  return {
    kind: 'soak',
    pass,
    scene: o.scene,
    requestedTier: o.tier,
    startTier: tier,
    finalTier: last,
    tierChanges: changes,
    seconds: o.seconds,
    source: o.file ? o.file.name : 'fixture loop',
    gpu: `${info.description || info.vendor}${info.isFallbackAdapter ? ' (software)' : ''}`,
    canvas: `${canvas.width}x${canvas.height}`,
    workMs: w,
    frameIntervalMs: p,
    droppedFrames: pacing.countAbove(1.5 * p.p50),
    tiers: TIERS,
    benchmark: bench,
  };
}
