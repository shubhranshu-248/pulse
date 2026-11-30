/**
 * WebGPU adapter probe - shared types and the pure classification logic (tested in Node).
 * The renderer gathers the facts (lib/webgpu-probe.ts); the main process adds Chromium's GPU info
 * and, in --probe mode, prints the report and exits (used by Claude Code on the owner's PC, R22).
 */
export interface AdapterFacts {
  readonly webgpu: boolean;
  readonly vendor: string;
  readonly architecture: string;
  readonly device: string;
  readonly description: string;
  readonly isFallbackAdapter: boolean;
  readonly featureCount: number;
  readonly shaderF16: boolean;
  readonly maxBufferSize: number;
  readonly maxStorageBufferBindingSize: number;
  readonly maxComputeInvocationsPerWorkgroup: number;
  readonly crossOriginIsolated: boolean;
  readonly sharedArrayBuffer: boolean;
  readonly deviceOk: boolean;
  /** Active GPU name from Chromium's GPU info (WebGPU itself blanks `description` for privacy). */
  readonly gpuName?: string;
  readonly error?: string;
}

export type AdapterClass = 'none' | 'software' | 'nvidia' | 'amd' | 'intel' | 'apple' | 'other';

const SOFTWARE = /swiftshader|llvmpipe|lavapipe|softpipe|microsoft basic render|\bwarp\b/i;

export function classifyAdapter(
  f: Pick<
    AdapterFacts,
    'webgpu' | 'vendor' | 'architecture' | 'device' | 'description' | 'isFallbackAdapter'
  >,
): AdapterClass {
  if (!f.webgpu) return 'none';
  const text = `${f.vendor} ${f.architecture} ${f.device} ${f.description}`;
  if (f.isFallbackAdapter || SOFTWARE.test(text)) return 'software';
  if (/nvidia/i.test(text)) return 'nvidia';
  if (/\bamd\b|radeon|ati/i.test(text)) return 'amd';
  if (/intel/i.test(text)) return 'intel';
  if (/apple/i.test(text)) return 'apple';
  return 'other';
}

export interface ProbeVerdict {
  readonly ok: boolean;
  readonly adapterClass: AdapterClass;
  readonly problems: readonly string[];
}

/** PULSE needs a hardware adapter, a working device and cross-origin isolation (SharedArrayBuffer). */
export function judgeProbe(f: AdapterFacts): ProbeVerdict {
  const adapterClass = classifyAdapter(f);
  const problems: string[] = [];
  if (adapterClass === 'none') problems.push(f.error ? `No WebGPU adapter: ${f.error}` : 'No WebGPU adapter');
  if (adapterClass === 'software') problems.push('Software adapter - GPU numbers would be meaningless (R22)');
  if (adapterClass !== 'none' && !f.deviceOk) problems.push('Adapter found but requestDevice failed');
  if (!f.crossOriginIsolated) problems.push('Not cross-origin isolated (COOP/COEP missing)');
  if (!f.sharedArrayBuffer) problems.push('SharedArrayBuffer unavailable');
  return { ok: problems.length === 0, adapterClass, problems };
}

/** One line for the status bar, e.g. "NVIDIA GeForce RTX 4080 Laptop GPU - WebGPU". */
export function adapterLabel(f: AdapterFacts): string {
  if (!f.webgpu) return 'No WebGPU';
  const name =
    f.description ||
    f.gpuName ||
    [f.vendor, f.architecture, f.device].filter(Boolean).join(' ') ||
    'Unknown adapter';
  return `${name} - WebGPU${classifyAdapter(f) === 'software' ? ' (software)' : ''}`;
}

export interface ChromiumGpuDevice {
  readonly vendorId: number;
  readonly deviceId: number;
  readonly active: boolean;
  readonly driverVendor?: string;
  readonly driverVersion?: string;
  readonly deviceString?: string;
}

export interface ProbeReport {
  readonly when: string;
  readonly app: {
    readonly version: string;
    readonly electron: string;
    readonly chrome: string;
    readonly platform: string;
    readonly arch: string;
  };
  readonly adapter: AdapterFacts;
  readonly verdict: ProbeVerdict;
  readonly chromiumGpus: readonly ChromiumGpuDevice[];
}
