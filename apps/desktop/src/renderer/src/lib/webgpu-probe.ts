import { GPU_PREFERENCE } from '../store';
import type { AdapterFacts } from '../../../shared/probe';

/** `isFallbackAdapter` moved from GPUAdapter to GPUAdapterInfo in newer specs; read whichever exists. */
function fallbackFlag(adapter: GPUAdapter): boolean {
  const info: object = adapter.info;
  if ('isFallbackAdapter' in info && typeof info.isFallbackAdapter === 'boolean')
    return info.isFallbackAdapter;
  const a: object = adapter;
  return 'isFallbackAdapter' in a && a.isFallbackAdapter === true;
}

/** Asks for the high-performance adapter (hybrid laptops) and proves a device can be created. */
export async function gatherAdapterFacts(): Promise<AdapterFacts> {
  const isolation = {
    crossOriginIsolated: globalThis.crossOriginIsolated === true,
    sharedArrayBuffer: typeof SharedArrayBuffer === 'function',
  };
  const empty = {
    webgpu: false,
    vendor: '',
    architecture: '',
    device: '',
    description: '',
    isFallbackAdapter: false,
    featureCount: 0,
    shaderF16: false,
    maxBufferSize: 0,
    maxStorageBufferBindingSize: 0,
    maxComputeInvocationsPerWorkgroup: 0,
    deviceOk: false,
    ...isolation,
  };
  if (!('gpu' in navigator)) return { ...empty, error: 'navigator.gpu is missing' };
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: GPU_PREFERENCE });
    if (!adapter) return { ...empty, error: 'requestAdapter returned null' };
    let deviceOk = false;
    try {
      const device = await adapter.requestDevice();
      deviceOk = true;
      device.destroy();
    } catch {
      deviceOk = false;
    }
    const { info, limits, features } = adapter;
    return {
      webgpu: true,
      vendor: info.vendor,
      architecture: info.architecture,
      device: info.device,
      description: info.description,
      isFallbackAdapter: fallbackFlag(adapter),
      featureCount: features.size,
      shaderF16: features.has('shader-f16'),
      maxBufferSize: limits.maxBufferSize,
      maxStorageBufferBindingSize: limits.maxStorageBufferBindingSize,
      maxComputeInvocationsPerWorkgroup: limits.maxComputeInvocationsPerWorkgroup,
      deviceOk,
      ...isolation,
    };
  } catch (e) {
    return { ...empty, error: e instanceof Error ? e.message : String(e) };
  }
}
