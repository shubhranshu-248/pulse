import { useEffect, useState } from 'react';
import { adapterLabel, judgeProbe } from '../../../shared/probe';
import { useApp } from '../store';

export function StatusBar() {
  const adapter = useApp((s) => s.adapter);
  const [version, setVersion] = useState('');
  useEffect(() => {
    if (!('pulse' in window)) return; // plain-browser preview has no preload bridge
    void window.pulse.versions().then((v) => setVersion(`PULSE ${v.app} · Electron ${v.electron}`));
  }, []);
  const verdict = adapter ? judgeProbe(adapter) : null;
  return (
    <footer className="statusbar">
      <span className="chip">
        <span className={`dot ${verdict === null ? 'off' : verdict.ok ? '' : 'err'}`} />
        {adapter ? adapterLabel(adapter) : 'Checking graphics…'}
      </span>
      <span className="grow" />
      <span>Offline · no accounts · no telemetry</span>
      <span>{version}</span>
    </footer>
  );
}
