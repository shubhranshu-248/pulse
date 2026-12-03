import { contextBridge, ipcRenderer } from 'electron';
import type { AdapterFacts } from '../shared/probe';
import type { DisplayInfo, HarnessArgs } from '../shared/harness';
import type { XrayArgs } from '../shared/xray';
import type { BeginJob, StudioApi } from '../shared/studio';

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
  /** Render-harness flags (scene test, benchmark). */
  harnessArgs: (): Promise<HarnessArgs> => ipcRenderer.invoke('pulse:harness-args'),
  harnessWrite: (name: string, data: Uint8Array | string): Promise<boolean> =>
    ipcRenderer.invoke('pulse:harness-write', name, data),
  harnessDone: (summary: string, ok: boolean): Promise<void> =>
    ipcRenderer.invoke('pulse:harness-done', summary, ok),
  /** Studio (P4): FFmpeg helper - self-test, one decode, frame pipe, verification reads. */
  studio: {
    args: (): ReturnType<StudioApi['args']> => ipcRenderer.invoke('pulse:studio-args'),
    encoders: (force = false): ReturnType<StudioApi['encoders']> =>
      ipcRenderer.invoke('studio:encoders', force),
    pickSong: (): Promise<string | null> => ipcRenderer.invoke('studio:pick-song'),
    pickOut: (): Promise<string | null> => ipcRenderer.invoke('studio:pick-out'),
    defaultOut: (): Promise<string> => ipcRenderer.invoke('studio:default-out'),
    setOut: (dir: string): Promise<string> => ipcRenderer.invoke('studio:set-out', dir),
    prepare: (file: string): ReturnType<StudioApi['prepare']> => ipcRenderer.invoke('studio:prepare', file),
    begin: (job: BeginJob): Promise<string> => ipcRenderer.invoke('studio:begin', job),
    frame: (bytes: Uint8Array): Promise<void> => ipcRenderer.invoke('studio:frame', bytes),
    finish: (): ReturnType<StudioApi['finish']> => ipcRenderer.invoke('studio:finish'),
    abort: (): Promise<void> => ipcRenderer.invoke('studio:abort'),
    captureSync: (
      name: string,
      square: [number, number, number, number],
    ): ReturnType<StudioApi['captureSync']> => ipcRenderer.invoke('studio:capture-sync', name, square),
    grabGrey: (name: string, times: number[], w: number, h: number): Promise<Uint8Array[]> =>
      ipcRenderer.invoke('studio:grab-grey', name, times, w, h),
    write: (name: string, data: Uint8Array | string): Promise<string> =>
      ipcRenderer.invoke('studio:write', name, data),
    commit: (): Promise<string> => ipcRenderer.invoke('studio:commit'),
    reveal: (file: string): Promise<void> => ipcRenderer.invoke('studio:reveal', file),
    ledger: (): ReturnType<StudioApi['ledger']> => ipcRenderer.invoke('studio:ledger'),
    queueRead: (): Promise<string> => ipcRenderer.invoke('studio:queue-read'),
    queueWrite: (json: string): Promise<void> => ipcRenderer.invoke('studio:queue-write', json),
    read: (name: string): Promise<string | null> => ipcRenderer.invoke('studio:read', name),
    exists: (name: string): ReturnType<StudioApi['exists']> => ipcRenderer.invoke('studio:exists', name),
    thumbnail: (master: string, t: number, outName: string): ReturnType<StudioApi['thumbnail']> =>
      ipcRenderer.invoke('studio:thumbnail', master, t, outName),
    mixAudio: (songs: string[], xf: number, outName: string): ReturnType<StudioApi['mixAudio']> =>
      ipcRenderer.invoke('studio:mix-audio', songs, xf, outName),
    concat: (
      segments: string[],
      audioName: string,
      frames: number,
      fps: number,
      outName: string,
    ): ReturnType<StudioApi['concat']> =>
      ipcRenderer.invoke('studio:concat', segments, audioName, frames, fps, outName),
  } satisfies StudioApi,
  /** Stage mode: displays, projector output window. */
  displays: (): Promise<DisplayInfo[]> => ipcRenderer.invoke('pulse:displays'),
  openOutput: (displayId: number): Promise<boolean> => ipcRenderer.invoke('pulse:open-output', displayId),
  closeOutput: (): Promise<void> => ipcRenderer.invoke('pulse:close-output'),
  onOutputClosed: (fn: () => void): (() => void) => {
    const h = (): void => fn();
    ipcRenderer.on('pulse:output-closed', h);
    return () => ipcRenderer.removeListener('pulse:output-closed', h);
  },
};
contextBridge.exposeInMainWorld('pulse', api);
export type PulseApi = typeof api;
