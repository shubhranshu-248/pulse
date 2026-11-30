import { contextBridge, ipcRenderer } from 'electron';
import type { AdapterFacts } from '../shared/probe';
import type { XrayArgs } from '../shared/xray';

/** The only bridge between the renderer and Node (sandboxed, context-isolated). */
const api = {
  versions: (): Promise<{ app: string; electron: string; chrome: string }> =>
    ipcRenderer.invoke('pulse:versions'),
  reportProbe: (facts: AdapterFacts): Promise<void> => ipcRenderer.invoke('pulse:probe-result', facts),
  gpuName: (): Promise<string> => ipcRenderer.invoke('pulse:gpu-name'),
  /** --xray-file / --xray-seek / --mute from the command line (Card 13 captures). */
  xrayArgs: (): Promise<XrayArgs> => ipcRenderer.invoke('pulse:xray-args'),
  /** Latest X-RAY numbers for --xray-report (ignored when the flag is absent). */
  xrayReport: (report: unknown): Promise<void> => ipcRenderer.invoke('pulse:xray-report', report),
};
contextBridge.exposeInMainWorld('pulse', api);
export type PulseApi = typeof api;
