/// <reference types="@webgpu/types" />
import { blueNoise } from './bluenoise';
import { subframeTimes } from './clock';
import { DEFAULT_POST, type PostParams, type RenderCore, type RenderableScene } from './core';
import { taaJitter } from './jitter';
import { FULLSCREEN } from './wgsl/common';

/**
 * Studio frame output (8.3, P3 "quality fixed, time varies"). Each frame n is the average of
 * `samples` sub-frames spread over the shutter around t = n / fps; every sub-frame runs the whole
 * post chain with its own sub-pixel jitter (motion blur + anti-aliasing, no TAA history, so any
 * frame can be rendered on its own - crash resume). The average is then given film grain and a
 * 10-bit blue-noise dither and packed into rgb10a2unorm, which reads back byte-for-byte as FFmpeg's
 * x2bgr10le (4 bytes/pixel).
 */

const ACCUM_WGSL = /* wgsl */ `
${FULLSCREEN}
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var<uniform> w: vec4f;
@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  return vec4f(textureLoad(src, vec2i(in.pos.xy), 0).rgb * w.x, 1.0);
}
`;

const PACK_WGSL = /* wgsl */ `
${FULLSCREEN}
struct U { grain: f32, frame: f32, noiseSize: f32, levels: f32 };
@group(0) @binding(0) var acc: texture_2d<f32>;
@group(0) @binding(1) var noise: texture_2d<f32>;
@group(0) @binding(2) var<uniform> u: U;
fn hash(p: vec2f) -> f32 {
  var q = fract(p * vec2f(443.897, 441.423));
  q += dot(q, q.yx + 19.19);
  return fract((q.x + q.y) * q.x);
}
@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  var o = textureLoad(acc, vec2i(in.pos.xy), 0).rgb;
  // Film grain once per frame (not per sub-frame, which would average it away) - same as Live.
  let g = hash(in.pos.xy + vec2f(u.frame * 17.0, u.frame * 29.0)) - 0.5;
  o += g * u.grain * (0.4 + 0.6 * dot(o, vec3f(0.3333)));
  // Blue-noise dither to 10 bits (golden-ratio offset per frame, deterministic).
  let n = textureLoad(noise, vec2i(in.pos.xy) % vec2i(i32(u.noiseSize)), 0).r;
  let nt = fract(n + u.frame * 0.618034);
  o = floor(clamp(o, vec3f(0.0), vec3f(1.0)) * u.levels + nt) / u.levels;
  return vec4f(clamp(o, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;

export const STUDIO_FORMAT: GPUTextureFormat = 'rgb10a2unorm';
const NOISE = 64;

export interface StudioFrameRequest {
  core: RenderCore;
  scene: RenderableScene;
  /** Frame index; t = n / fps. */
  frame: number;
  fps: number;
  samples: number;
  shutter: number;
  /** Advance the scene to sub-frame time t (features + scene.update); returns the post overrides. */
  step(t: number): Partial<PostParams>;
  post?: Partial<PostParams>;
}

export class StudioFrameRenderer {
  readonly width: number;
  readonly height: number;
  private readonly device: GPUDevice;
  private readonly sub: GPUTexture;
  private readonly acc: GPUTexture;
  private readonly packed: GPUTexture;
  private readonly noise: GPUTexture;
  private readonly accumPipe: GPURenderPipeline;
  private readonly packPipe: GPURenderPipeline;
  private readonly accUbo: GPUBuffer;
  private readonly packUbo: GPUBuffer;
  private readonly bytesPerRow: number;
  private readonly readbacks: GPUBuffer[];
  private next = 0;

  constructor(device: GPUDevice, width: number, height: number) {
    this.device = device;
    this.width = width;
    this.height = height;
    const tex = (format: GPUTextureFormat, extra = 0) =>
      device.createTexture({
        size: [width, height],
        format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | extra,
      });
    this.sub = tex('rgba16float');
    this.acc = tex('rgba16float');
    this.packed = tex(STUDIO_FORMAT, GPUTextureUsage.COPY_SRC);
    this.noise = device.createTexture({
      size: [NOISE, NOISE],
      format: 'r32float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture({ texture: this.noise }, blueNoise(NOISE, 11), { bytesPerRow: NOISE * 4 }, [
      NOISE,
      NOISE,
    ]);
    const pipe = (code: string, format: GPUTextureFormat, blend?: GPUBlendState) => {
      const module = device.createShaderModule({ code });
      return device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vs_full' },
        fragment: { module, entryPoint: 'fs', targets: [{ format, ...(blend ? { blend } : {}) }] },
      });
    };
    const add: GPUBlendState = {
      color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'zero', operation: 'add' },
    };
    this.accumPipe = pipe(ACCUM_WGSL, 'rgba16float', add);
    this.packPipe = pipe(PACK_WGSL, STUDIO_FORMAT);
    const ubo = () =>
      device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.accUbo = ubo();
    this.packUbo = ubo();
    this.bytesPerRow = Math.ceil((width * 4) / 256) * 256;
    // Two read-back buffers so frame n+1 renders while frame n is mapped and piped to the encoder.
    this.readbacks = [0, 1].map(() =>
      device.createBuffer({
        size: this.bytesPerRow * height,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      }),
    );
  }

  /** Bytes of one tight frame (x2bgr10le). */
  get frameBytes(): number {
    return this.width * this.height * 4;
  }

  /**
   * Render frame n and start its read-back. Resolves to the tight x2bgr10le bytes; the returned
   * array is only valid until `release()` is called (it views the mapped buffer when rows are tight).
   */
  async renderFrame(r: StudioFrameRequest): Promise<{ bytes: Uint8Array; release: () => void }> {
    const dev = this.device;
    const times = subframeTimes(r.frame, r.fps, r.samples, r.shutter);
    const weight = 1 / times.length;
    dev.queue.writeBuffer(this.accUbo, 0, new Float32Array([weight, 0, 0, 0]));
    const accBg = dev.createBindGroup({
      layout: this.accumPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.sub.createView() },
        { binding: 1, resource: { buffer: this.accUbo } },
      ],
    });
    let grain = DEFAULT_POST.grain;
    times.forEach((t, i) => {
      const scenePost = r.step(t);
      const post: PostParams = { ...DEFAULT_POST, ...scenePost, ...r.post, ditherBits: 0, grain: 0 };
      grain = { ...DEFAULT_POST, ...scenePost, ...r.post }.grain;
      // Jitter: a Halton sequence over the sub-frames gives spatial AA from the same average.
      const jitter = times.length > 1 ? taaJitter(i, times.length) : ([0, 0] as const);
      r.core.render(r.scene, post, this.sub, { jitter, frameSeed: r.frame });
      const enc = dev.createCommandEncoder({ label: 'studio-accum' });
      const p = enc.beginRenderPass({
        colorAttachments: [
          {
            view: this.acc.createView(),
            loadOp: i === 0 ? 'clear' : 'load',
            storeOp: 'store',
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
          },
        ],
      });
      p.setPipeline(this.accumPipe);
      p.setBindGroup(0, accBg);
      p.draw(3);
      p.end();
      dev.queue.submit([enc.finish()]);
    });
    dev.queue.writeBuffer(this.packUbo, 0, new Float32Array([grain, r.frame % 4096, NOISE, 1023]));
    const enc = dev.createCommandEncoder({ label: 'studio-pack' });
    const p = enc.beginRenderPass({
      colorAttachments: [
        {
          view: this.packed.createView(),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
        },
      ],
    });
    p.setPipeline(this.packPipe);
    p.setBindGroup(
      0,
      dev.createBindGroup({
        layout: this.packPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: this.acc.createView() },
          { binding: 1, resource: this.noise.createView() },
          { binding: 2, resource: { buffer: this.packUbo } },
        ],
      }),
    );
    p.draw(3);
    p.end();
    const buf = this.readbacks[this.next]!;
    this.next = 1 - this.next;
    enc.copyTextureToBuffer({ texture: this.packed }, { buffer: buf, bytesPerRow: this.bytesPerRow }, [
      this.width,
      this.height,
    ]);
    dev.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const mapped = new Uint8Array(buf.getMappedRange());
    const tight = this.width * 4;
    let bytes: Uint8Array;
    if (this.bytesPerRow === tight) {
      bytes = mapped;
    } else {
      bytes = new Uint8Array(tight * this.height);
      for (let y = 0; y < this.height; y++)
        bytes.set(mapped.subarray(y * this.bytesPerRow, y * this.bytesPerRow + tight), y * tight);
    }
    return { bytes, release: () => buf.unmap() };
  }

  destroy(): void {
    [this.sub, this.acc, this.packed, this.noise].forEach((t) => t.destroy());
    [this.accUbo, this.packUbo, ...this.readbacks].forEach((b) => b.destroy());
  }
}

/** Unpack x2bgr10le bytes to 0-1 floats per channel (sync + banding checks, tests). */
export function unpackX2bgr10(bytes: Uint8Array, pixel: number): [number, number, number] {
  const o = pixel * 4;
  const v =
    ((bytes[o] ?? 0) |
      ((bytes[o + 1] ?? 0) << 8) |
      ((bytes[o + 2] ?? 0) << 16) |
      ((bytes[o + 3] ?? 0) << 24)) >>>
    0;
  return [(v & 1023) / 1023, ((v >>> 10) & 1023) / 1023, ((v >>> 20) & 1023) / 1023];
}
