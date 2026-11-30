import type { AdapterFacts } from '../shared/probe';
import type { XrayArgs } from '../shared/xray';

declare global {
  interface Window {
    readonly pulse: {
      versions(): Promise<{ app: string; electron: string; chrome: string }>;
      reportProbe(facts: AdapterFacts): Promise<void>;
      gpuName(): Promise<string>;
      xrayArgs(): Promise<XrayArgs>;
      xrayReport(report: unknown): Promise<void>;
    };
  }
}
export {};
