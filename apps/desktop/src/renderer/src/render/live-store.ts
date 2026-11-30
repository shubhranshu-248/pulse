import { create } from 'zustand';
import type { Tier } from '@pulse/render';
import type { SceneId } from '@pulse/scenes';
import { DEFAULT_CONTROLS, type StageControls } from './stage';

export interface BenchResult {
  gpu: string;
  size: string;
  results: { tier: Tier; p50Ms: number; p99Ms: number }[];
  pick: Tier;
}

export interface LiveStats {
  fps: number;
  workP50: number;
  workP99: number;
  tier: Tier | null;
  particles: number;
  dropped: number;
}

const CAL_KEY = 'pulse.calibrationMs';
function loadCalibration(): number {
  try {
    const v = Number(localStorage.getItem(CAL_KEY));
    return Number.isFinite(v) ? v : 0;
  } catch {
    return 0;
  }
}

const initialScene = ((): SceneId => {
  const q = new URLSearchParams(location.search).get('scene');
  return q === 'DRIFT' ? 'DRIFT' : 'COLUMNS';
})();

interface LiveState {
  scene: SceneId;
  cued: SceneId | null;
  controls: StageControls;
  /** Visual offset from tap calibration (ms, + = visuals later). */
  calibrationMs: number;
  bench: BenchResult | null;
  benchmarking: boolean;
  stats: LiveStats;
  outputOpen: boolean;
  setScene(s: SceneId): void;
  cue(s: SceneId | null): void;
  setControls(c: Partial<StageControls>): void;
  setCalibration(ms: number): void;
  setBench(b: BenchResult | null, running: boolean): void;
  setStats(s: LiveStats): void;
  setOutputOpen(o: boolean): void;
}

export const useLive = create<LiveState>()((set) => ({
  scene: initialScene,
  cued: null,
  controls: { ...DEFAULT_CONTROLS },
  calibrationMs: loadCalibration(),
  bench: null,
  benchmarking: false,
  stats: { fps: 0, workP50: 0, workP99: 0, tier: null, particles: 0, dropped: 0 },
  outputOpen: false,
  setScene: (scene) => set({ scene, cued: null }),
  cue: (cued) => set({ cued }),
  setControls: (c) => set((s) => ({ controls: { ...s.controls, ...c } })),
  setCalibration: (calibrationMs) => {
    try {
      localStorage.setItem(CAL_KEY, String(calibrationMs));
    } catch {
      // storage unavailable: the offset still applies for this session
    }
    set({ calibrationMs });
  },
  setBench: (bench, benchmarking) => set({ bench, benchmarking }),
  setStats: (stats) => set({ stats }),
  setOutputOpen: (outputOpen) => set({ outputOpen }),
}));
