import { describe, expect, it } from 'vitest';
import { adapterLabel, classifyAdapter, judgeProbe, type AdapterFacts } from './probe';

const base: AdapterFacts = {
  webgpu: true,
  vendor: 'nvidia',
  architecture: 'ada-lovelace',
  device: '',
  description: 'NVIDIA GeForce RTX 4080 Laptop GPU',
  isFallbackAdapter: false,
  featureCount: 20,
  shaderF16: true,
  maxBufferSize: 4294967296,
  maxStorageBufferBindingSize: 2147483644,
  maxComputeInvocationsPerWorkgroup: 1024,
  crossOriginIsolated: true,
  sharedArrayBuffer: true,
  deviceOk: true,
};

describe('classifyAdapter', () => {
  it('recognises the RTX 4080 as NVIDIA hardware', () => expect(classifyAdapter(base)).toBe('nvidia'));
  it('flags SwiftShader (WSL / no GPU) as software', () => {
    expect(classifyAdapter({ ...base, vendor: 'google', description: 'SwiftShader Device (Subzero)' })).toBe(
      'software',
    );
  });
  it('flags llvmpipe and the fallback adapter as software', () => {
    expect(classifyAdapter({ ...base, description: 'llvmpipe (LLVM 17.0.6, 256 bits)' })).toBe('software');
    expect(classifyAdapter({ ...base, isFallbackAdapter: true })).toBe('software');
  });
  it('recognises the Intel iGPU of a hybrid laptop', () => {
    expect(classifyAdapter({ ...base, vendor: 'intel', description: 'Intel(R) UHD Graphics' })).toBe('intel');
  });
  it('returns none without WebGPU', () => expect(classifyAdapter({ ...base, webgpu: false })).toBe('none'));
});

describe('judgeProbe', () => {
  it('passes a hardware adapter with isolation', () => {
    expect(judgeProbe(base)).toEqual({ ok: true, adapterClass: 'nvidia', problems: [] });
  });
  it('fails without cross-origin isolation or SharedArrayBuffer', () => {
    const v = judgeProbe({ ...base, crossOriginIsolated: false, sharedArrayBuffer: false });
    expect(v.ok).toBe(false);
    expect(v.problems).toHaveLength(2);
  });
  it('fails a software adapter', () => {
    expect(judgeProbe({ ...base, description: 'SwiftShader' }).ok).toBe(false);
  });
});

describe('adapterLabel', () => {
  it('uses the description when present', () => {
    expect(adapterLabel(base)).toBe('NVIDIA GeForce RTX 4080 Laptop GPU - WebGPU');
  });
  it('falls back to the Chromium GPU name when WebGPU blanks the description', () => {
    expect(adapterLabel({ ...base, description: '', gpuName: 'NVIDIA GeForce RTX 4080 Laptop GPU' })).toBe(
      'NVIDIA GeForce RTX 4080 Laptop GPU - WebGPU',
    );
  });
  it('marks software adapters', () => {
    expect(adapterLabel({ ...base, description: 'SwiftShader Device' })).toContain('(software)');
  });
});
