import { GPU_PREFERENCE } from '../store';
import { useEffect, useRef } from 'react';
import { APP_DEFAULT_ACCENT } from '@pulse/ui';
import { hslToRgb } from '../lib/color';

// Draws the pulse mark with a WGSL shader - proof that a real WebGPU pipeline runs in the app.
const SHADER = /* wgsl */ `
struct U { res: vec2f, time: f32, _pad: f32, accent: vec4f };
@group(0) @binding(0) var<uniform> u: U;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = array(vec2f(-1.0, -3.0), vec2f(-1.0, 1.0), vec2f(3.0, 1.0));
  return vec4f(p[i], 0.0, 1.0);
}
fn curve(x: f32) -> f32 { return 0.18 * exp(-pow((x - 0.5) / 0.075, 2.0)); }
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let uv = pos.xy / u.res;
  let aspect = u.res.x / u.res.y;
  let x = 0.12 + uv.x * 0.76;
  let y = (0.62 - uv.y) / aspect * 1.6;
  let f = curve(x);
  let df = (curve(x + 0.001) - curve(x - 0.001)) / 0.002;
  let d = abs(y - f) / sqrt(1.0 + df * df);
  let inside = step(0.0, uv.x) * step(uv.x, 1.0);
  let core = smoothstep(0.0045, 0.0015, d) * inside;
  let breath = 0.85 + 0.15 * sin(u.time * 1.57);
  let glow = exp(-d * 55.0) * 0.35 * breath + exp(-d * 14.0) * 0.08 * breath;
  let bg = vec3f(0.055, 0.059, 0.067);
  let text = vec3f(0.91, 0.90, 0.88);
  var col = bg + u.accent.rgb * glow + text * core;
  let v = 1.0 - 0.04 * smoothstep(0.35, 0.75, length(uv - 0.5));
  return vec4f(col * v, 1.0);
}`;

export function GpuCanvas() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !('gpu' in navigator)) return;
    let raf = 0;
    let stopped = false;
    let device: GPUDevice | null = null;
    void (async () => {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: GPU_PREFERENCE });
      if (!adapter || stopped) return;
      device = await adapter.requestDevice();
      const ctx = canvas.getContext('webgpu');
      if (!ctx || stopped) return;
      const format = navigator.gpu.getPreferredCanvasFormat();
      ctx.configure({ device, format, alphaMode: 'opaque' });
      const module = device.createShaderModule({ code: SHADER });
      const pipeline = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [{ format }] },
      });
      const ubo = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const bind = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: ubo } }],
      });
      const [r, g, b] = hslToRgb(
        APP_DEFAULT_ACCENT.hue,
        APP_DEFAULT_ACCENT.saturation,
        APP_DEFAULT_ACCENT.lightness,
      );
      const t0 = performance.now();
      const frame = (): void => {
        if (stopped || !device) return;
        const dpr = window.devicePixelRatio || 1;
        const w = Math.max(1, Math.round(canvas.clientWidth * dpr)),
          h = Math.max(1, Math.round(canvas.clientHeight * dpr));
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
        device.queue.writeBuffer(
          ubo,
          0,
          new Float32Array([w, h, (performance.now() - t0) / 1000, 0, r, g, b, 1]),
        );
        const enc = device.createCommandEncoder();
        const pass = enc.beginRenderPass({
          colorAttachments: [
            {
              view: ctx.getCurrentTexture().createView(),
              loadOp: 'clear',
              storeOp: 'store',
              clearValue: { r: 0.055, g: 0.059, b: 0.067, a: 1 },
            },
          ],
        });
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bind);
        pass.draw(3);
        pass.end();
        device.queue.submit([enc.finish()]);
        raf = requestAnimationFrame(frame);
      };
      frame();
    })();
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      device?.destroy();
    };
  }, []);
  return <canvas ref={ref} className="gpu-canvas" aria-label="WebGPU test render of the pulse mark" />;
}
