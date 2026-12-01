import { useEffect, useRef } from 'react';
import { createFeatureBus } from '@pulse/engine';
import { STAGE_CHANNEL, windowGpu, type StageMessage } from './live-runner';
import { Stage } from './stage';

/**
 * The projector window (stage mode): fullscreen, no chrome, renders whatever frame the main window
 * sends over the BroadcastChannel - same scene, controls and features, its own GPU context.
 */
export function OutputView() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    let stage: Stage | null = null;
    let ctx: GPUCanvasContext | null = null;
    let latest: StageMessage | null = null;
    let raf = 0;
    let stopped = false;
    const ch = new BroadcastChannel(STAGE_CHANNEL);
    ch.onmessage = (e: MessageEvent<StageMessage>) => {
      latest = e.data;
    };
    void windowGpu().then(({ device }) => {
      if (stopped) return;
      ctx = c.getContext('webgpu');
      if (!ctx) return;
      ctx.configure({ device, format: navigator.gpu.getPreferredCanvasFormat(), alphaMode: 'opaque' });
      stage = new Stage(device, createFeatureBus(), 'COLUMNS', 1);
      const loop = (): void => {
        if (stopped) return;
        raf = requestAnimationFrame(loop);
        const m = latest;
        if (!stage || !ctx || !m) return;
        const dpr = window.devicePixelRatio || 1;
        const w = Math.round(c.clientWidth * dpr);
        const h = Math.round(c.clientHeight * dpr);
        if (c.width !== w || c.height !== h) {
          c.width = w;
          c.height = h;
        }
        stage.setScene(m.scene);
        stage.configure(w, h, m.tier);
        stage.controls = m.controls;
        stage.renderFrame(m.frame, ctx.getCurrentTexture());
      };
      raf = requestAnimationFrame(loop);
    });
    document.body.style.cursor = 'none';
    // Esc closes the projector (with one screen it covers the app).
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') void window.pulse.closeOutput();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      stopped = true;
      cancelAnimationFrame(raf);
      ch.close();
      stage?.destroy();
    };
  }, []);
  return <canvas ref={canvas} className="output-canvas" />;
}
