import { adapterLabel, judgeProbe } from '../../../shared/probe';
import { Icon } from '../components/Icon';
import { EmptyState } from '../components/EmptyState';
import { GpuCanvas } from '../components/GpuCanvas';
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
    ['Device created', a.deviceOk ? 'yes' : 'no'],
    ['Fallback adapter', a.isFallbackAdapter ? 'yes' : 'no'],
    ['Features', `${a.featureCount}${a.shaderF16 ? ' · shader-f16' : ''}`],
    ['Max buffer / storage binding', `${mb(a.maxBufferSize)} / ${mb(a.maxStorageBufferBindingSize)}`],
    ['Max compute invocations', String(a.maxComputeInvocationsPerWorkgroup)],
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
      <div className="gpu-preview">
        <GpuCanvas />
      </div>
    </div>
  );
}

export function Engine() {
  return (
    <EmptyState
      title="Engine"
      line="Inspect what PULSE hears and tune how it reacts."
      upcoming={[
        { what: 'X-RAY analysis inspector', phase: 'P2' },
        { what: 'Modulation matrix + presets', phase: 'P6' },
        { what: 'Benchmarks per quality tier', phase: 'P3' },
        { what: 'Latency calibration', phase: 'P3' },
      ]}
    >
      <Diagnostics />
    </EmptyState>
  );
}
