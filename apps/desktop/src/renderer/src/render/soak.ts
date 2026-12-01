import { createAnalysisBus, type FeatureBus } from '@pulse/engine';
import { FrameStats, TIERS, type Tier } from '@pulse/render';
import type { SceneId } from '@pulse/scenes';
import { soakCoverage } from '../../../shared/harness';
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
 * FrameStats.summary() takes `Math.max(...samples)`, which overflows the call stack past ~120k
 * samples (a 10-minute soak at 240 Hz is ~144k). percentile(100) is the same max without the spread.
 * TODO(review): fix FrameStats.summary in pulse-render, then use it again here.
 */
function summarise(s: FrameStats): {
  n: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  fps: number;
} {
  return {
    n: s.count,
    p50: s.percentile(50),
    p95: s.percentile(95),
    p99: s.percentile(99),
    max: s.percentile(100),
    fps: s.fps,
  };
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
  // Coverage: how much of the soak was actually rendered (a paused rAF hides frames, not just slows them).
  let renderedMs = 0;
  const start = performance.now();
  const runner = new LiveRunner(canvas, bus, {
    time,
    controls: () => ({ ...DEFAULT_CONTROLS, intensity: 0.85 }),
    scene: () => o.scene,
    cued: () => null,
    onSwitched: () => undefined,
    onStats: () => undefined,
    onGpu: (ms) => work.push(ms),
    onFrame: (interval, t) => {
      pacing.push(interval);
      renderedMs += interval;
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
  const p = summarise(pacing);
  const w = summarise(work);
  const fixed = o.tier !== 'auto';
  const coverage = soakCoverage(renderedMs, p.max, o.seconds);
  // O4: GPU time per frame (timestamp queries) within 16.7 ms; without timestamps, frame pacing.
  const gpuTimed = work.count > 0;
  const cost = gpuTimed ? w.p99 : p.p99;
  const pass = cost <= 1000 / 60 && (!fixed || changes.length === 0) && coverage.ok;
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
    renderedSec: Math.round(renderedMs) / 1000,
    coverage: coverage.fraction,
    longestGapMs: p.max,
    timing: gpuTimed ? 'gpu-timestamps' : 'frame-pacing (no timestamp-query)',
    gpuMs: gpuTimed ? w : null,
    frameIntervalMs: p,
    droppedFrames: pacing.countAbove(1.5 * p.p50),
    tiers: TIERS,
    benchmark: bench,
  };
}
