/** Scene catalogue (CLAUDE.md 8.2). COLUMNS + DRIFT are built (P3); the rest arrive in P6. */
export const SCENE_IDS = ['COLUMNS', 'DRIFT', 'ORBIT', 'HORIZON', 'FIELD', 'PRISM', 'XRAY'] as const;
export type SceneId = (typeof SCENE_IDS)[number];

export interface SceneInfo {
  readonly id: SceneId;
  readonly name: string;
  readonly summary: string;
  /** X-RAY is for Live demos, debugging and the report only - never on the channel. */
  readonly channelSafe: boolean;
  readonly phase: 'P3' | 'P6' | 'P2';
}

export const SCENES: readonly SceneInfo[] = [
  {
    id: 'COLUMNS',
    name: 'Columns',
    summary: '64 log-spaced bars mirrored on a glossy floor',
    channelSafe: true,
    phase: 'P3',
  },
  {
    id: 'DRIFT',
    name: 'Drift',
    summary: '1M+ particles in curl noise (raw WebGPU)',
    channelSafe: true,
    phase: 'P3',
  },
  {
    id: 'ORBIT',
    name: 'Orbit',
    summary: 'Rings per band at tempo; the drop shatters and reforms',
    channelSafe: true,
    phase: 'P6',
  },
  {
    id: 'HORIZON',
    name: 'Horizon',
    summary: 'A glowing ridgeline from the energy history',
    channelSafe: true,
    phase: 'P6',
  },
  {
    id: 'FIELD',
    name: 'Field',
    summary: 'Slow depth-of-field bokeh; sections rack focus',
    channelSafe: true,
    phase: 'P6',
  },
  {
    id: 'PRISM',
    name: 'Prism',
    summary: 'Fluted glass refraction; the drop is full dispersion',
    channelSafe: true,
    phase: 'P6',
  },
  { id: 'XRAY', name: 'X-RAY', summary: 'Analysis overlay', channelSafe: false, phase: 'P2' },
];

export function sceneInfo(id: SceneId): SceneInfo {
  const s = SCENES.find((x) => x.id === id);
  if (!s) throw new Error(`Unknown scene ${id}`);
  return s;
}

export * from './features';
export * from './types';
export { BARS, ColumnsScene, columnsLayout } from './columns';
export { DriftScene } from './drift';
export { SyncScene } from './sync';

import { ColumnsScene } from './columns';
import { DriftScene } from './drift';
import type { Scene, SceneOptions } from './types';

/** Scenes that can render now (Live deck, Studio art director). */
export const AVAILABLE_SCENES: readonly SceneId[] = ['COLUMNS', 'DRIFT'];

export function createScene(id: SceneId, o: SceneOptions): Scene {
  switch (id) {
    case 'COLUMNS':
      return new ColumnsScene(o);
    case 'DRIFT':
      return new DriftScene(o);
    default:
      throw new Error(`${id} arrives in ${sceneInfo(id).phase}`);
  }
}

/** Linear-light accent for a key (7.1 / ADR-007), for SceneParams.accent. */
export { accentLinear } from './accent';
