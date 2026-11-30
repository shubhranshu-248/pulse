import type { FeatureBus } from '@pulse/engine';
import { DEFAULT_POST, RenderCore, type PostParams, type Tier } from '@pulse/render';
import {
  FeatureSnapshotter,
  accentLinear,
  createScene,
  type FeatureFrame,
  type Scene,
  type SceneId,
} from '@pulse/scenes';

export interface StageControls {
  /** Master intensity 0-1. */
  intensity: number;
  /** Bloom master multiplier (1 = scene default). */
  bloom: number;
  /** Blackout: fades to the base colour. */
  blackout: boolean;
  /** Key for the accent (null = app default). */
  key: string | null;
  mode: 'major' | 'minor';
}

export const DEFAULT_CONTROLS: StageControls = {
  intensity: 0.75,
  bloom: 1,
  blackout: false,
  key: null,
  mode: 'major',
};

/**
 * One scene rendering into one output (Live preview, projector window, scene test): render core +
 * scene + feature snapshotter. `t` is supplied by the caller (Studio: n / fps; Live: heard time).
 */
export class Stage {
  readonly core: RenderCore;
  readonly snap: FeatureSnapshotter;
  scene: Scene;
  sceneId: SceneId;
  controls: StageControls = { ...DEFAULT_CONTROLS };
  last: FeatureFrame | null = null;
  private fade = 0;
  private seed: number;

  constructor(device: GPUDevice, bus: FeatureBus, sceneId: SceneId, seed = 1) {
    this.core = new RenderCore(device);
    this.snap = new FeatureSnapshotter(bus);
    this.seed = seed;
    this.sceneId = sceneId;
    this.scene = createScene(sceneId, { device, seed });
  }

  setScene(id: SceneId): void {
    if (id === this.sceneId) return;
    this.scene.destroy();
    this.scene = createScene(id, { device: this.core.device, seed: this.seed });
    this.sceneId = id;
    this.core.attach(this.scene);
  }

  configure(width: number, height: number, tier: Tier): void {
    this.core.configure(width, height, tier, this.scene);
  }

  /** Render the frame at time t into `output`. Returns the feature frame used. */
  render(t: number, output: GPUTexture, extra: Partial<PostParams> = {}): FeatureFrame {
    return this.renderFrame(this.snap.frame(t), output, extra);
  }

  /** Render a ready-made feature frame (the projector window receives frames from the main window). */
  renderFrame(f: FeatureFrame, output: GPUTexture, extra: Partial<PostParams> = {}): FeatureFrame {
    this.last = f;
    const c = this.controls;
    const accent = accentLinear(c.key, c.mode, f.energy, f.centroid);
    this.scene.update(f, { intensity: c.intensity, accent });
    // Blackout fades over ~250 ms (never a hard cut to black - R12).
    const target = c.blackout ? 1 : 0;
    this.fade += (target - this.fade) * (1 - Math.exp(-(f.dt || 1 / 60) / 0.08));
    const hint = this.scene.post(f, { intensity: c.intensity, accent });
    const post: PostParams = {
      ...DEFAULT_POST,
      ...hint,
      ...extra,
      bloom: (hint.bloom ?? DEFAULT_POST.bloom) * c.bloom,
      fade: Math.max(this.fade, extra.fade ?? 0),
    };
    this.core.render(this.scene, post, output);
    return f;
  }

  destroy(): void {
    this.snap.dispose();
    this.scene.destroy();
    this.core.destroy();
  }
}
