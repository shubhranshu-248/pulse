import { useEffect, useRef, useState } from 'react';
import { acquireGpu } from '@pulse/render';
import { AVAILABLE_SCENES, sceneInfo, type SceneId } from '@pulse/scenes';
import type { EncoderReport } from '../../../shared/studio';
import { Icon } from '../components/Icon';
import { GPU_PREFERENCE } from '../store';
import { runStudioRender, type StudioProgress, type StudioResult } from '../studio/job';
import { ledgerRows, type LedgerRow } from '../studio/production';

const SIZES = { '4K': [3840, 2160], '1080p': [1920, 1080] } as const;
type SizeName = keyof typeof SIZES;

const mmss = (s: number): string =>
  Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : '-';

/** Licence ledger (read-only, R4): every track and the platforms it may go to. */
function Ledger() {
  const [data, setData] = useState<{ path: string; rows: LedgerRow[]; error: string | null } | null>(null);
  useEffect(() => {
    let live = true;
    void ledgerRows(window.pulse.studio).then((x) => {
      if (live) setData(x);
    });
    return () => {
      live = false;
    };
  }, []);
  const tag = (ok: boolean, label: string, why: string[]) => (
    <span className={`tag ${ok ? 'ok' : 'err'}`} title={ok ? `${label}: allowed` : why.join('\n')}>
      {label}
    </span>
  );
  return (
    <div className="card">
      <div className="card-head">
        <h3>Licence ledger</h3>
        <span className="grow" />
        <span className="muted small">read-only</span>
      </div>
      {!data ? (
        <p className="muted small pad">Reading the ledger…</p>
      ) : data.error ? (
        <ul className="problems">
          <li>{data.error}</li>
        </ul>
      ) : (
        <dl className="kv">
          {data.rows.map((r) => (
            <div key={r.id} className="kv-row" title={[...r.problems, ...r.warnings].join('\n')}>
              <dt>
                {r.title} <span className="muted">· {r.artist}</span>
              </dt>
              <dd className="row-gap">
                {tag(r.youtube, 'YouTube', r.problems)}
                {tag(r.shorts, 'Shorts', r.problems)}
                {tag(r.instagram, 'Reels', r.problems)}
              </dd>
            </div>
          ))}
          {data.rows.length === 0 && <p className="muted small pad">No tracks yet.</p>}
        </dl>
      )}
      <p className="muted small pad path" title={data?.path}>
        {data?.path}
      </p>
    </div>
  );
}

function Encoders() {
  const [r, setR] = useState<EncoderReport | null>(null);
  const [busy, setBusy] = useState(false);
  const test = async (force: boolean): Promise<void> => {
    setBusy(true);
    try {
      setR(await window.pulse.studio.encoders(force));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    let live = true;
    void window.pulse.studio.encoders(false).then((x) => {
      if (live) setR(x);
    });
    return () => {
      live = false;
    };
  }, []);
  const pick = r?.tests.find((t) => t.ok)?.encoder;
  return (
    <div className="card">
      <div className="card-head">
        <h3>Encoders</h3>
        <span className="grow" />
        <button className="chip-btn" disabled={busy} onClick={() => void test(true)}>
          {busy ? 'Testing…' : 'Test again'}
        </button>
      </div>
      {!r ? (
        <p className="muted small pad">Self-testing 10-bit encoders…</p>
      ) : (
        <>
          <dl className="kv">
            {r.tests.map((t) => (
              <div key={t.encoder} className="kv-row">
                <dt>{t.encoder}</dt>
                <dd>
                  {t.ok ? (
                    <span className={`tag ${t.encoder === pick ? 'ok' : ''}`}>
                      {t.encoder === pick ? 'in use' : 'works'}
                    </span>
                  ) : (
                    <span className="muted" title={t.error}>
                      not available
                    </span>
                  )}
                </dd>
              </div>
            ))}
          </dl>
          <p className="muted small pad">
            {r.version.replace(/ Copyright.*/, '')}. Same quality on every encoder - only time differs.
          </p>
        </>
      )}
    </div>
  );
}

function Checks({ r }: { r: StudioResult }) {
  const rows: [string, boolean, string][] = [
    ['Flashes (R12)', r.flash.pass, `${r.flash.generalPerSecond}/s max · red ${r.flash.redPerSecond}/s`],
  ];
  if (r.banding.worst)
    rows.push([
      'Banding (O5)',
      r.banding.worst.pass,
      `${r.banding.worst.contoursPerMp.toFixed(0)} contours / MP (8-bit view)`,
    ]);
  if (r.sync) rows.push(['A/V sync (O3)', r.sync.pass, `max ${r.sync.maxAbsErrorMs.toFixed(1)} ms`]);
  return (
    <dl className="kv">
      {rows.map(([k, ok, v]) => (
        <div key={k} className="kv-row">
          <dt>{k}</dt>
          <dd>
            <span className={`tag ${ok ? 'ok' : 'err'}`}>
              <Icon name={ok ? 'check' : 'alert'} />
              {ok ? 'pass' : 'fail'}
            </span>{' '}
            <span className="muted">{v}</span>
          </dd>
        </div>
      ))}
      <div className="kv-row">
        <dt>Render</dt>
        <dd>
          {r.frames} frames in {mmss(r.renderSec)} ({r.framesPerSec.toFixed(1)} fps) · {r.encoder} ·{' '}
          {Math.round(r.bytes / (1 << 20))} MB
        </dd>
      </div>
    </dl>
  );
}

/** Studio (P4): render one song frame-exact to a 10-bit master and verify it. Library, ledger, art director and queue arrive in P5. */
export function Studio() {
  const [song, setSong] = useState<string | null>(null);
  const [out, setOut] = useState('');
  const [scene, setScene] = useState<SceneId>('DRIFT');
  const [seed, setSeed] = useState(1);
  const [size, setSize] = useState<SizeName>('4K');
  const [codec, setCodec] = useState<'auto' | 'hevc' | 'av1'>('auto');
  const [samples, setSamples] = useState(8);
  const [progress, setProgress] = useState<StudioProgress | null>(null);
  const [result, setResult] = useState<StudioResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stop = useRef(false);
  const running = progress !== null && progress.phase !== 'done';

  useEffect(() => {
    void window.pulse.studio.defaultOut().then(setOut);
  }, []);

  const render = async (): Promise<void> => {
    if (!song) return;
    stop.current = false;
    setResult(null);
    setError(null);
    setProgress({ phase: 'encoders', fraction: 0, line: 'Starting…' });
    try {
      await window.pulse.studio.setOut(out);
      const { device, info } = await acquireGpu(GPU_PREFERENCE);
      const [width, height] = SIZES[size];
      const r = await runStudioRender(
        device,
        `${info.vendor} ${info.description}`.trim(),
        window.pulse.studio,
        { song, scene, seed, width, height, fps: 60, codec, supersamples: samples, seconds: 0 },
        setProgress,
        () => stop.current,
      );
      device.destroy();
      setResult(r);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setProgress(null);
    }
  };

  const name = song?.split(/[\\/]/).pop();
  return (
    <div className="studio">
      <div className="card">
        <div className="card-head">
          <h3>Render</h3>
          <span className="tag">test render · not for upload</span>
        </div>
        <div className="pad">
          <div className="studio-form">
            <label>Song</label>
            <div className="row-gap">
              <button
                className="chip-btn"
                disabled={running}
                onClick={() => void window.pulse.studio.pickSong().then((f) => f && setSong(f))}
              >
                <Icon name="file" />
                {name ?? 'Choose a song'}
              </button>
            </div>
            <label>Scene</label>
            <div className="row-gap">
              {AVAILABLE_SCENES.map((id) => (
                <button
                  key={id}
                  className={`chip-btn ${scene === id ? 'on' : ''}`}
                  disabled={running}
                  onClick={() => setScene(id)}
                >
                  {sceneInfo(id).name}
                </button>
              ))}
              <span className="muted small">seed</span>
              <input
                className="num"
                type="number"
                min={0}
                value={seed}
                disabled={running}
                onChange={(e) => setSeed(Math.max(0, Math.round(Number(e.target.value))))}
              />
            </div>
            <label>Format</label>
            <div className="row-gap">
              {(Object.keys(SIZES) as SizeName[]).map((s) => (
                <button
                  key={s}
                  className={`chip-btn ${size === s ? 'on' : ''}`}
                  disabled={running}
                  onClick={() => setSize(s)}
                >
                  {s}60
                </button>
              ))}
              {(['auto', 'hevc', 'av1'] as const).map((c) => (
                <button
                  key={c}
                  className={`chip-btn ${codec === c ? 'on' : ''}`}
                  disabled={running}
                  onClick={() => setCodec(c)}
                >
                  {c === 'auto' ? 'Auto codec' : c.toUpperCase()}
                </button>
              ))}
              <span className="muted small">10-bit · motion blur</span>
              <select
                className="display-pick"
                value={samples}
                disabled={running}
                onChange={(e) => setSamples(Number(e.target.value))}
              >
                {[4, 8, 16].map((n) => (
                  <option key={n} value={n}>
                    {n} sub-frames
                  </option>
                ))}
              </select>
            </div>
            <label>Folder</label>
            <div className="row-gap">
              <span className="muted small path">{out}</span>
              <button
                className="chip-btn"
                disabled={running}
                onClick={() => void window.pulse.studio.pickOut().then((d) => d && setOut(d))}
              >
                Change
              </button>
            </div>
          </div>
          <div className="row-gap studio-go">
            {running ? (
              <button className="source-btn" onClick={() => (stop.current = true)}>
                <Icon name="stop" />
                Stop
              </button>
            ) : (
              <button className="source-btn on" disabled={!song} onClick={() => void render()}>
                <Icon name="film" />
                Render and check
              </button>
            )}
          </div>
          {progress && (
            <div className="studio-progress">
              <div className="bench-bar">
                <span style={{ width: `${Math.round(progress.fraction * 100)}%` }} />
              </div>
              <span className="small">
                {progress.line}
                {progress.phase === 'render' &&
                  progress.etaSec !== undefined &&
                  ` · ${progress.rate?.toFixed(1)} fps · ${mmss(progress.etaSec)} left`}
              </span>
            </div>
          )}
          {error && (
            <ul className="problems">
              <li>{error}</li>
            </ul>
          )}
          {result && (
            <>
              <Checks r={result} />
              <button className="chip-btn" onClick={() => void window.pulse.studio.reveal(result.file)}>
                Show the file
              </button>
            </>
          )}
          <p className="muted small">
            Test renders carry no licence-ledger entry and must not be uploaded publicly. Channel videos come
            from the batch queue (--propose, then --batch), which checks the ledger first.
          </p>
        </div>
      </div>
      <Encoders />
      <Ledger />
    </div>
  );
}
