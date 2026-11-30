import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { APP_DEFAULT_ACCENT, accentFor } from '@pulse/ui';
import type { XraySession } from '../audio/xray-session';
import { LANE_GROUPS, drawXray, type LaneGroup } from '../lib/xray-draw';

const LABELS: Record<LaneGroup, string> = {
  onsets: 'onsets',
  beats: 'beats + prediction',
  drums: 'drums',
  chroma: 'chroma',
  sections: 'sections',
};

/** Re-render on session changes and at `hz` for the numbers (the canvas runs at display rate). */
export function useSessionTick(session: XraySession | null, hz = 4): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!session) return;
    const off = session.onChange(() => setTick((t) => t + 1));
    const id = setInterval(() => setTick((t) => t + 1), 1000 / hz);
    return () => {
      off();
      clearInterval(id);
    };
  }, [session, hz]);
  return tick;
}

/** Accent hue for the current song: live key when confident, else the offline key, else the app default. */
export function accentHue(session: XraySession | null): number {
  const st = session?.state;
  const a = session?.analysis;
  if (st && st.keyConfidence > 0.3) return accentFor(st.key, st.mode, st.energy, st.centroid).hue;
  if (a && a.keyConfidence > 0.2) return accentFor(a.key, a.mode, 0.6, 0.5).hue;
  return APP_DEFAULT_ACCENT.hue;
}

function useCanvasSize(ref: React.RefObject<HTMLElement | null>): { w: number; h: number } {
  const subscribe = useCallback(
    (cb: () => void): (() => void) => {
      const el = ref.current;
      if (!el) return () => undefined;
      const ro = new ResizeObserver(cb);
      ro.observe(el);
      return () => ro.disconnect();
    },
    [ref],
  );
  const snap = useSyncExternalStore(subscribe, () => {
    const el = ref.current;
    return el ? `${Math.floor(el.clientWidth)}x${Math.floor(el.clientHeight)}` : '0x0';
  });
  const [w, h] = snap.split('x').map(Number);
  return { w: w ?? 0, h: h ?? 0 };
}

export function XrayPanel({ session }: { session: XraySession | null }) {
  const [hidden, setHidden] = useState<ReadonlySet<LaneGroup>>(new Set());
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const { w, h } = useCanvasSize(wrap);
  useSessionTick(session);

  useEffect(() => {
    const c = canvas.current;
    if (!c || w === 0 || h === 0) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    const g = c.getContext('2d');
    if (!g) return;
    let raf = 0;
    const draw = (): void => {
      raf = requestAnimationFrame(draw);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const now = session ? session.heardTime() : 0;
      drawXray(g, {
        width: w,
        height: h,
        now,
        past: 6,
        future: 1.5,
        frames: session?.history.frames ?? [],
        events: session?.history.events ?? [],
        nextBeat: session?.state?.nextBeatTime ?? NaN,
        analysis: session?.stats.source === 'file' ? session.analysis : null,
        songStart: session?.songStart ?? 0,
        accentHue: accentHue(session),
        hidden,
      });
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [session, w, h, hidden]);

  const toggle = (g: LaneGroup): void =>
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(g)) next.delete(g);
      else next.add(g);
      return next;
    });

  return (
    <div className="card xray">
      <div className="card-head">
        <h3>X-RAY</h3>
        <span className="muted xray-sub">
          analysis overlay · demos and the report only, never on the channel
        </span>
        <span className="grow" />
        {LANE_GROUPS.map((g) => (
          <button key={g} className={`chip-btn ${hidden.has(g) ? '' : 'on'}`} onClick={() => toggle(g)}>
            {LABELS[g]}
          </button>
        ))}
      </div>
      <div className="xray-plot" ref={wrap}>
        <canvas ref={canvas} style={{ width: w, height: h }} />
        <InfoCard session={session} />
        {!session?.stats.source && (
          <div className="xray-idle muted">
            Choose a source on the left: a song file, the microphone or system audio.
          </div>
        )}
      </div>
    </div>
  );
}

function InfoCard({ session }: { session: XraySession | null }) {
  const st = session?.state;
  const a = session?.stats.source === 'file' ? session.analysis : null;
  if (!session?.stats.source || !st) return null;
  const songNow = session.heardTime() - session.songStart;
  const section = a?.sections.find((s) => songNow >= s.start && songNow < s.end);
  const nextDrop = a?.drops.find((d) => d > songNow);
  const barSec = st.bpm > 0 ? (4 * 60) / st.bpm : 0;
  const dropBars = nextDrop !== undefined && barSec > 0 ? Math.ceil((nextDrop - songNow) / barSec) : null;
  const parts = [
    st.keyConfidence > 0.05 ? `${st.key} ${st.mode}` : null,
    st.locked ? `conf ${st.bpmConfidence.toFixed(2)}` : 'listening…',
    dropBars !== null && dropBars <= 32 ? `drop in ${dropBars} bar${dropBars === 1 ? '' : 's'}` : null,
  ].filter(Boolean);
  return (
    <div className="xray-info">
      <div className="xray-bpm">{st.locked ? `${st.bpm.toFixed(1)} BPM` : '— BPM'}</div>
      <div className="muted">{parts.join(' · ')}</div>
      <div className="muted">
        {section ? `Section ${section.label} · ` : ''}energy {st.energy.toFixed(2)}
        {st.lowConfidence ? ' · energy mode' : ''}
      </div>
      {a && (
        <div className="xray-offline">
          offline {a.bpm.toFixed(1)} BPM · {a.key} {a.mode} · {a.sections.length} sections · {a.drops.length}{' '}
          drop
          {a.drops.length === 1 ? '' : 's'}
        </div>
      )}
    </div>
  );
}
