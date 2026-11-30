import { useEffect } from 'react';
import { StatusBar } from './components/StatusBar';
import { TitleBar } from './components/TitleBar';
import { gatherAdapterFacts } from './lib/webgpu-probe';
import { HarnessView } from './render/HarnessView';
import { OutputView } from './render/OutputView';
import { HARNESS_MODE, OUTPUT_MODE, PROBE_MODE, WORKSPACES, useApp } from './store';
import { Engine } from './workspaces/Engine';
import { Live } from './workspaces/Live';
import { Studio } from './workspaces/Studio';

export function App() {
  const { workspace, setWorkspace, setAdapter } = useApp();

  useEffect(() => {
    void (async () => {
      const facts = await gatherAdapterFacts();
      const gpuName = 'pulse' in window ? await window.pulse.gpuName() : '';
      const withName = gpuName ? { ...facts, gpuName } : facts;
      setAdapter(withName);
      if (PROBE_MODE && 'pulse' in window) void window.pulse.reportProbe(withName);
    })();
  }, [setAdapter]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const w = WORKSPACES[Number(e.key) - 1];
      if (w) {
        e.preventDefault();
        setWorkspace(w);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setWorkspace]);

  if (HARNESS_MODE) return <HarnessView />;
  if (OUTPUT_MODE) return <OutputView />;
  return (
    <div className="app">
      <TitleBar />
      <main className="workspace" key={workspace}>
        {workspace === 'studio' ? <Studio /> : workspace === 'live' ? <Live /> : <Engine />}
      </main>
      <StatusBar />
    </div>
  );
}
