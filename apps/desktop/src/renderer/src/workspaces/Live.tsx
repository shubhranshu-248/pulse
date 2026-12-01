import { useCallback, useEffect, useRef, useState } from 'react';
import { APP_DEFAULT_ACCENT, accentFor } from '@pulse/ui';
import { AVAILABLE_SCENES, SCENES, type SceneId } from '@pulse/scenes';
import { getSession } from '../audio/session-store';
import type { XraySession } from '../audio/xray-session';
import { Icon } from '../components/Icon';
import { SourcePicker } from '../components/SourcePicker';
import { useSessionTick } from '../components/Xray';
import type { DisplayInfo } from '../../../shared/harness';
import { LiveRunner, windowGpu } from '../render/live-runner';
import { useLive } from '../render/live-store';

const DECK = SCENES.filter((s) => s.id !== 'XRAY');
const TAPS = 16;

/** Key the stage should colour by: live key when confident, else the offline key of a file. */
function stageKey(session: XraySession | null): { key: string | null; mode: 'major' | 'minor' } {
  const st = session?.state;
  if (st && st.keyConfidence > 0.3) return { key: st.key, mode: st.mode };
  const a = session?.stats.source === 'file' ? session.analysis : null;
  if (a && a.keyConfidence > 0.2) return { key: a.key, mode: a.mode };
  return { key: null, mode: 'major' };
}

function Listening({ session }: { session: XraySession | null }) {
  useSessionTick(session, 8);
  const st = session?.state;
  const { key, mode } = stageKey(session);
  const hue = key ? accentFor(key, mode, 0.5, 0.5).hue : APP_DEFAULT_ACCENT.hue;
  const a = session?.stats.source === 'file' ? session.analysis : null;
  const songNow = session ? session.heardTime() - session.songStart : 0;
  const section = a?.sections.find((s) => songNow >= s.start && songNow < s.end);
  const next =
    st?.locked && session ? Math.max(0, Math.round((st.nextBeatTime - session.heardTime()) * 1000)) : null;
  return (
    <div className="card">
      <div className="card-head">
        <h3>Listening</h3>
        <span className="grow" />
        <span className={`tag ${st?.locked ? 'ok' : ''}`}>
          {st?.locked ? 'locked' : session?.stats.source ? 'listening' : 'idle'}
        </span>
      </div>
      <div className="pad">
        <div className="big-bpm">
          {st?.locked ? st.bpm.toFixed(1) : '—'}
          <span className="muted small"> BPM</span>
          <span className="grow" />
          <span className="muted small">conf {st ? st.bpmConfidence.toFixed(2) : '-'}</span>
        </div>
        <div className="bar-dots">
          {[0, 1, 2, 3].map((i) => (
            <span key={i} className={st?.locked && st.nextBarPos === (i + 1) % 4 ? 'on' : ''} />
          ))}
        </div>
        <dl className="kv tight">
          <div className="kv-row">
            <dt>Key</dt>
            <dd>{key ? `${key} ${mode} · accent ${hue}°` : 'listening…'}</dd>
          </div>
          <div className="kv-row">
            <dt>Next beat</dt>
            <dd>{next !== null ? `in ${next} ms (predicted)` : '-'}</dd>
          </div>
          <div className="kv-row">
            <dt>Section</dt>
            <dd>
              {section
                ? `${section.label} · energy ${(st?.energy ?? 0).toFixed(2)}`
                : st?.lowConfidence
                  ? 'energy mode'
                  : '-'}
            </dd>
          </div>
        </dl>
      </div>
    </div>
  );
}

/** Tap along with the beat: the median tap - beat offset becomes the visual offset (O2). */
function Latency({ session }: { session: XraySession | null }) {
  useSessionTick(session, 2);
  const { calibrationMs, setCalibration } = useLive();
  const [taps, setTaps] = useState<number[] | null>(null);
  const out = session?.stats.outputLatencyMs ?? 0;
  const base = session?.stats.baseLatencyMs ?? 0;

  const tap = useCallback(() => {
    if (!session || taps === null) return;
    const t = session.heardTime();
    const beats = session.history.events.filter((e) => e.type === 'beat').map((e) => e.time);
    if (beats.length === 0) return;
    const nearest = beats.reduce((b, x) => (Math.abs(x - t) < Math.abs(b - t) ? x : b));
    const next = [...taps, t - nearest];
    if (next.length >= TAPS) {
      const sorted = [...next].sort((x, y) => x - y);
      setCalibration(Math.round((sorted[sorted.length >> 1] ?? 0) * 1000));
      setTaps(null);
    } else setTaps(next);
  }, [session, taps, setCalibration]);

  useEffect(() => {
    if (taps === null) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.code === 'Space') {
        e.preventDefault();
        e.stopPropagation();
        tap();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [taps, tap]);

  const locked = Boolean(session?.state?.locked);
  return (
    <div className="card">
      <div className="card-head">
        <h3>Latency</h3>
      </div>
      <div className="pad">
        <dl className="kv tight">
          <div className="kv-row">
            <dt>Device</dt>
            <dd>
              output {out.toFixed(0)} ms · base {base.toFixed(0)} ms
            </dd>
          </div>
          <div className="kv-row">
            <dt>Calibrated</dt>
            <dd>
              {calibrationMs >= 0 ? '+' : ''}
              {calibrationMs} ms (visuals {calibrationMs >= 0 ? 'later' : 'earlier'})
            </dd>
          </div>
        </dl>
        {out > 100 && (
          <p className="warn-line">
            <Icon name="alert" />
            Bluetooth-like latency ({out.toFixed(0)} ms) - use wired speakers for stage.
          </p>
        )}
        {taps === null ? (
          <div className="row-gap">
            <button className="source-btn" disabled={!locked} onClick={() => setTaps([])}>
              <Icon name="target" />
              {locked ? 'Tap along to calibrate' : 'Calibrate (needs a locked beat)'}
            </button>
            {calibrationMs !== 0 && (
              <button className="chip-btn" onClick={() => setCalibration(0)}>
                Reset
              </button>
            )}
          </div>
        ) : (
          <div>
            <p className="small">Tap Space (or the button) on every beat you hear.</p>
            <div className="tap-dashes">
              {Array.from({ length: TAPS }, (_, i) => (
                <span key={i} className={i < taps.length ? 'on' : ''} />
              ))}
            </div>
            <div className="row-gap">
              <button className="source-btn on" onClick={tap}>
                Tap ({taps.length}/{TAPS})
              </button>
              <button className="chip-btn" onClick={() => setTaps(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Projector({ session }: { session: XraySession | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const runner = useRef<LiveRunner | null>(null);
  const live = useLive();
  const [displays, setDisplays] = useState<DisplayInfo[]>([]);
  const [display, setDisplay] = useState<number | null>(null);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    if (!('pulse' in window)) return;
    void window.pulse.displays().then((d) => {
      setDisplays(d);
      setDisplay((cur) => cur ?? (d.find((x) => !x.primary) ?? d[0])?.id ?? null);
    });
    return window.pulse.onOutputClosed(() => useLive.getState().setOutputOpen(false));
  }, []);

  useEffect(() => {
    const c = canvas.current;
    if (!session || !c) return;
    const r = new LiveRunner(c, session.bus, {
      time: () => session.heardTime() - useLive.getState().calibrationMs / 1000,
      controls: () => ({ ...useLive.getState().controls, ...stageKey(session) }),
      scene: () => useLive.getState().scene,
      cued: () => useLive.getState().cued,
      onSwitched: (id) => useLive.getState().setScene(id),
      onStats: (s) => useLive.getState().setStats(s),
    });
    runner.current = r;
    void (async () => {
      try {
        let tier = useLive.getState().bench?.pick;
        const { info } = await windowGpu();
        if (!tier && info.isFallbackAdapter) {
          // Software GPU (no hardware adapter): nothing holds 60 fps, skip the benchmark.
          tier = 'low';
          useLive
            .getState()
            .setBench({ gpu: 'software adapter', size: '-', results: [], pick: 'low' }, false);
        }
        if (!tier) {
          useLive.getState().setBench(null, true);
          const b = await LiveRunner.benchmark('DRIFT', 1920, 1080);
          useLive.getState().setBench({ ...b, size: '1920x1080' }, false);
          tier = b.pick;
        }
        if (!r.stopped) await r.start(tier);
      } catch (e) {
        useLive.getState().setBench(useLive.getState().bench, false);
        setProblem(e instanceof Error ? e.message : String(e));
      }
    })();
    const ro = new ResizeObserver(() => r.resize());
    if (wrap.current) ro.observe(wrap.current);
    return () => {
      ro.disconnect();
      r.stop();
      runner.current = null;
    };
  }, [session]);

  const toggleOutput = async (): Promise<void> => {
    if (!('pulse' in window) || display === null) return;
    if (live.outputOpen) {
      await window.pulse.closeOutput();
      live.setOutputOpen(false);
    } else {
      await window.pulse.openOutput(display);
      live.setOutputOpen(true);
    }
  };
  const s = live.stats;
  return (
    <div className="card projector">
      <div className="card-head">
        <h3>Projector output</h3>
        <span className={`tag ${live.outputOpen ? 'ok' : ''}`}>{live.outputOpen ? 'LIVE' : 'preview'}</span>
        <span className="grow" />
        <select
          className="display-pick"
          value={display ?? ''}
          onChange={(e) => setDisplay(Number(e.target.value))}
        >
          {displays.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
              {d.primary ? ' (this screen)' : ''}
            </option>
          ))}
        </select>
        <button className="chip-btn on" onClick={() => void toggleOutput()}>
          <Icon name="monitor" />
          {live.outputOpen ? 'Close output' : 'Fullscreen output'}
        </button>
      </div>
      <div className="projector-view" ref={wrap}>
        <canvas ref={canvas} />
        <div className="proj-chips">
          {live.benchmarking ? (
            <span>Benchmarking the GPU…</span>
          ) : (
            <>
              <span>
                {s.fps.toFixed(1)} fps · GPU p99 {s.workP99.toFixed(1)} ms
              </span>
              <span>Tier {s.tier ?? '-'}</span>
              {s.particles > 0 && (
                <span>{(s.particles / 1e6).toFixed(s.particles >= 1e6 ? 0 : 2)}M particles</span>
              )}
            </>
          )}
        </div>
        {problem && <div className="proj-problem problems">{problem}</div>}
      </div>
    </div>
  );
}

function Deck() {
  const { scene, cued, cue, setScene } = useLive();
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      const n = Number(e.key);
      const id = DECK[n - 1]?.id;
      if (id && (AVAILABLE_SCENES as readonly string[]).includes(id)) useLive.getState().cue(id);
      if (e.code === 'Space') {
        const c = useLive.getState().cued;
        if (c) {
          e.preventDefault();
          useLive.getState().setScene(c);
        }
      }
      if (e.key === 'b' || e.key === 'B')
        useLive.getState().setControls({ blackout: !useLive.getState().controls.blackout });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="deck">
      <div className="deck-head muted small">
        SCENE DECK · 1-6 to cue · Space to take · cued scenes switch on the next downbeat · B blackout
      </div>
      <div className="deck-row">
        {DECK.map((d, i) => {
          const ok = (AVAILABLE_SCENES as readonly string[]).includes(d.id);
          const id = d.id as SceneId;
          return (
            <button
              key={d.id}
              className={`deck-tile ${scene === id ? 'live' : ''} ${cued === id ? 'cued' : ''}`}
              disabled={!ok}
              onClick={() => (scene === id ? undefined : cue(id))}
              onDoubleClick={() => setScene(id)}
              title={d.summary}
            >
              <span className="deck-n">{i + 1}</span>
              <span className={`deck-art art-${d.id.toLowerCase()}`} />
              <span className="deck-name">{d.name.toUpperCase()}</span>
              {scene === id && <span className="tag ok deck-tag">LIVE</span>}
              {cued === id && <span className="tag deck-tag">cued</span>}
              {!ok && <span className="tag deck-tag">{d.phase}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Master() {
  const { controls, setControls } = useLive();
  return (
    <div className="card">
      <div className="card-head">
        <h3>Master</h3>
      </div>
      <div className="master pad">
        <label className="fader">
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(controls.intensity * 100)}
            onChange={(e) => setControls({ intensity: Number(e.target.value) / 100 })}
          />
          <span className="muted small">INTENSITY</span>
          <span>{Math.round(controls.intensity * 100)}</span>
        </label>
        <label className="fader">
          <input
            type="range"
            min={0}
            max={200}
            value={Math.round(controls.bloom * 100)}
            onChange={(e) => setControls({ bloom: Number(e.target.value) / 100 })}
          />
          <span className="muted small">BLOOM</span>
          <span>{Math.round(controls.bloom * 100)}</span>
        </label>
      </div>
      <div className="pad row-gap">
        <button
          className={`source-btn ${controls.blackout ? 'on' : ''}`}
          onClick={() => setControls({ blackout: !controls.blackout })}
        >
          {controls.blackout ? 'Blackout on (B)' : 'Blackout (B)'}
        </button>
        <span className="muted small">Accent: auto from key</span>
      </div>
    </div>
  );
}

function Later({ title, what }: { title: string; what: string }) {
  return (
    <div className="card later">
      <div className="card-head">
        <h3>{title}</h3>
        <span className="grow" />
        <span className="tag">v1.x · P9</span>
      </div>
      <p className="muted small pad">{what}</p>
    </div>
  );
}

export function Live() {
  const [session, setSession] = useState<XraySession | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    getSession()
      .then(setSession)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  return (
    <section className="live">
      <aside className="live-col">
        <div className="card">
          <div className="card-head">
            <h3>Input</h3>
          </div>
          <div className="pad">
            <SourcePicker session={session} error={error} />
          </div>
        </div>
        <Listening session={session} />
        <Latency session={session} />
      </aside>
      <div className="live-main">
        <Projector session={session} />
        <Deck />
      </div>
      <aside className="live-col">
        <Master />
        <Later
          title="Phone remote"
          what="Scan a QR code to control PULSE from your phone on the same Wi-Fi (< 50 ms)."
        />
        <Later
          title="Crowd sync"
          what="Audience phones flash together on every beat (target ≤ 10 ms spread)."
        />
      </aside>
    </section>
  );
}
