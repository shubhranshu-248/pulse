import { GPU_PREFERENCE } from '../store';
import { useEffect, useRef, useState } from 'react';
import { runSoak } from './soak';
import { TIERS, acquireGpu, type Tier } from '@pulse/render';
import { AVAILABLE_SCENES, type SceneId } from '@pulse/scenes';
import { runBenchmark, runSceneTest } from './harness';
import { runStudioRender, runSyncTest, type StudioResult } from '../studio/job';
import { runBatch, runPropose } from '../studio/production';

function studioSummary(r: StudioResult): string {
  const s = r.sync
    ? ` sync=${r.sync.pass ? 'pass' : 'FAIL'} maxErr=${r.sync.maxAbsErrorMs.toFixed(1)}ms(${r.sync.maxAbsErrorFrames.toFixed(2)}f) mean=${r.sync.meanErrorMs.toFixed(1)}ms clicks=${r.sync.clicks} flashes=${r.sync.flashes}`
    : '';
  const b = r.banding.worst
    ? ` banding=${r.banding.worst.pass ? 'pass' : 'FAIL'}(${r.banding.worst.contoursPerMp.toFixed(0)}/MP)`
    : '';
  return `encoder=${r.encoder} frames=${r.frames} render=${r.renderSec.toFixed(1)}s (${r.framesPerSec.toFixed(2)} fps) flash=${r.flash.pass ? 'pass' : 'FAIL'}${s}${b} file="${r.file}"${r.problems.length ? ` problems="${r.problems.join('; ')}"` : ''}`;
}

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
        if (args.mode === 'studio') {
          const st = await api.studio.args();
          if (!st) throw new Error('no studio arguments');
          if (st.mode === 'encoders') {
            const r = await api.studio.encoders(true);
            await api.harnessWrite('encoders.json', JSON.stringify(r, null, 1));
            const ok = r.tests.filter((t) => t.ok);
            await api.harnessDone(
              `encoders ${r.tests.map((t) => `${t.encoder}:${t.ok ? `ok(${t.ms}ms)` : 'no'}`).join(' ')} pick=${ok[0]?.encoder ?? 'none'} ffmpeg="${r.version}"`,
              ok.length > 0,
            );
            return;
          }
          const progress = (p: { line: string; fraction: number; etaSec?: number }) =>
            setLine(
              `${p.line} ${Math.round(p.fraction * 100)} %${p.etaSec !== undefined && Number.isFinite(p.etaSec) ? ` · ${Math.ceil(p.etaSec / 60)} min left` : ''}`,
            );
          if (st.mode === 'propose') {
            const p = await runPropose(device, api.studio, progress);
            await api.harnessDone(`${p.line} gpu="${gpu}"`, p.ok);
            return;
          }
          if (st.mode === 'batch') {
            const b = await runBatch(device, gpu, api.studio, progress);
            await api.studio.write('batch-report.json', JSON.stringify(b, null, 1));
            const lines = b.results.map((x) => `${x.job}:${x.output}=${x.status}(${x.detail})`).join(' ');
            await api.harnessDone(`${b.line} ${lines}`, b.ok);
            return;
          }
          const r =
            st.mode === 'sync-test'
              ? await runSyncTest(device, gpu, api.studio, st, progress)
              : await runStudioRender(
                  device,
                  gpu,
                  api.studio,
                  {
                    song: st.song ?? '',
                    scene: (AVAILABLE_SCENES as readonly string[]).includes(st.scene)
                      ? (st.scene as SceneId)
                      : 'DRIFT',
                    seed: st.seed,
                    width: st.width,
                    height: st.height,
                    fps: st.fps,
                    codec: st.codec,
                    supersamples: st.supersamples,
                    seconds: st.seconds,
                  },
                  progress,
                );
          await api.harnessDone(`${st.mode} ${studioSummary(r)} gpu="${gpu}"`, r.ok);
          return;
        }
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
