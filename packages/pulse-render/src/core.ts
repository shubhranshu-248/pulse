/// <reference types="@webgpu/types" />
import { blueNoise } from './bluenoise';
import { GpuTimer } from './gpu-timer';
import { hexToRgb } from './color';
import { taaJitter } from './jitter';
import { TIER_SETTINGS, type Tier, type TierSettings } from './tiers';
import { BLOOM_DOWN_WGSL, BLOOM_UP_WGSL } from './wgsl/bloom';
import { COMPOSITE_WGSL } from './wgsl/composite';
import { TAA_WGSL } from './wgsl/taa';

/** Scene HDR format (16-bit float, 7.5). */
export const HDR_FORMAT: GPUTextureFormat = 'rgba16float';
/** The app and video base colour (7.1: charcoal, never pure black). */
export const BASE_COLOR = '#0E0F11';
const NOISE_SIZE = 64;

export interface RenderTarget {
  view: GPUTextureView;
  width: number;
  height: number;
  format: GPUTextureFormat;
}

/** What a scene must provide to the core (Section 10 scene contract, GPU half). */
export interface RenderableScene {
  /** Called when the scene resolution or tier changes. */
  resize(width: number, height: number, tier: TierSettings): void;
  /**
   * Record this frame into `target` (HDR, clear it). `jitter` = TAA sub-pixel offset in pixels;
   * apply it to clip-space positions: clip.xy += jitter * 2 / size (y flipped).
   */
  encode(encoder: GPUCommandEncoder, target: RenderTarget, jitter: readonly [number, number]): void;
}

export interface PostParams {
  /** Linear exposure multiplier. */
  exposure: number;
  /** Bloom blend 0-1 (energy conserving mix). */
  bloom: number;
  /** Bloom upsample radius in texels. */
  bloomRadius: number;
  /**
   * Bloom tail cut (linear, after the bloom mix): glow fainter than this fades out over 1x-3x.
   * Keeps wide near-black halos off the dark field (YouTube bands them, Card 20). 0 = off.
   */
  bloomFloor: number;
  /** Chromatic aberration strength (uv offset at the corners). */
  ca: number;
  /** Corner darkening 0-1 (7.6: 4 %). */
  vignette: number;
  /** Grain amplitude in output units (e.g. 1.5 / 255). */
  grain: number;
  /** Outro fade to the base colour 0-1. */
  fade: number;
  /** Output bit depth for the dither: 8 (screen), 10, or 0 = none (Studio sub-frames, dithered later). */
  ditherBits: 0 | 8 | 10;
}

export const DEFAULT_POST: PostParams = {
  exposure: 1,
  bloom: 0.06,
  bloomRadius: 1,
  bloomFloor: 0,
  ca: 0.0015,
  vignette: 0.04,
  grain: 1.6 / 255,
  fade: 0,
  ditherBits: 8,
};

export interface GpuInfo {
  vendor: string;
  architecture: string;
  description: string;
  isFallbackAdapter: boolean;
  timestampQuery: boolean;
}

/**
 * Acquire an adapter and a device. Default: the high-performance adapter (hybrid laptops: the NVIDIA
 * GPU, P1); 'low-power' picks the integrated GPU (the O4 adaptive-tier test).
 */
export async function acquireGpu(
  powerPreference: GPUPowerPreference = 'high-performance',
): Promise<{ adapter: GPUAdapter; device: GPUDevice; info: GpuInfo }> {
  if (!('gpu' in navigator)) throw new Error('WebGPU is not available in this window');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference });
  if (!adapter) throw new Error('No WebGPU adapter');
  const timestampQuery = adapter.features.has('timestamp-query');
  const device = await adapter.requestDevice({
    requiredFeatures: timestampQuery ? ['timestamp-query'] : [],
    requiredLimits: {
      maxStorageBufferBindingSize: Math.min(adapter.limits.maxStorageBufferBindingSize, 1 << 30),
      maxBufferSize: Math.min(adapter.limits.maxBufferSize, 1 << 30),
    },
  });
  const ai = adapter.info;
  return {
    adapter,
    device,
    info: {
      vendor: ai.vendor,
      architecture: ai.architecture,
      description: ai.description,
      isFallbackAdapter: Boolean((ai as { isFallbackAdapter?: boolean }).isFallbackAdapter),
      timestampQuery,
    },
  };
}

interface Tex {
  tex: GPUTexture;
  view: GPUTextureView;
  w: number;
  h: number;
}

/**
 * The render core (ADR-010): scene -> HDR -> TAA -> bloom -> composite -> canvas or texture.
 * One instance per window / output. Deterministic given (scene, frame index, params).
 */
export class RenderCore {
  readonly device: GPUDevice;
  private readonly sampler: GPUSampler;
  private readonly noise: GPUTexture;
  private readonly taaPipe: GPURenderPipeline;
  private readonly downPipe: GPURenderPipeline;
  private readonly upPipe: GPURenderPipeline;
  private readonly compositePipes = new Map<GPUTextureFormat, GPURenderPipeline>();
  private readonly compositeModule: GPUShaderModule;
  private readonly taaUbo: GPUBuffer;
  private readonly compUbo: GPUBuffer;
  private downUbos: GPUBuffer[] = [];
  private upUbos: GPUBuffer[] = [];
  private scene: Tex | null = null;
  private hist: [Tex, Tex] | null = null;
  private mips: Tex[] = [];
  private histIndex = 0;
  private histValid = false;
  private outW = 0;
  private outH = 0;
  private tierName: Tier = 'ultra';
  private tier: TierSettings = TIER_SETTINGS.ultra;
  private frame = 0;
  private timer: GpuTimer | null = null;
  private taaEnabled = true;

  constructor(device: GPUDevice) {
    this.device = device;
    this.sampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
    const ranks = blueNoise(NOISE_SIZE, 7);
    this.noise = device.createTexture({
      size: [NOISE_SIZE, NOISE_SIZE],
      format: 'r32float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture({ texture: this.noise }, ranks, { bytesPerRow: NOISE_SIZE * 4 }, [
      NOISE_SIZE,
      NOISE_SIZE,
    ]);
    const pipe = (code: string, blend?: GPUBlendState): GPURenderPipeline => {
      const module = device.createShaderModule({ code });
      return device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vs_full' },
        fragment: {
          module,
          entryPoint: 'fs',
          targets: [{ format: HDR_FORMAT, ...(blend ? { blend } : {}) }],
        },
      });
    };
    this.taaPipe = pipe(TAA_WGSL);
    this.downPipe = pipe(BLOOM_DOWN_WGSL);
    this.upPipe = pipe(BLOOM_UP_WGSL, {
      color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
    });
    this.compositeModule = device.createShaderModule({ code: COMPOSITE_WGSL });
    const ubo = (size: number): GPUBuffer =>
      device.createBuffer({ size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.taaUbo = ubo(16);
    this.compUbo = ubo(64);
  }

  get frameIndex(): number {
    return this.frame;
  }

  get currentTier(): Tier {
    return this.tierName;
  }

  get sceneSize(): { width: number; height: number } {
    return { width: this.scene?.w ?? 0, height: this.scene?.h ?? 0 };
  }

  /** Set output size and quality tier; reallocates targets when they change. Returns true if they did. */
  configure(width: number, height: number, tier: Tier, scene?: RenderableScene): boolean {
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    if (w === this.outW && h === this.outH && tier === this.tierName && this.scene) return false;
    this.outW = w;
    this.outH = h;
    this.tierName = tier;
    this.tier = TIER_SETTINGS[tier];
    const sw = Math.max(1, Math.round(w * this.tier.renderScale));
    const sh = Math.max(1, Math.round(h * this.tier.renderScale));
    this.destroyTargets();
    const make = (tw: number, th: number): Tex => {
      const tex = this.device.createTexture({
        size: [tw, th],
        format: HDR_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
      });
      return { tex, view: tex.createView(), w: tw, h: th };
    };
    this.scene = make(sw, sh);
    this.hist = [make(sw, sh), make(sw, sh)];
    this.histValid = false;
    this.mips = [];
    let mw = sw;
    let mh = sh;
    for (let i = 0; i < this.tier.bloomLevels; i++) {
      mw = Math.max(1, mw >> 1);
      mh = Math.max(1, mh >> 1);
      this.mips.push(make(mw, mh));
      if (mw === 1 && mh === 1) break;
    }
    const ubo = (): GPUBuffer =>
      this.device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.downUbos = this.mips.map(ubo);
    this.upUbos = this.mips.map(ubo);
    scene?.resize(sw, sh, this.tier);
    return true;
  }

  /**
   * Report each frame's GPU time (timestamp queries; ms) to `fn`. Returns false when the GPU has no
   * timestamp support - callers then fall back to frame pacing.
   */
  onGpuTime(fn: ((gpuMs: number) => void) | null): boolean {
    this.timer?.destroy();
    this.timer = fn ? new GpuTimer(this.device, fn) : null;
    return this.timer?.supported ?? false;
  }

  /** Hand the current scene size + tier to a newly created scene (scene switch). */
  attach(scene: RenderableScene): void {
    if (this.scene) scene.resize(this.scene.w, this.scene.h, this.tier);
    this.histValid = false;
  }

  /**
   * Temporal AA on/off (default on, per tier). Studio turns it off: its sub-frames each get their own
   * jitter and are averaged, which anti-aliases without history (frame-exact, resumable at any frame).
   */
  setTemporalAA(on: boolean): void {
    this.taaEnabled = on;
    this.histValid = false;
  }

  /** Restart temporal history (scene cut, seek). */
  resetHistory(): void {
    this.histValid = false;
  }

  private compositePipe(format: GPUTextureFormat): GPURenderPipeline {
    let p = this.compositePipes.get(format);
    if (!p) {
      p = this.device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: this.compositeModule, entryPoint: 'vs_full' },
        fragment: { module: this.compositeModule, entryPoint: 'fs', targets: [{ format }] },
      });
      this.compositePipes.set(format, p);
    }
    return p;
  }

  /**
   * Render one frame of `scene` into `output` (a canvas texture or an rgba16float texture for
   * read-back). Submits the work and returns the frame index used.
   */
  render(
    scene: RenderableScene,
    post: PostParams,
    output: GPUTexture,
    opts: { jitter?: readonly [number, number]; frameSeed?: number } = {},
  ): number {
    if (!this.scene || !this.hist) throw new Error('RenderCore.configure() first');
    const dev = this.device;
    const enc = dev.createCommandEncoder({ label: 'pulse-frame' });
    const taa = this.tier.taa && this.taaEnabled;
    const jitter: readonly [number, number] = opts.jitter ?? (taa ? taaJitter(this.frame) : [0, 0]);
    this.timer?.begin(enc);
    scene.encode(
      enc,
      { view: this.scene.view, width: this.scene.w, height: this.scene.h, format: HDR_FORMAT },
      jitter,
    );

    // TAA resolve into the history ping-pong.
    let resolved = this.scene;
    if (taa) {
      const prev = this.hist[this.histIndex]!;
      const next = this.hist[1 - this.histIndex]!;
      dev.queue.writeBuffer(this.taaUbo, 0, new Float32Array([0.12, this.histValid ? 0 : 1, 0, 0]));
      const bg = dev.createBindGroup({
        layout: this.taaPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: this.scene.view },
          { binding: 1, resource: prev.view },
          { binding: 2, resource: { buffer: this.taaUbo } },
        ],
      });
      this.pass(enc, next.view, this.taaPipe, bg);
      this.histIndex = 1 - this.histIndex;
      this.histValid = true;
      resolved = next;
    }

    // Bloom: downsample chain then tent upsample added back up.
    let src = resolved;
    this.mips.forEach((m, i) => {
      dev.queue.writeBuffer(
        this.downUbos[i]!,
        0,
        new Float32Array([1 / src.w, 1 / src.h, i === 0 ? 1 : 0, 0]),
      );
      const bg = dev.createBindGroup({
        layout: this.downPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: src.view },
          { binding: 1, resource: this.sampler },
          { binding: 2, resource: { buffer: this.downUbos[i]! } },
        ],
      });
      this.pass(enc, m.view, this.downPipe, bg);
      src = m;
    });
    for (let i = this.mips.length - 1; i > 0; i--) {
      const from = this.mips[i]!;
      const to = this.mips[i - 1]!;
      dev.queue.writeBuffer(
        this.upUbos[i]!,
        0,
        new Float32Array([1 / from.w, 1 / from.h, post.bloomRadius, 0]),
      );
      const bg = dev.createBindGroup({
        layout: this.upPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: from.view },
          { binding: 1, resource: this.sampler },
          { binding: 2, resource: { buffer: this.upUbos[i]! } },
        ],
      });
      this.pass(enc, to.view, this.upPipe, bg, 'load');
    }

    // Composite to the output.
    const base = hexToRgb(BASE_COLOR);
    dev.queue.writeBuffer(
      this.compUbo,
      0,
      new Float32Array([
        post.exposure,
        post.bloom,
        post.ca,
        post.vignette,
        post.grain,
        post.ditherBits === 0 ? 0 : 1 / (post.ditherBits === 10 ? 1023 : 255),
        post.fade,
        (opts.frameSeed ?? this.frame) % 4096,
        base[0],
        base[1],
        base[2],
        1,
        NOISE_SIZE,
        1 / Math.max(1, this.mips.length), // the upsample chain sums the levels
        post.bloomFloor,
        0,
      ]),
    );
    const cp = this.compositePipe(output.format);
    const bloomTex = this.mips[0] ?? resolved;
    const cbg = dev.createBindGroup({
      layout: cp.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: resolved.view },
        { binding: 1, resource: bloomTex.view },
        { binding: 2, resource: this.sampler },
        { binding: 3, resource: this.noise.createView() },
        { binding: 4, resource: { buffer: this.compUbo } },
      ],
    });
    this.pass(enc, output.createView(), cp, cbg);
    const report = this.timer?.end(enc) ?? null;
    dev.queue.submit([enc.finish()]);
    report?.();
    return this.frame++;
  }

  private pass(
    enc: GPUCommandEncoder,
    view: GPUTextureView,
    pipe: GPURenderPipeline,
    bg: GPUBindGroup,
    load: GPULoadOp = 'clear',
  ): void {
    const p = enc.beginRenderPass({
      colorAttachments: [{ view, loadOp: load, storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
    });
    p.setPipeline(pipe);
    p.setBindGroup(0, bg);
    p.draw(3);
    p.end();
  }

  private destroyTargets(): void {
    this.scene?.tex.destroy();
    this.hist?.forEach((t) => t.tex.destroy());
    this.mips.forEach((t) => t.tex.destroy());
    this.downUbos.forEach((b) => b.destroy());
    this.upUbos.forEach((b) => b.destroy());
  }

  destroy(): void {
    this.timer?.destroy();
    this.destroyTargets();
    this.noise.destroy();
    this.taaUbo.destroy();
    this.compUbo.destroy();
  }
}

/** An rgba16float output texture for exact read-back (Studio, flash test). */
export function createReadbackTarget(device: GPUDevice, width: number, height: number): GPUTexture {
  return device.createTexture({
    size: [width, height],
    format: 'rgba16float',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING,
  });
}

/** Read an rgba16float texture back as raw half floats (row padding removed). */
export async function readbackHalf(device: GPUDevice, tex: GPUTexture): Promise<Uint16Array> {
  const w = tex.width;
  const h = tex.height;
  const bytesPerRow = Math.ceil((w * 8) / 256) * 256;
  const buf = device.createBuffer({
    size: bytesPerRow * h,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow }, [w, h]);
  device.queue.submit([enc.finish()]);
  await buf.mapAsync(GPUMapMode.READ);
  const src = new Uint16Array(buf.getMappedRange());
  const out = new Uint16Array(w * h * 4);
  const rowHalves = bytesPerRow / 2;
  for (let y = 0; y < h; y++) out.set(src.subarray(y * rowHalves, y * rowHalves + w * 4), y * w * 4);
  buf.unmap();
  buf.destroy();
  return out;
}
