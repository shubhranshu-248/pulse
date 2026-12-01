import { useEffect, useState } from 'react';
import { adapterLabel, judgeProbe } from '../../../shared/probe';
import { getSession } from '../audio/session-store';
import type { XraySession } from '../audio/xray-session';
import { SourcePicker } from '../components/SourcePicker';
import { Icon, type IconName } from '../components/Icon';
import { GpuCanvas } from '../components/GpuCanvas';
import { XrayPanel, useSessionTick } from '../components/Xray';
import { useApp } from '../store';
import { LiveRunner } from '../render/live-runner';
import { useLive } from '../render/live-store';

const mb = (b: number): string =>
  b >= 1 << 30 ? `${(b / (1 << 30)).toFixed(1)} GB` : `${Math.round(b / (1 << 20))} MB`;

function Diagnostics() {
  const a = useApp((s) => s.adapter);
  if (!a)
    return (
      <div className="card">
        <p className="muted">Checking graphics…</p>
      </div>
    );
  const v = judgeProbe(a);
  const rows: [string, string][] = [
    ['Adapter', adapterLabel(a)],
    ['Vendor / architecture', `${a.vendor || '-'} / ${a.architecture || '-'}`],
    ['Features', `${a.featureCount}${a.shaderF16 ? ' · shader-f16' : ''}`],
    ['Max buffer / storage', `${mb(a.maxBufferSize)} / ${mb(a.maxStorageBufferBindingSize)}`],
    ['Cross-origin isolated', a.crossOriginIsolated ? 'yes' : 'no'],
    ['SharedArrayBuffer', a.sharedArrayBuffer ? 'available' : 'missing'],
  ];
  return (
    <div className="card diag">
      <div className="card-head">
        <h3>WebGPU adapter</h3>
        <span className="grow" />
        {v.ok ? (
          <span className="tag ok">
            <Icon name="check" />
            ready
          </span>
        ) : (
          <span className="tag err">
            <Icon name="alert" />
            problem
          </span>
        )}
      </div>
      <dl className="kv">
        {rows.map(([k, val]) => (
          <div key={k} className="kv-row">
            <dt>{k}</dt>
            <dd>{val}</dd>
          </div>
        ))}
      </dl>
      {v.problems.length > 0 && (
        <ul className="problems">
          {v.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      <div className="gpu-preview small">
        <GpuCanvas />
      </div>
    </div>
  );
}

const ms = (v: number, digits = 1): string => (Number.isFinite(v) ? `${v.toFixed(digits)} ms` : '-');

function Listening({ session }: { session: XraySession | null }) {
  useSessionTick(session, 4);
  const s = session?.stats;
  const st = session?.state;
  const lvo = s?.liveVsOffline;
  const rows: [string, string][] = s
    ? [
        ['Sample rate', `${(s.sampleRate / 1000).toFixed(1)} kHz`],
        ['Output + base latency', `${ms(s.outputLatencyMs)} + ${ms(s.baseLatencyMs)}`],
        ['Analysis backlog', ms(s.backlogMs)],
        ['Worker time / batch', ms(s.analysisMs, 2)],
        ['Dropped samples', String(s.skippedSamples)],
        [
          'Beat lock after',
          Number.isFinite(s.lockSec) ? `${s.lockSec.toFixed(1)} s` : st ? 'listening…' : '-',
        ],
        [
          'Live vs offline beats',
          lvo
            ? `${lvo.meanMs >= 0 ? '+' : ''}${lvo.meanMs.toFixed(1)} ms mean · ${lvo.maxAbsMs.toFixed(1)} max (n ${lvo.n})`
            : '-',
        ],
        [
          'Offline analysis',
          s.offline.status === 'running'
            ? `${Math.round(s.offline.fraction * 100)} % · ${s.offline.stage}`
            : s.offline.status === 'done'
              ? `done in ${ms(s.offline.ms, 0)}`
              : s.offline.status === 'error'
                ? `error: ${s.offline.error ?? ''}`
                : '-',
        ],
      ]
    : [];
  return (
    <div className="card listening">
      <div className="card-head">
        <h3>Listening</h3>
        <span className="grow" />
        <span className="muted">{s?.source ? s.sourceName : 'no source'}</span>
      </div>
      {s ? (
        <dl className="kv">
          {rows.map(([k, v]) => (
            <div key={k} className="kv-row">
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="muted pad">Starting audio…</p>
      )}
      {s?.error && <p className="problems pad">{s.error}</p>}
    </div>
  );
}

const NAV: { name: string; icon: IconName; phase?: string }[] = [
  { name: 'X-RAY', icon: 'eye' },
  { name: 'Modulation matrix', icon: 'sliders', phase: 'P6' },
  { name: 'Presets', icon: 'layers', phase: 'P6' },
  { name: 'Benchmarks', icon: 'gauge', phase: 'below' },
  { name: 'Calibration', icon: 'target', phase: 'Live' },
];

function Sidebar({ session, error }: { session: XraySession | null; error: string }) {
  return (
    <aside className="card engine-nav">
      <nav>
        {NAV.map((n) => (
          <div key={n.name} className={`nav-item ${n.phase ? 'off' : 'on'}`}>
            <Icon name={n.icon} />
            <span>{n.name}</span>
            {n.phase && <span className="tag">{n.phase}</span>}
          </div>
        ))}
      </nav>
      <div className="nav-section">SOURCE</div>
      <SourcePicker session={session} error={error} />
    </aside>
  );
}

/** GPU benchmark per quality tier (8.4): the Live tier pick, rerunnable here. */
function Benchmarks() {
  const { bench, benchmarking, setBench } = useLive();
  const run = async (): Promise<void> => {
    setBench(bench, true);
    try {
      const b = await LiveRunner.benchmark('DRIFT', 1920, 1080);
      setBench({ ...b, size: '1920x1080' }, false);
    } catch {
      setBench(bench, false);
    }
  };
  const worst = Math.max(20, ...(bench?.results.map((r) => r.p99Ms) ?? [0]));
  return (
    <div className="card bench">
      <div className="card-head">
        <h3>Benchmarks</h3>
        <span className="grow" />
        <span className="muted small">{bench ? `${bench.gpu} · DRIFT ${bench.size}` : 'not run yet'}</span>
      </div>
      <div className="pad">
        {bench?.results.map((r) => (
          <div key={r.tier} className="bench-row">
            <span className="bench-name">
              {r.tier}
              {bench.pick === r.tier && <span className="tag ok">selected</span>}
            </span>
            <span className="grow" />
            <span className="muted small">
              p50 {r.p50Ms.toFixed(1)} · p99 {r.p99Ms.toFixed(1)} ms
            </span>
            <div className="bench-bar">
              <span
                style={{ width: `${Math.min(100, (r.p99Ms / worst) * 100)}%` }}
                className={r.p99Ms <= 1000 / 60 ? '' : 'over'}
              />
            </div>
          </div>
        ))}
        <p className="muted small">
          Budget 16.7 ms (60 fps). Live drops one tier after 2 s over budget - never a stutter.
        </p>
        <button className="source-btn" disabled={benchmarking} onClick={() => void run()}>
          <Icon name="gauge" />
          {benchmarking ? 'Benchmarking…' : 'Run benchmark'}
        </button>
      </div>
    </div>
  );
}

export function Engine() {
  const [session, setSession] = useState<XraySession | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    getSession()
      .then((s) => {
        if (alive) setSession(s);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, []);

  // --xray-report=<file.json>: hand the numbers to the main process once a second.
  useEffect(() => {
    if (!session || !('pulse' in window)) return;
    const id = setInterval(() => {
      const a = session.analysis;
      void window.pulse.xrayReport({
        stats: session.stats,
        state: session.state,
        offline: a
          ? {
              bpm: a.bpm,
              key: `${a.key} ${a.mode}`,
              keyConfidence: a.keyConfidence,
              beats: a.beats.length,
              sections: a.sections.map((x) => x.label).join(''),
              drops: a.drops,
            }
          : null,
      });
    }, 1000);
    return () => clearInterval(id);
  }, [session]);

  return (
    <section className="engine">
      <Sidebar session={session} error={error} />
      <div className="engine-main">
        <XrayPanel session={session} />
        <div className="engine-row three">
          <Listening session={session} />
          <Benchmarks />
          <Diagnostics />
        </div>
      </div>
    </section>
  );
}
