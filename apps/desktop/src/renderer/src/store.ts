import { create } from 'zustand';
import type { AdapterFacts } from '../../shared/probe';

export const WORKSPACES = ['studio', 'live', 'engine'] as const;
export type Workspace = (typeof WORKSPACES)[number];
const isWorkspace = (v: string | null): v is Workspace =>
  v !== null && (WORKSPACES as readonly string[]).includes(v);

const params = new URLSearchParams(location.search);
export const PLATFORM = params.get('platform') ?? 'win32';
export const PROBE_MODE = params.get('probe') === '1';
export const HARNESS_MODE = params.get('harness');
export const OUTPUT_MODE = params.get('output') === '1';
/** --gpu=low-power (integrated GPU test); otherwise the high-performance adapter. */
export const GPU_PREFERENCE: GPUPowerPreference =
  params.get('gpu') === 'low-power' ? 'low-power' : 'high-performance';
const initial = params.get('workspace');

interface AppState {
  workspace: Workspace;
  adapter: AdapterFacts | null;
  setWorkspace(w: Workspace): void;
  setAdapter(a: AdapterFacts): void;
}

export const useApp = create<AppState>()((set) => ({
  workspace: isWorkspace(initial) ? initial : 'studio',
  adapter: null,
  setWorkspace: (workspace) => set({ workspace }),
  setAdapter: (adapter) => set({ adapter }),
}));
