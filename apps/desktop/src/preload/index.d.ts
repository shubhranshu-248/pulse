import type { AdapterFacts } from '../shared/probe';
import type { DisplayInfo, HarnessArgs } from '../shared/harness';
import type { XrayArgs } from '../shared/xray';
import type { StudioApi } from '../shared/studio';

declare global {
  interface Window {
    readonly pulse: {
      versions(): Promise<{ app: string; electron: string; chrome: string }>;
      reportProbe(facts: AdapterFacts): Promise<void>;
      gpuName(): Promise<string>;
      xrayArgs(): Promise<XrayArgs>;
      xrayReport(report: unknown): Promise<void>;
      harnessArgs(): Promise<HarnessArgs>;
      harnessWrite(name: string, data: Uint8Array | string): Promise<boolean>;
      harnessDone(summary: string, ok: boolean): Promise<void>;
      displays(): Promise<DisplayInfo[]>;
      openOutput(displayId: number): Promise<boolean>;
      closeOutput(): Promise<void>;
      onOutputClosed(fn: () => void): () => void;
      studio: StudioApi;
    };
  }
}
export {};
