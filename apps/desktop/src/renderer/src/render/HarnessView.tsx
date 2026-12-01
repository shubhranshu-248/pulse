import { GPU_PREFERENCE } from '../store';
import { useEffect, useRef, useState } from 'react';
import { runSoak } from './soak';
import { TIERS, acquireGpu, type Tier } from '@pulse/render';
import { AVAILABLE_SCENES, type SceneId } from '@pulse/scenes';
import { runBenchmark, runSceneTest } from './harness';

/** Full-window status for the render harness (--scene-test / --benchmark); quits when done. */
export function HarnessView() {
  const [line, setLine] = useState('Starting the render harness…');
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    void (async () => {
      const api = window.pulse;
      const args = await api.harnessArgs();
      try {
        const { device, info } = await acquireGpu(GPU_PREFERENCE);
        const gpu =
          `${info.vendor} ${info.architecture} ${info.description}${info.isFallbackAdapter ? ' (software fallback)' : ''}`.trim();
        const scene = (AVAILABLE_SCENES as readonly string[]).includes(args.scene)
          ? (args.scene as SceneId)
          : 'COLUMNS';
        if (args.mode === 'benchmark') {
          setLine(`Benchmarking ${scene} on ${gpu}…`);
          const r = await runBenchmark(device, scene, args.width, args.height);
          const report = { kind: 'benchmark', scene, gpu, size: `${args.width}x${args.height}`, ...r };
          await api.harnessWrite(`benchmark-${scene.toLowerCase()}.json`, JSON.stringify(report, null, 1));
          await api.harnessDone(
            `benchmark ${scene} pick=${r.pick} ${r.results.map((x) => `${x.tier}:p99=${x.p99Ms.toFixed(1)}`).join(' ')} gpu="${gpu}"${r.gpuErrors.length ? ` gpuErrors=${r.gpuErrors.length}` : ''}`,
            r.gpuErrors.length === 0,
          );
          return;
        }
        if (args.mode === 'soak') {
          const c = canvas.current;
          if (!c) throw new Error('no canvas');
          c.width = Math.round(c.clientWidth * (window.devicePixelRatio || 1));
          c.height = Math.round(c.clientHeight * (window.devicePixelRatio || 1));
          const xr = await api.xrayArgs();
          const soakTier =
            args.tier === 'auto'
              ? 'auto'
              : (TIERS as readonly string[]).includes(args.tier)
                ? (args.tier as Tier)
                : 'ultra';
          const r = await runSoak(
            c,
            { scene, tier: soakTier, seconds: args.seconds, ...(xr.file ? { file: xr.file } : {}) },
            (f) => setLine(`Soak ${scene} ${soakTier} ${Math.round(f * 100)} %`),
          );
          const name = `soak-${scene.toLowerCase()}-${String(soakTier)}-${args.seconds}s.json`;
          await api.harnessWrite(name, JSON.stringify(r, null, 1));
          const w = (r['gpuMs'] ?? r['frameIntervalMs']) as { p50: number; p99: number };
          await api.harnessDone(
            `soak ${scene} ${String(soakTier)} final=${String(r['finalTier'])} ${String(r['timing'])} p50=${w.p50.toFixed(2)}ms p99=${w.p99.toFixed(2)}ms dropped=${String(r['droppedFrames'])} changes=${(r['tierChanges'] as unknown[]).length} gpu="${String(r['gpu'])}"`,
            Boolean(r['pass']),
          );
          return;
        }
        const tier = (TIERS as readonly string[]).includes(args.tier) ? (args.tier as Tier) : 'ultra';
        setLine(`Rendering ${scene} (${tier}, ${args.width}x${args.height}) on ${gpu}…`);
        const r = (await runSceneTest(
          device,
          {
            scene,
            tier,
            width: args.width,
            height: args.height,
            fps: args.fps,
            seconds: args.seconds,
            from: args.from,
            stills: args.stills,
          },
          async (name, data) => {
            await api.harnessWrite(name, data);
          },
          (f) => setLine(`Rendering ${scene}… ${Math.round(f * 100)} %`),
        )) as {
          flash: { pass: boolean; generalPerSecond: number; redPerSecond: number; maxStep: number };
          frameMs: { p50: number; p99: number };
          gpuErrors: string[];
        };
        await api.harnessDone(
          `scene-test ${scene} ${tier} flash=${r.flash.pass ? 'pass' : 'FAIL'} general=${r.flash.generalPerSecond}/s red=${r.flash.redPerSecond}/s maxStep=${r.flash.maxStep.toFixed(3)} frame p50=${r.frameMs.p50.toFixed(1)}ms p99=${r.frameMs.p99.toFixed(1)}ms gpu="${gpu}"${r.gpuErrors.length ? ` gpuErrors=${r.gpuErrors.length}: ${r.gpuErrors[0]}` : ''}`,
          r.flash.pass,
        );
      } catch (e) {
        await api.harnessDone(`error ${e instanceof Error ? e.message : String(e)}`, false);
      }
    })();
  }, []);
  return (
    <div className="harness">
      <canvas ref={canvas} className="output-canvas" />
      <div className="harness-line">{line}</div>
    </div>
  );
}
