import { describe, expect, it } from 'vitest';
import { SCENES, SCENE_IDS, sceneInfo } from './index';

describe('scene catalogue', () => {
  it('describes every scene id exactly once', () => {
    expect(SCENES.map((s) => s.id).sort()).toEqual([...SCENE_IDS].sort());
  });
  it('keeps X-RAY off the channel', () => {
    expect(sceneInfo('XRAY').channelSafe).toBe(false);
    expect(SCENES.filter((s) => s.id !== 'XRAY').every((s) => s.channelSafe)).toBe(true);
  });
});
