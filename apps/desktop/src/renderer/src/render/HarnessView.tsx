import { useEffect, useState } from 'react';
import { TIERS, acquireGpu, type Tier } from '@pulse/render';
import { AVAILABLE_SCENES, type SceneId } from '@pulse/scenes';
import { runBenchmark, runSceneTest } from './harness';

/** Full-window status for the render harness (--scene-test / --benchmark); quits when done. */
export function HarnessView() {
  const [line, setLine] = useState('Starting the render harness…');
  useEffect(() => {
    void (async () => {
      const api = window.pulse;
      const args = await api.harnessArgs();
      try {
        const { device, info } = await acquireGpu();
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
  return <div className="harness">{line}</div>;
}
