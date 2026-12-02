import { HDR_FORMAT, type PostParams, type RenderTarget } from '@pulse/render';
import type { FeatureFrame } from './features';
import { BarTrain } from './train';
import { ADDITIVE, QUAD_WGSL, type Scene, type SceneOptions, type SceneParams } from './types';

export const BARS = 64;
/** Bloom tail cut for COLUMNS (see PostParams.bloomFloor): the glow stays close to the bars. */
export const COLUMNS_BLOOM_FLOOR = 0.006;
/** Bars drawn: the row plus the one entering at the right edge. */
const SLOTS = BARS + 1;

/**
 * COLUMNS (8.2, signature scene): a train of 64 bars on a glossy floor, gliding right to left
 * along the timeline (ADR-012) - each bar is one eighth note of the song, its height the loudness
 * of that moment. Brightness = glow at the tips, downbeat = a soft floor pulse, kick = a 1-2 %
 * nudge, the drop = bloom + accent saturation once (storyboard 1). P0 style frame: columns-16x9.png.
 */
const WGSL = /* wgsl */ `
${QUAD_WGSL}
struct U {
  res: vec2f, jitter: vec2f,
  accent: vec4f,          // rgb linear, a = glow (brightness)
  floorY: f32, x0: f32, gap: f32, barW: f32,
  maxH: f32, floorPulse: f32, drop: f32, nudge: f32,
  cam: vec2f, reflect: f32, haze: f32,
  scroll: f32, _p0: f32, _p1: f32, _p2: f32, // scroll: 0-1 of a slot the row has glided left
};
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> heights: array<f32, ${SLOTS}>;

const TEXT = vec3f(0.78, 0.78, 0.78); // neutral: AgX keeps it from reading warm

struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) local: vec2f,   // x from bar centre (px), y above the floor (px; negative = reflection)
  @location(1) @interpolate(flat) bar: vec2f, // (height px, mirror 0/1)
  @location(2) @interpolate(flat) kind: u32,  // 0 bar, 1 floor line
  @location(3) @interpolate(flat) fade: f32,  // edge fade: enters at the right, leaves at the left
};

fn camera(p: vec2f) -> vec2f {
  // Kick nudge: scale about the floor centre; slow drift handled by u.cam.
  let c = vec2f(u.res.x * 0.5, u.floorY);
  return c + (p - c) * u.nudge + u.cam;
}

@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VOut {
  let q = quadCorner(vi);
  var o: VOut;
  if (ii == ${SLOTS * 2}u) {
    // Floor line: spans the bars plus a margin, a few px tall (more on a pulse).
    let w = f32(${BARS}) * u.gap + 4.0 * u.gap;
    let hh = 5.0 + 10.0 * u.floorPulse;
    let p = vec2f(u.x0 - 2.0 * u.gap + q.x * w, u.floorY + (q.y - 0.5) * 2.0 * hh);
    o.pos = toClip(camera(p), u.res, u.jitter);
    o.local = vec2f((q.x - 0.5) * 2.0, (q.y - 0.5) * 2.0 * hh);
    o.bar = vec2f(hh, 0.0);
    o.kind = 1u;
    o.fade = 1.0;
    return o;
  }
  let b = ii % ${SLOTS}u;
  let mirror = ii >= ${SLOTS}u;
  if (heights[b] <= 0.0) {
    // No bar in this slot yet (the train is still arriving): a degenerate quad, nothing drawn.
    o.pos = vec4f(2.0, 2.0, 0.0, 1.0);
    o.local = vec2f(0.0);
    o.bar = vec2f(0.0);
    o.kind = 0u;
    o.fade = 0.0;
    return o;
  }
  let h = max(heights[b], 1.0);
  // Train: slot b sits at b + 0.5 - scroll gaps; the newest (b = BARS) glides in from the right edge.
  let xc = u.x0 + (f32(b) + 0.5 - u.scroll) * u.gap;
  let span = f32(${BARS}) * u.gap;
  o.fade = smoothstep(0.0, 10.0 * u.gap, xc - u.x0) * smoothstep(-0.75 * u.gap, 1.0 * u.gap, u.x0 + span + 0.5 * u.gap - xc);
  let m = 3.0; // AA margin (px)
  let half = u.barW * 0.5 + m;
  var y0 = u.floorY - h - m;
  var y1 = u.floorY;
  if (mirror) { y0 = u.floorY; y1 = u.floorY + h * 0.9 + m * 4.0; }
  let p = vec2f(xc - half + q.x * 2.0 * half, mix(y0, y1, q.y));
  o.pos = toClip(camera(p), u.res, u.jitter);
  o.local = vec2f(p.x - xc, u.floorY - p.y);
  o.bar = vec2f(h, select(0.0, 1.0, mirror));
  o.kind = 0u;
  return o;
}

@fragment fn fs(in: VOut) -> @location(0) vec4f {
  let acc = u.accent.rgb;
  if (in.kind == 1u) {
    // Floor: a thin accent line fading to the sides; widens and brightens on the downbeat pulse.
    let fadeX = 1.0 - smoothstep(0.55, 1.0, abs(in.local.x));
    let core = exp(-pow(in.local.y / 1.1, 2.0));
    let pool = exp(-pow(in.local.y / (2.0 + 6.0 * u.floorPulse), 2.0)) * u.floorPulse;
    let e = (0.45 * core + 0.3 * pool) * fadeX;
    return vec4f(acc * e * (0.8 + 1.6 * u.drop), 1.0);
  }
  let h = in.bar.x;
  let mirror = in.bar.y > 0.5;
  let r = u.barW * 0.5;
  var y = in.local.y;            // height above the floor
  var depth = 0.0;
  if (mirror) { depth = -y; y = depth; }  // reflection: distance below the floor
  let x = abs(in.local.x);
  // Capsule: flat at the floor, rounded tip.
  var d = x - r;
  if (y > h - r) { d = length(vec2f(x, y - (h - r))) - r; }
  d = max(d, -y);
  // Reflection blurs with depth (glossy floor); bars stay crisp (0.8 px AA).
  let aa = select(0.8, 0.8 + depth * 0.035, mirror);
  let cover = clamp(0.5 - d / (2.0 * aa), 0.0, 1.0);
  if (cover <= 0.0) { discard; }
  let v = clamp(y / max(h, 1.0), 0.0, 1.0);
  let hn = clamp(h / u.maxH, 0.0, 1.0);
  let glow = u.accent.a;
  let body = TEXT * mix(0.05, 0.5, smoothstep(0.0, 0.7, v));
  let tip = acc * (2.0 + 4.0 * glow) * (0.5 + 0.9 * hn) * (1.0 + 1.2 * u.drop);
  var c = mix(body, tip, smoothstep(0.62, 0.98, v));
  if (mirror) { c *= u.reflect * exp(-depth / (0.22 * u.maxH)); }
  return vec4f(c * cover * in.fade, 1.0);
}

// Background: a faint accent haze around the floor (never pure black, 7.1), lifted by the drop.
@vertex fn vs_bg(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = array(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[i], 0.0, 1.0);
}
@fragment fn fs_bg(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let p = (pos.xy - vec2f(u.res.x * 0.5, u.floorY)) / u.res.y;
  let r = length(p * vec2f(0.55, 1.0));
  let haze = exp(-r * r * 4.0) * u.haze;
  return vec4f(u.accent.rgb * haze, 1.0);
}
`;

/** Layout in pixels for an output size (P0 frame proportions; 9:16 gets a taller stage). */
export function columnsLayout(
  w: number,
  h: number,
): { floorY: number; x0: number; gap: number; barW: number; maxH: number } {
  const vert = h > w;
  const span = w * (vert ? 0.86 : 0.74);
  const gap = span / BARS;
  return {
    floorY: h * (vert ? 0.62 : 0.66),
    x0: (w - span) / 2,
    gap,
    barW: gap * 0.52,
    maxH: h * (vert ? 0.34 : 0.48),
  };
}

export class ColumnsScene implements Scene {
  readonly id = 'COLUMNS' as const;
  private readonly device: GPUDevice;
  private readonly pipe: GPURenderPipeline;
  private readonly bgPipe: GPURenderPipeline;
  private readonly ubo: GPUBuffer;
  private readonly hbuf: GPUBuffer;
  private readonly bind: GPUBindGroup;
  private readonly bgBind: GPUBindGroup;
  private readonly train = new BarTrain(BARS);
  private readonly heights = new Float32Array(SLOTS);
  private w = 1;
  private h = 1;
  private uni = new Float32Array(24);

  constructor(o: SceneOptions) {
    const dev = o.device;
    this.device = dev;
    const module = dev.createShaderModule({ code: WGSL, label: 'columns' });
    this.pipe = dev.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: HDR_FORMAT, blend: ADDITIVE }] },
    });
    this.bgPipe = dev.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'vs_bg' },
      fragment: { module, entryPoint: 'fs_bg', targets: [{ format: HDR_FORMAT }] },
    });
    this.ubo = dev.createBuffer({
      size: this.uni.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.hbuf = dev.createBuffer({
      size: SLOTS * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.bind = dev.createBindGroup({
      layout: this.pipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.ubo } },
        { binding: 1, resource: { buffer: this.hbuf } },
      ],
    });
    this.bgBind = dev.createBindGroup({
      layout: this.bgPipe.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.ubo } }],
    });
  }

  resize(width: number, height: number): void {
    this.w = width;
    this.h = height;
  }

  update(f: FeatureFrame, p: SceneParams): void {
    const L = columnsLayout(this.w, this.h);
    const dt = Math.min(0.1, f.dt || 1 / 60);
    this.train.step(f, dt);
    const scale = L.maxH * (0.42 + 0.58 * p.intensity) * (1 + 0.08 * f.drop);
    for (let b = 0; b < SLOTS; b++) {
      const lv = this.train.levels[b]!;
      this.heights[b] = lv < 0 ? 0 : Math.max(this.h * 0.004, lv * scale);
    }
    const t = f.t;
    // Slow camera drift (P5): a few pixels over tens of seconds, never shake.
    const cam = [Math.sin(t * 0.071) * this.w * 0.004, Math.sin(t * 0.053 + 1.3) * this.h * 0.003];
    const glow = 0.35 + 0.65 * f.centroid;
    const pulse = Math.min(1, 0.5 * f.downbeat * (f.confident ? 1 : 0.3) + f.drop);
    this.uni.set([
      this.w,
      this.h,
      0,
      0,
      p.accent[0],
      p.accent[1],
      p.accent[2],
      glow,
      L.floorY,
      L.x0,
      L.gap,
      L.barW,
      L.maxH,
      pulse,
      f.drop,
      1 + 0.015 * f.kick * (f.confident ? 1 : 0),
      cam[0]!,
      cam[1]!,
      0.3,
      0, // no background haze: the dark field stays flat charcoal (YouTube bands any near-black gradient, Card 20)
      this.train.scroll,
    ]);
  }

  post(f: FeatureFrame): Partial<PostParams> {
    // The drop lifts the bars, not the whole dark field: a wide shallow glow bands after encoding (Card 19).
    return { bloom: 0.1 + 0.04 * f.drop, exposure: 1 + 0.1 * f.drop, bloomFloor: COLUMNS_BLOOM_FLOOR };
  }

  encode(enc: GPUCommandEncoder, target: RenderTarget, jitter: readonly [number, number]): void {
    this.uni[2] = jitter[0];
    this.uni[3] = jitter[1];
    this.device.queue.writeBuffer(this.ubo, 0, this.uni);
    this.device.queue.writeBuffer(this.hbuf, 0, this.heights);
    const pass = enc.beginRenderPass({
      colorAttachments: [
        { view: target.view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } },
      ],
    });
    pass.setPipeline(this.bgPipe);
    pass.setBindGroup(0, this.bgBind);
    pass.draw(3);
    pass.setPipeline(this.pipe);
    pass.setBindGroup(0, this.bind);
    pass.draw(6, SLOTS * 2 + 1);
    pass.end();
  }

  destroy(): void {
    this.ubo.destroy();
    this.hbuf.destroy();
  }
}
