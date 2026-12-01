import { HDR_FORMAT, type PostParams, type RenderTarget } from '@pulse/render';

/**
 * SYNC - a TEST-ONLY scene for the A/V sync harness (O3). Not in the scene catalogue and never on
 * the channel. A small square (1/8 of the height, centre) lights for `litSec` from each click time;
 * everything else stays at the charcoal base. It is small on purpose: no full-screen flash (R12).
 */
export class SyncScene {
  readonly id = 'SYNC' as const;
  private readonly device: GPUDevice;
  private readonly clicks: number[];
  private readonly litSec: number;
  private readonly pipe: GPURenderPipeline;
  private readonly ubo: GPUBuffer;
  private w = 1;
  private h = 1;
  private lit = 0;

  constructor(device: GPUDevice, clicks: number[], litSec = 0.1) {
    this.device = device;
    this.clicks = [...clicks].sort((a, b) => a - b);
    this.litSec = litSec;
    const module = device.createShaderModule({
      code: /* wgsl */ `
@group(0) @binding(0) var<uniform> u: vec4f;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = array(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[i], 0.0, 1.0);
}
@fragment fn fs() -> @location(0) vec4f { return vec4f(vec3f(u.x), 1.0); }
`,
    });
    this.pipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: HDR_FORMAT }] },
    });
    this.ubo = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  /** Is the square lit at time t? (Exposed for tests and the harness's expected-flash list.) */
  litAt(t: number): boolean {
    return this.clicks.some((c) => t >= c && t < c + this.litSec);
  }

  /** The square in pixels (x, y, w, h) at the current size. */
  square(): [number, number, number, number] {
    const s = Math.max(8, Math.round(this.h / 8));
    return [Math.round((this.w - s) / 2), Math.round((this.h - s) / 2), s, s];
  }

  resize(width: number, height: number): void {
    this.w = width;
    this.h = height;
  }

  update(t: number): void {
    this.lit = this.litAt(t) ? 1 : 0;
  }

  post(): Partial<PostParams> {
    // No bloom, CA, vignette or grain: the square's level must be exactly on/off per sub-frame.
    return { bloom: 0, ca: 0, vignette: 0, grain: 0 };
  }

  encode(enc: GPUCommandEncoder, target: RenderTarget): void {
    this.device.queue.writeBuffer(this.ubo, 0, new Float32Array([this.lit * 8, 0, 0, 0]));
    const p = enc.beginRenderPass({
      colorAttachments: [
        { view: target.view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } },
      ],
    });
    const [x, y, w, h] = this.square();
    p.setScissorRect(x, y, Math.min(w, target.width - x), Math.min(h, target.height - y));
    p.setPipeline(this.pipe);
    p.setBindGroup(
      0,
      this.device.createBindGroup({
        layout: this.pipe.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: this.ubo } }],
      }),
    );
    p.draw(3);
    p.end();
  }

  destroy(): void {
    this.ubo.destroy();
  }
}
