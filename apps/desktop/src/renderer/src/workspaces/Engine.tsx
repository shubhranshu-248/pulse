import { useEffect, useRef, useState } from 'react';
import { adapterLabel, judgeProbe } from '../../../shared/probe';
import { getSession } from '../audio/session-store';
import type { SourceKind, XraySession } from '../audio/xray-session';
import { Icon, type IconName } from '../components/Icon';
import { GpuCanvas } from '../components/GpuCanvas';
import { XrayPanel, useSessionTick } from '../components/Xray';
import { useApp } from '../store';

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
  { name: 'Benchmarks', icon: 'gauge', phase: 'P3' },
  { name: 'Calibration', icon: 'target', phase: 'P3' },
];

function SourceButton(p: {
  kind: SourceKind;
  label: string;
  icon: IconName;
  active: SourceKind | null;
  busy: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      className={`source-btn ${p.active === p.kind ? 'on' : ''}`}
      disabled={p.disabled}
      onClick={p.onClick}
    >
      <Icon name={p.icon} />
      {p.busy === p.kind ? 'Starting…' : p.label}
    </button>
  );
}

function Sidebar({ session, error }: { session: XraySession | null; error: string }) {
  useSessionTick(session, 2);
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');
  const run = async (what: string, fn: () => Promise<void>): Promise<void> => {
    setBusy(what);
    setProblem('');
    try {
      await fn();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy('');
    }
  };
  const pick = async (f: File): Promise<void> => {
    if (!session) return;
    await run('file', async () => session.playFile(f.name, await f.arrayBuffer()));
  };
  const s = session?.stats;
  const a = s?.source === 'file' ? session?.analysis : null;
  const btn = { active: s?.source ?? null, busy, disabled: !session || busy !== '' };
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
      <input
        ref={file}
        type="file"
        accept="audio/*,.wav,.flac,.mp3,.aac,.m4a,.ogg"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void pick(f);
          e.target.value = '';
        }}
      />
      <div className="sources">
        <SourceButton
          {...btn}
          kind="file"
          label="Open song…"
          icon="file"
          onClick={() => file.current?.click()}
        />
        <SourceButton
          {...btn}
          kind="mic"
          label="Microphone"
          icon="mic"
          onClick={() => void run('mic', async () => session?.useMic())}
        />
        <SourceButton
          {...btn}
          kind="tab"
          label="System audio"
          icon="monitor"
          onClick={() => void run('tab', async () => session?.useTabAudio())}
        />
        {s?.source && (
          <button className="source-btn" onClick={() => session?.stopSource()}>
            <Icon name="stop" />
            Stop
          </button>
        )}
      </div>
      <div className="now-source">
        {s?.source ? (
          <>
            <div className="now-name">{s.sourceName}</div>
            <div className="muted small">
              {a
                ? `${a.bpm.toFixed(0)} BPM · ${a.key} ${a.mode} · ${Math.floor(a.durationSec / 60)}:${String(Math.round(a.durationSec % 60)).padStart(2, '0')}`
                : s.source === 'file'
                  ? 'analysing…'
                  : 'live input'}
            </div>
          </>
        ) : (
          <div className="muted small">
            Royalty-free or your own music only for anything that leaves this PC (R4).
          </div>
        )}
      </div>
      {(problem || error) && <p className="problems">{problem || error}</p>}
    </aside>
  );
}

export function Engine() {
  const [session, setSession] = useState<XraySession | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    getSession()
      .then(async (s) => {
        if (!alive) return;
        setSession(s);
        // --xray-file=<song> [--xray-seek=<s>] [--mute]: load a song on start (Card 13 captures).
        if ('pulse' in window && !s.stats.source) {
          const args = await window.pulse.xrayArgs();
          if (args.file)
            await s.playFile(args.file.name, args.file.bytes.buffer as ArrayBuffer, {
              offsetSec: args.seek,
              mute: args.mute,
            });
        }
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
        <div className="engine-row">
          <Listening session={session} />
          <Diagnostics />
        </div>
      </div>
    </section>
  );
}
