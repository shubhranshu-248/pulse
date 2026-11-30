import { EmptyState } from '../components/EmptyState';

export function Live() {
  return (
    <EmptyState
      title="Live"
      line="Real-time visuals at 60 fps, scheduled on the predicted beat - never after it."
      upcoming={[
        { what: 'Input + listening engine', phase: 'P2' },
        { what: 'Stage mode, scene deck, intensity master', phase: 'P3' },
        { what: 'Latency calibration (tap test)', phase: 'P3' },
        { what: 'Phone remote, crowd sync', phase: 'P9' },
      ]}
    />
  );
}
