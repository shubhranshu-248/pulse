import type { FeatureBus } from '@pulse/engine';
import { GPU_PREFERENCE } from '../store';
import { FrameStats, TIER_SETTINGS, TierGovernor, acquireGpu, type GpuInfo, type Tier } from '@pulse/render';
import type { FeatureFrame, SceneId } from '@pulse/scenes';
import { runBenchmark } from './harness';
import { Stage, type StageControls } from './stage';

export const STAGE_CHANNEL = 'pulse-stage';

/** What the main window sends the projector window every frame. */
export interface StageMessage {
  frame: FeatureFrame;
  controls: StageControls;
  scene: SceneId;
  tier: Tier;
}

export interface RunnerHooks {
  /** Scene time for this frame (Live: heard audio time minus calibration). */
  time(): number;
  controls(): StageControls;
  scene(): SceneId;
  /** A cued scene switches at the next bar start (or now when there is no beat). */
  cued(): SceneId | null;
  onSwitched(id: SceneId): void;
  onStats(s: {
    fps: number;
    workP50: number;
    workP99: number;
    tier: Tier;
    particles: number;
    dropped: number;
  }): void;
  /** Every frame's GPU work time and the frame interval (soak test). */
  onWork?(ms: number, tier: Tier, intervalMs: number): void;
}

let gpu: Promise<{ device: GPUDevice; info: GpuInfo }> | null = null;
/** One GPU device per window, shared by every stage in it. */
export function windowGpu(): Promise<{ device: GPUDevice; info: GpuInfo }> {
  gpu ??= acquireGpu(GPU_PREFERENCE).catch((e: unknown) => {
    gpu = null;
    throw e;
  });
  return gpu;
}

/**
 * The Live render loop (8.4): one stage drawing into a canvas at display rate. Frame work is timed
 * on the GPU queue; the P1 TierGovernor drops a tier after 2 s over 16.7 ms - never a stutter (P4).
 */
export class LiveRunner {
  private stage: Stage | null = null;
  private ctx: GPUCanvasContext | null = null;
  private raf = 0;
  private governor: TierGovernor | null = null;
  private readonly work = new FrameStats(600);
  private readonly intervals = new FrameStats(600);
  private lastRaf = 0;
  private dropped = 0;
  private lastBar = 0;
  private statsAt = 0;
  private readonly channel = new BroadcastChannel(STAGE_CHANNEL);
  stopped = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly bus: FeatureBus,
    private readonly hooks: RunnerHooks,
  ) {}

  async start(tier: Tier): Promise<void> {
    const { device } = await windowGpu();
    if (this.stopped) return;
    const ctx = this.canvas.getContext('webgpu');
    if (!ctx) throw new Error('No WebGPU canvas context');
    ctx.configure({ device, format: navigator.gpu.getPreferredCanvasFormat(), alphaMode: 'opaque' });
    this.ctx = ctx;
    this.stage = new Stage(device, this.bus, this.hooks.scene(), 1);
    this.governor = new TierGovernor(tier);
    this.resize();
    const loop = (now: number): void => {
      if (this.stopped) return;
      this.raf = requestAnimationFrame(loop);
      this.frame(now);
    };
    this.raf = requestAnimationFrame(loop);
  }

  /** Pick the tier with a short GPU benchmark at the output size. */
  static async benchmark(
    scene: SceneId,
    width: number,
    height: number,
  ): Promise<{ results: { tier: Tier; p50Ms: number; p99Ms: number }[]; pick: Tier; gpu: string }> {
    const { device, info } = await windowGpu();
    const r = await runBenchmark(device, scene, width, height, 45);
    return {
      results: r.results,
      pick: r.pick,
      gpu: `${info.description || info.vendor}${info.isFallbackAdapter ? ' (software)' : ''}`,
    };
  }

  resize(): void {
    const s = this.stage;
    const g = this.governor;
    if (!s || !g) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    s.configure(w, h, g.current);
  }

  setTier(tier: Tier): void {
    this.governor = new TierGovernor(tier);
    this.resize();
  }

  private frame(now: number): void {
    const s = this.stage;
    const ctx = this.ctx;
    const g = this.governor;
    if (!s || !ctx || !g) return;
    const interval = this.lastRaf ? now - this.lastRaf : 0;
    if (this.lastRaf) {
      const d = interval;
      this.intervals.push(d);
      if (this.intervals.count > 30 && d > 1.5 * this.intervals.percentile(50)) this.dropped++;
    }
    this.lastRaf = now;
    s.controls = this.hooks.controls();
    // Scene switches: immediately when asked to, or on the next bar start when cued.
    const want = this.hooks.scene();
    const cued = this.hooks.cued();
    const f = s.last;
    const barStart = f !== null && f.barPhase < this.lastBar;
    this.lastBar = f?.barPhase ?? 0;
    if (cued && (barStart || !f?.confident)) {
      s.setScene(cued);
      this.hooks.onSwitched(cued);
    } else if (want !== s.sceneId) s.setScene(want);
    const t0 = performance.now();
    const frame = s.render(this.hooks.time(), ctx.getCurrentTexture());
    void s.core.device.queue.onSubmittedWorkDone().then(() => {
      const ms = performance.now() - t0;
      this.work.push(ms);
      this.hooks.onWork?.(ms, g.current, interval);
      if (g.frame(ms, performance.now())) this.resize();
    });
    this.channel.postMessage({
      frame,
      controls: s.controls,
      scene: s.sceneId,
      tier: g.current,
    } satisfies StageMessage);
    if (now - this.statsAt > 500) {
      this.statsAt = now;
      this.hooks.onStats({
        fps: this.intervals.fps,
        workP50: this.work.percentile(50),
        workP99: this.work.percentile(99),
        tier: g.current,
        particles: s.sceneId === 'DRIFT' ? TIER_SETTINGS[g.current].particles : 0,
        dropped: this.dropped,
      });
    }
  }

  stop(): void {
    this.stopped = true;
    cancelAnimationFrame(this.raf);
    this.channel.close();
    this.stage?.destroy();
    this.stage = null;
  }
}
