import lockup from '../assets/pulse-lockup.svg';
import { PLATFORM, WORKSPACES, useApp } from '../store';

const LABEL = { studio: 'Studio', live: 'Live', engine: 'Engine' } as const;

export function TitleBar() {
  const { workspace, setWorkspace } = useApp();
  return (
    <header className={`titlebar ${PLATFORM === 'darwin' ? 'mac' : 'win'}`}>
      <img className="lockup" src={lockup} alt="PULSE" />
      <nav className="tabs" role="tablist" aria-label="Workspaces">
        {WORKSPACES.map((w, i) => (
          <button
            key={w}
            role="tab"
            aria-selected={workspace === w}
            className={workspace === w ? 'tab on' : 'tab'}
            title={`${LABEL[w]} (Ctrl+${i + 1})`}
            onClick={() => setWorkspace(w)}
          >
            {LABEL[w]}
          </button>
        ))}
      </nav>
      <div className="titlebar-spacer" />
    </header>
  );
}
