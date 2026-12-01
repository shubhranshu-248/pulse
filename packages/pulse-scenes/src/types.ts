import type { PostParams, RenderableScene } from '@pulse/render';
import type { FeatureFrame } from './features';
import type { SceneId } from './index';

/** Per-frame inputs that are not features: the operator's master controls and the song colour. */
export interface SceneParams {
  /** Master intensity 0-1 (Live fader, Studio preset). */
  intensity: number;
  /** Accent in LINEAR sRGB (from the key, 7.1). */
  accent: [number, number, number];
  /** Output aspect hint is the target size itself; nothing else is global. */
}

/** A scene (Section 10): deterministic given (features, params, seed, frame order). */
export interface Scene extends RenderableScene {
  readonly id: SceneId;
  /** CPU-side step for one frame (smoothing, uniforms). Called once per rendered frame, in order. */
  update(f: FeatureFrame, p: SceneParams): void;
  /** Post-chain adjustments this frame wants (e.g. bloom lifts at the drop). */
  post(f: FeatureFrame, p: SceneParams): Partial<PostParams>;
  destroy(): void;
}

export interface SceneOptions {
  device: GPUDevice;
  seed: number;
}

/** Instanced quad corner for vertex_index 0..5 (two triangles). */
export const QUAD_WGSL = /* wgsl */ `
fn quadCorner(v: u32) -> vec2f {
  let c = array(vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0), vec2f(0.0, 1.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0));
  return c[v];
}
fn toClip(px: vec2f, res: vec2f, jitter: vec2f) -> vec4f {
  let p = (px + jitter) / res * 2.0 - 1.0;
  return vec4f(p.x, -p.y, 0.0, 1.0);
}
`;

export const ADDITIVE: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
};
