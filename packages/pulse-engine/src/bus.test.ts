import { describe, expect, it } from 'vitest';
import { analyseSong } from './analyse';
import { createAnalysisBus, createFeatureBus, type FeatureEvent } from './bus';
import { drumLoop } from './synth';

describe('analysis feature bus (Studio, deterministic clock)', () => {
  const a = analyseSong({
    channels: drumLoop({ durationSec: 12, tempo: [[0, 120]] }).samples,
    sampleRate: 44100,
  });

  it('fires every event exactly once, in time order, as frames advance', () => {
    const bus = createAnalysisBus(a);
    const seen: FeatureEvent[] = [];
    for (const type of ['beat', 'downbeat', 'kick'] as const) bus.subscribe(type, (e) => seen.push(e));
    for (let n = 0; n <= 12 * 60; n++) bus.advanceTo(n / 60);
    expect(seen.filter((e) => e.type === 'beat')).toHaveLength(a.beats.length);
    expect(seen.filter((e) => e.type === 'downbeat')).toHaveLength(a.downbeats.length);
    for (let i = 1; i < seen.length; i++) expect(seen[i]!.time).toBeGreaterThanOrEqual(seen[i - 1]!.time);
    const downs = seen.filter((e) => e.type === 'beat' && e.detail === 0).map((e) => e.time);
    expect(downs).toEqual(a.downbeats);
  });
  it('replays identically after reset and refuses to run backwards', () => {
    const bus = createAnalysisBus(a);
    const run = (): number[] => {
      const t: number[] = [];
      const off = bus.subscribe('onset', (e) => t.push(e.time));
      for (let n = 0; n <= 600; n++) bus.advanceTo(n / 60);
      off();
      return t;
    };
    const first = run();
    bus.reset();
    expect(run()).toEqual(first);
    expect(() => bus.advanceTo(1)).toThrow(RangeError);
  });
  it('samples continuous signals', () => {
    const bus = createAnalysisBus(a);
    expect(bus.sample('energy', 5)).toBeGreaterThan(0.3);
    expect(bus.sample('bands', 5)).toHaveLength(64);
    expect(bus.sample('chroma', 5)).toHaveLength(12);
    expect(bus.sample('energy', -1)).toBe(a.energy[0]);
  });
});

describe('live feature bus', () => {
  it('delivers to subscribers until they unsubscribe', () => {
    const bus = createFeatureBus();
    const got: number[] = [];
    const off = bus.subscribe('beat', (e) => got.push(e.time));
    bus.publish({ type: 'beat', time: 1, strength: 1 });
    off();
    bus.publish({ type: 'beat', time: 2, strength: 1 });
    expect(got).toEqual([1]);
  });
  it('interpolates energy between snapshots and drops old history', () => {
    const bus = createFeatureBus(1);
    const z = new Float32Array(64);
    const c = new Float32Array(12);
    bus.pushFrame({ time: 0, energy: 0, centroid: 0, bands: z, chroma: c });
    bus.pushFrame({ time: 1, energy: 1, centroid: 0.5, bands: z, chroma: c });
    expect(bus.sample('energy', 0.5)).toBeCloseTo(0.5, 6);
    expect(bus.sample('energy', -1)).toBe(0);
    for (let t = 2; t < 10; t++) bus.pushFrame({ time: t, energy: 0.2, centroid: 0, bands: z, chroma: c });
    expect(bus.sample('energy', 0.5)).toBe(0); // forgotten: before the kept history
    expect(bus.latest?.time).toBe(9);
  });
});
