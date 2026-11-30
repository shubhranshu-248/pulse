import { contextBridge, ipcRenderer } from 'electron';
import type { AdapterFacts } from '../shared/probe';

/** The only bridge between the renderer and Node (sandboxed, context-isolated). */
const api = {
  versions: (): Promise<{ app: string; electron: string; chrome: string }> =>
    ipcRenderer.invoke('pulse:versions'),
  reportProbe: (facts: AdapterFacts): Promise<void> => ipcRenderer.invoke('pulse:probe-result', facts),
  gpuName: (): Promise<string> => ipcRenderer.invoke('pulse:gpu-name'),
};
contextBridge.exposeInMainWorld('pulse', api);
export type PulseApi = typeof api;
