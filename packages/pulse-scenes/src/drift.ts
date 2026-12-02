import {
  HDR_FORMAT,
  ticksBetween,
  type PostParams,
  type RenderTarget,
  type TierSettings,
} from '@pulse/render';
import type { FeatureFrame } from './features';
import { ADDITIVE, QUAD_WGSL, type Scene, type SceneOptions, type SceneParams } from './types';

/**
 * DRIFT (8.2, the raw-WebGPU showcase): up to 1M particles in a curl-noise flow, integrated in a
 * WGSL compute pass at a fixed 60 Hz, drawn as thin velocity streaks into a fading trail buffer.
 * Energy = flow speed, kick = a soft ripple, hats = shimmer, the drop = one ring that travels out.
 * Deterministic: seeded spawn + finite lifetimes with seeded respawn (bounds GPU-to-GPU drift, O6).
 */
const STEP_HZ = 60;
const REF_PARTICLES = 1 << 20;
const WG = 256;

const COMMON = /* wgsl */ `
struct P { pos: vec2f, prev: vec2f, life: f32, gen: f32, depth: f32, tint: f32 };
struct U {
  res: vec2f, jitter: vec2f,
  accent: vec4f,              // rgb linear, a = tinted share
  time: f32, dt: f32, speed: f32, count: f32,
  seed: f32, firstStep: f32, kickAge: f32, kickAmp: f32,
  dropAge: f32, dropAmp: f32, shimmer: f32, hatCount: f32,
  lineScale: f32, decay: f32, intensity: f32, unit: f32,
  heroCut: f32, midCut: f32, headCut: f32, _pad: f32,
};
@group(0) @binding(0) var<uniform> u: U;

fn hash11(x: u32) -> f32 {
  var v = x;
  v ^= v >> 16u; v *= 0x7feb352du; v ^= v >> 15u; v *= 0x846ca68bu; v ^= v >> 16u;
  return f32(v) / 4294967296.0;
}
fn hash3(a: u32, b: u32, c: u32) -> f32 { return hash11((a * 0x9E3779B1u) ^ hash32((b * 0x85EBCA77u) ^ c)); }
fn hash32(x: u32) -> u32 {
  var v = x;
  v ^= v >> 16u; v *= 0x7feb352du; v ^= v >> 15u; v *= 0x846ca68bu; v ^= v >> 16u;
  return v;
}
`;

const COMPUTE = /* wgsl */ `
${COMMON}
@group(0) @binding(1) var<storage, read_write> ps: array<P>;

fn g2(i: vec2i) -> vec2f {
  let h = hash32((u32(i.x) * 1597334677u) ^ (u32(i.y) * 3812015801u) ^ u32(u.seed));
  let a = f32(h) / 4294967296.0 * 6.2831853;
  return vec2f(cos(a), sin(a));
}
fn noise(p: vec2f) -> f32 {
  let i = vec2i(floor(p));
  let f = fract(p);
  let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let a = dot(g2(i), f);
  let b = dot(g2(i + vec2i(1, 0)), f - vec2f(1.0, 0.0));
  let c = dot(g2(i + vec2i(0, 1)), f - vec2f(0.0, 1.0));
  let d = dot(g2(i + vec2i(1, 1)), f - vec2f(1.0, 1.0));
  return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}
fn fbm(p: vec2f, t: f32) -> f32 {
  var s = 0.0; var a = 0.5; var q = p;
  for (var o = 0; o < 3; o++) {
    s += a * noise(q + vec2f(t * 0.021, -t * 0.013) * f32(o + 1));
    q = q * 2.03 + vec2f(17.1, 9.2);
    a *= 0.5;
  }
  return s;
}
fn flow(px: vec2f, t: f32) -> vec2f {
  let sc = 0.9 / u.unit;
  let p = px * sc;
  let e = 0.01;
  let dx = fbm(p + vec2f(0.0, e), t) - fbm(p - vec2f(0.0, e), t);
  let dy = -(fbm(p + vec2f(e, 0.0), t) - fbm(p - vec2f(e, 0.0), t));
  let curl = vec2f(dx, dy);
  // Normalising the curl then adding a steady drift bunches the flow into the P0 streamlines.
  let v = curl / max(length(curl), 1e-6) + vec2f(0.85, -0.25) * 1.2;
  return v / max(length(v), 1e-6);
}
fn ring(pos: vec2f, age: f32, amp: f32, speed: f32) -> vec2f {
  if (amp <= 0.0 || age < 0.0) { return vec2f(0.0); }
  let c = u.res * 0.5;
  let d = pos - c;
  let r = length(d);
  let front = age * speed * u.unit;
  let w = 0.035 * u.unit;
  let k = exp(-pow((r - front) / w, 2.0)) * amp * exp(-age * 1.2);
  return d / max(r, 1e-3) * k;
}

@compute @workgroup_size(${WG}) fn step(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= u32(u.count)) { return; }
  var p = ps[i];
  if (p.life <= 0.0) {
    // Seeded respawn: generation g of particle i always appears at the same place.
    p.gen += 1.0;
    let g = u32(p.gen);
    let m = 0.06 * u.unit;
    p.pos = vec2f(-m + hash3(i, g, 1u) * (u.res.x + 2.0 * m), -m + hash3(i, g, 2u) * (u.res.y + 2.0 * m));
    p.prev = p.pos;
    p.life = 2.5 + 4.0 * hash3(i, g, 3u);
    p.depth = hash3(i, g, 4u);
    p.tint = hash3(i, g, 5u);
  }
  if (u.firstStep > 0.5) { p.prev = p.pos; }
  let v = flow(p.pos, u.time);
  let sp = u.speed * u.unit * (0.35 + 0.9 * p.depth);
  let push = ring(p.pos, u.kickAge, u.kickAmp, 0.9) + ring(p.pos, u.dropAge, u.dropAmp, 0.45) * 1.2;
  p.pos += (v * sp + push * u.unit * 0.6) * u.dt;
  p.life -= u.dt;
  let m = 0.08 * u.unit;
  if (p.pos.x < -m || p.pos.y < -m || p.pos.x > u.res.x + m || p.pos.y > u.res.y + m) { p.life = 0.0; p.prev = p.pos; }
  ps[i] = p;
}
`;

const DRAW = /* wgsl */ `
${COMMON}
${QUAD_WGSL}
@group(0) @binding(1) var<storage, read> ps: array<P>;
const TEXT = vec3f(0.80, 0.79, 0.76);

struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) across: f32,
  @location(1) @interpolate(flat) col: vec4f, // rgb emission, a = half width (px)
};

// Three classes with fixed ABSOLUTE counts on every tier (P0 look = a few thousand distinct lines
// over faint flow dust): depth above heroCut = bright lines, above midCut = soft lines, rest = dust.
fn brightness(depth: f32) -> f32 {
  if (depth > u.heroCut) { return 0.3 + 0.55 * (depth - u.heroCut) / max(1.0 - u.heroCut, 1e-6); }
  if (depth > u.midCut) { return 0.008 + 0.02 * (depth - u.midCut) / max(u.heroCut - u.midCut, 1e-6); }
  return 0.00035 * u.lineScale;
}
fn widthOf(depth: f32) -> f32 {
  if (depth > u.heroCut) { return u.unit * 0.0011; }
  if (depth > u.midCut) { return u.unit * 0.0007; }
  return u.unit * 0.0004;
}

fn colourOf(i: u32, p: P) -> vec3f {
  var e = brightness(p.depth);
  e *= smoothstep(0.0, 0.4, p.life); // fade out before respawn
  // Hat shimmer: a seeded 6 % subset brightens on each hat.
  let sh = select(0.0, u.shimmer, hash11(i ^ (u32(u.hatCount) * 2654435761u)) < 0.06);
  e *= 1.0 + 2.5 * sh;
  let tinted = p.tint < u.accent.a;
  return select(TEXT, u.accent.rgb * 1.6, tinted) * e * u.intensity;
}

@vertex fn vs_line(@builtin(vertex_index) vi: u32) -> VOut {
  let i = vi / 6u;
  let p = ps[i];
  let q = quadCorner(vi % 6u);
  var o: VOut;
  var a = p.prev;
  var b = p.pos;
  var dir = b - a;
  let len = length(dir);
  if (len < 1e-4) { dir = vec2f(1.0, 0.0); } else { dir = dir / len; }
  let n = vec2f(-dir.y, dir.x);
  // P0 widths: 0.04 %-0.11 % of the short side, at least ~0.75 px; thinner lines dim instead.
  let wpx = widthOf(p.depth);
  let hw = max(wpx, 0.75) * 0.5 + 0.75;
  let along = mix(a - dir * 0.5, b + dir * 0.5, q.x);
  let px = along + n * (q.y - 0.5) * 2.0 * hw;
  o.pos = toClip(px, u.res, u.jitter);
  o.across = (q.y - 0.5) * 2.0 * hw;
  o.col = vec4f(colourOf(i, p) * min(1.0, wpx / 0.75), max(wpx, 0.75) * 0.5);
  if (p.life <= 0.0) { o.pos = vec4f(2.0, 2.0, 0.0, 1.0); }
  return o;
}
@fragment fn fs_line(in: VOut) -> @location(0) vec4f {
  let cover = clamp(in.col.a + 0.5 - abs(in.across), 0.0, 1.0);
  return vec4f(in.col.rgb * cover, 1.0);
}

// Heads: a sparse seeded subset of near particles gets a small bright dot (the P0 points).
@vertex fn vs_head(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VOut {
  let i = ii * 256u;
  let p = ps[i];
  let q = quadCorner(vi);
  var o: VOut;
  let r = u.unit * 0.0022;
  let px = p.pos + (q - 0.5) * 2.0 * (r + 1.0);
  o.pos = toClip(px, u.res, u.jitter);
  o.across = length((q - 0.5) * 2.0 * (r + 1.0));
  let bright = step(u.headCut, p.depth) * smoothstep(0.0, 0.5, p.life);
  o.col = vec4f(select(TEXT, u.accent.rgb * 1.6, p.tint < u.accent.a) * 2.2 * bright * u.intensity, r);
  if (bright <= 0.0 || p.life <= 0.0) { o.pos = vec4f(2.0, 2.0, 0.0, 1.0); }
  return o;
}
@fragment fn fs_head(in: VOut) -> @location(0) vec4f {
  let cover = clamp(in.col.a + 0.5 - in.across, 0.0, 1.0);
  return vec4f(in.col.rgb * cover, 1.0);
}

// Trail fade: multiply the trail by u.decay (blend constant does the work; this writes zero).
@vertex fn vs_full(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = array(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[i], 0.0, 1.0);
}
@fragment fn fs_fade() -> @location(0) vec4f { return vec4f(0.0, 0.0, 0.0, 1.0); }
`;

const COPY = /* wgsl */ `
${COMMON}
@group(0) @binding(1) var trail: texture_2d<f32>;
@vertex fn vs_full(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = array(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[i], 0.0, 1.0);
}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  var c = textureLoad(trail, vec2i(pos.xy), 0).rgb;
  // The drop ring itself: one soft accent circle travelling out (storyboard 1), no flash.
  if (u.dropAmp > 0.0) {
    let r = length(pos.xy - u.res * 0.5);
    let front = u.dropAge * 0.45 * u.unit + 0.18 * u.unit;
    let ringE = exp(-pow((r - front) / (0.004 * u.unit + 1.0), 2.0)) * u.dropAmp * exp(-u.dropAge * 1.1);
    c += u.accent.rgb * ringE * 1.4;
  }
  // Faint accent haze so the base never reads as flat black.
  let d = (pos.xy - u.res * 0.5) / u.unit;
  c += u.accent.rgb * 0.006 * exp(-dot(d, d) * 1.5);
  return vec4f(c, 1.0);
}
`;

export class DriftScene implements Scene {
  readonly id = 'DRIFT' as const;
  private readonly device: GPUDevice;
  private readonly seed: number;
  private readonly computePipe: GPUComputePipeline;
  private readonly linePipe: GPURenderPipeline;
  private readonly headPipe: GPURenderPipeline;
  private readonly fadePipe: GPURenderPipeline;
  private readonly copyPipe: GPURenderPipeline;
  private readonly ubo: GPUBuffer;
  private readonly stepUbos: GPUBuffer[] = [];
  private particles: GPUBuffer | null = null;
  private trail: GPUTexture | null = null;
  private count = 0;
  private w = 1;
  private h = 1;
  private uni = new Float32Array(28);
  /** Bright lines, soft lines and head dots per frame, whatever the tier (P0: ~2400 lines, a few hundred dots). */
  static readonly HEROES = 800;
  static readonly MIDS = 4000;
  static readonly HEADS = 400;
  private steps = 0;
  private lastT: number | null = null;
  private simTime = 0;

  constructor(o: SceneOptions) {
    const dev = o.device;
    this.device = dev;
    this.seed = o.seed;
    const cm = dev.createShaderModule({ code: COMPUTE, label: 'drift-compute' });
    this.computePipe = dev.createComputePipeline({
      layout: 'auto',
      compute: { module: cm, entryPoint: 'step' },
    });
    const dm = dev.createShaderModule({ code: DRAW, label: 'drift-draw' });
    const target = (blend?: GPUBlendState): GPUColorTargetState => ({
      format: HDR_FORMAT,
      ...(blend ? { blend } : {}),
    });
    this.linePipe = dev.createRenderPipeline({
      layout: 'auto',
      vertex: { module: dm, entryPoint: 'vs_line' },
      fragment: { module: dm, entryPoint: 'fs_line', targets: [target(ADDITIVE)] },
    });
    this.headPipe = dev.createRenderPipeline({
      layout: 'auto',
      vertex: { module: dm, entryPoint: 'vs_head' },
      fragment: { module: dm, entryPoint: 'fs_head', targets: [target(ADDITIVE)] },
    });
    this.fadePipe = dev.createRenderPipeline({
      layout: 'auto',
      vertex: { module: dm, entryPoint: 'vs_full' },
      fragment: {
        module: dm,
        entryPoint: 'fs_fade',
        targets: [
          target({
            color: { srcFactor: 'zero', dstFactor: 'constant', operation: 'add' },
            alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
          }),
        ],
      },
    });
    const pm = dev.createShaderModule({ code: COPY, label: 'drift-copy' });
    this.copyPipe = dev.createRenderPipeline({
      layout: 'auto',
      vertex: { module: pm, entryPoint: 'vs_full' },
      fragment: { module: pm, entryPoint: 'fs', targets: [target()] },
    });
    this.ubo = dev.createBuffer({
      size: this.uni.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    for (let s = 0; s < 4; s++)
      this.stepUbos.push(
        dev.createBuffer({
          size: this.uni.byteLength,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        }),
      );
  }

  get particleCount(): number {
    return this.count;
  }

  resize(width: number, height: number, tier: TierSettings): void {
    const sizeChanged = width !== this.w || height !== this.h;
    this.w = width;
    this.h = height;
    if (tier.particles !== this.count || !this.particles) {
      this.particles?.destroy();
      this.count = tier.particles;
      // Every particle starts dead with generation -1: the first step spawns generation 0 with a
      // seeded 2.5-6.5 s lifetime, so later respawns are naturally staggered.
      const init = new Float32Array(this.count * 8);
      for (let i = 0; i < this.count; i++) init[i * 8 + 5] = -1;
      this.particles = this.device.createBuffer({
        size: init.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.device.queue.writeBuffer(this.particles, 0, init);
      this.lastT = null;
    }
    if (sizeChanged || !this.trail) {
      this.trail?.destroy();
      this.trail = this.device.createTexture({
        size: [width, height],
        format: HDR_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      this.lastT = null;
    }
  }

  update(f: FeatureFrame, p: SceneParams): void {
    const t = f.t;
    this.steps = this.lastT === null ? 1 : ticksBetween(this.lastT, t, STEP_HZ, 4);
    this.lastT = t;
    const unit = Math.min(this.w, this.h);
    // Energy sets the flow speed (fraction of the short side per second).
    const energyDrive = f.confident ? f.energy : 0.6 * f.energy;
    const speed = 0.035 + 0.07 * energyDrive + 0.03 * f.drop;
    // Dust brightness scales with 1 / count so the total dust light is the same on every tier.
    const lineScale = REF_PARTICLES / this.count;
    const heroCut = 1 - Math.min(1, DriftScene.HEROES / this.count);
    const midCut = heroCut - Math.min(heroCut, DriftScene.MIDS / this.count);
    const headCut = 1 - Math.min(1, DriftScene.HEADS / Math.max(1, this.count / 256));
    const decay = Math.exp(-(1 / 60) / (1.0 + 0.6 * (1 - f.energy)));
    this.uni.set([
      this.w,
      this.h,
      0,
      0,
      p.accent[0],
      p.accent[1],
      p.accent[2],
      0.16 + 0.2 * f.energy,
      this.simTime,
      1 / STEP_HZ,
      speed,
      this.count,
      this.seed,
      1,
      Math.min(f.sinceKick, 1e4),
      f.confident ? 0.18 * f.kick : 0,
      Math.min(f.sinceDrop, 1e4),
      f.drop > 0 ? 1 : 0,
      f.hat,
      f.hatCount,
      lineScale,
      decay,
      0.55 + 0.45 * p.intensity,
      unit,
      heroCut,
      midCut,
      headCut,
      0,
    ]);
  }

  post(f: FeatureFrame): Partial<PostParams> {
    return { bloom: 0.06 + 0.06 * f.drop, exposure: 1 + 0.1 * f.drop };
  }

  encode(enc: GPUCommandEncoder, target: RenderTarget, jitter: readonly [number, number]): void {
    if (!this.particles || !this.trail) return;
    const dev = this.device;
    // Compute: fixed 60 Hz steps (same steps for the same t sequence = deterministic).
    for (let s = 0; s < this.steps; s++) {
      const u = this.uni.slice();
      u[8] = this.simTime;
      u[13] = s === 0 ? 1 : 0;
      dev.queue.writeBuffer(this.stepUbos[s]!, 0, u);
      this.simTime += 1 / STEP_HZ;
      const cp = enc.beginComputePass();
      cp.setPipeline(this.computePipe);
      cp.setBindGroup(
        0,
        dev.createBindGroup({
          layout: this.computePipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: this.stepUbos[s]! } },
            { binding: 1, resource: { buffer: this.particles } },
          ],
        }),
      );
      cp.dispatchWorkgroups(Math.ceil(this.count / WG));
      cp.end();
    }
    this.uni[2] = jitter[0];
    this.uni[3] = jitter[1];
    this.uni[8] = this.simTime;
    dev.queue.writeBuffer(this.ubo, 0, this.uni);
    const drawBind = (pipe: GPURenderPipeline): GPUBindGroup =>
      dev.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.ubo } },
          { binding: 1, resource: { buffer: this.particles! } },
        ],
      });
    // Trail: fade, then add this frame's streaks.
    const decay = this.steps === 0 ? 1 : this.uni[21]! ** this.steps;
    const tp = enc.beginRenderPass({
      colorAttachments: [{ view: this.trail.createView(), loadOp: 'load', storeOp: 'store' }],
    });
    tp.setPipeline(this.fadePipe);
    tp.setBlendConstant([decay, decay, decay, 1]);
    tp.draw(3);
    if (this.steps > 0) {
      tp.setPipeline(this.linePipe);
      tp.setBindGroup(0, drawBind(this.linePipe));
      tp.draw(6 * this.count);
    }
    tp.end();
    // Composite the trail + ring + haze into the scene target, then the heads on top.
    const pass = enc.beginRenderPass({
      colorAttachments: [
        { view: target.view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } },
      ],
    });
    pass.setPipeline(this.copyPipe);
    pass.setBindGroup(
      0,
      dev.createBindGroup({
        layout: this.copyPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.ubo } },
          { binding: 1, resource: this.trail.createView() },
        ],
      }),
    );
    pass.draw(3);
    pass.setPipeline(this.headPipe);
    pass.setBindGroup(0, drawBind(this.headPipe));
    pass.draw(6, Math.floor(this.count / 256));
    pass.end();
  }

  destroy(): void {
    this.particles?.destroy();
    this.trail?.destroy();
    this.ubo.destroy();
    for (const b of this.stepUbos) b.destroy();
  }
}
