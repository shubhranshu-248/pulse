import { useRef, useState } from 'react';
import type { SourceKind, XraySession } from '../audio/xray-session';
import { Icon, type IconName } from './Icon';
import { useSessionTick } from './Xray';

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

/** Song file / microphone / system audio for the shared listening session (Engine + Live). */
export function SourcePicker({ session, error }: { session: XraySession | null; error: string }) {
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
    <>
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
    </>
  );
}
