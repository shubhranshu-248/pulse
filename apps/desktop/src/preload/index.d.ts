import type { AdapterFacts } from '../shared/probe';

declare global {
  interface Window {
    readonly pulse: {
      versions(): Promise<{ app: string; electron: string; chrome: string }>;
      reportProbe(facts: AdapterFacts): Promise<void>;
      gpuName(): Promise<string>;
    };
  }
}
export {};
