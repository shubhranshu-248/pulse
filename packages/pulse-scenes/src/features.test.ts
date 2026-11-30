import { createAnalysisBus, createFeatureBus, analyseSong } from '@pulse/engine';
import { drumLoop } from '@pulse/engine/synth';
import { describe, expect, it } from 'vitest';
import { FeatureSnapshotter, decay, dropEnvelope } from './features';
import { AVAILABLE_SCENES, SCENES, accentLinear, columnsLayout, sceneInfo } from './index';

describe('envelopes', () => {
  it('decay from 1 and are 0 before the first event', () => {
    expect(decay(0, 0.1)).toBe(1);
    expect(decay(0.1, 0.1)).toBeCloseTo(Math.exp(-1), 12);
    expect(decay(Infinity, 0.1)).toBe(0);
    expect(decay(-0.01, 0.1)).toBe(0);
  });
  it('the drop rises in 60 ms then settles slowly (one big moment)', () => {
    expect(dropEnvelope(0)).toBe(0);
    expect(dropEnvelope(0.03)).toBeCloseTo(0.5, 6);
    expect(dropEnvelope(0.06)).toBe(1);
    expect(dropEnvelope(1)).toBeGreaterThan(0.4);
    expect(dropEnvelope(6)).toBeLessThan(0.02);
  });
});

describe('FeatureSnapshotter', () => {
  it('holds early (predicted) events until their time arrives - visuals land ON the beat', () => {
    const bus = createFeatureBus();
    const snap = new FeatureSnapshotter(bus);
    bus.publish({ type: 'beat', time: 1.0, strength: 1, detail: 0 });
    expect(snap.frame(0.95).beat).toBe(0);
    expect(snap.frame(1.0).beat).toBe(1);
    expect(snap.frame(1.2).beat).toBeCloseTo(Math.exp(-1), 6);
  });
  it('tracks beat and bar phase and tempo from beats', () => {
    const bus = createFeatureBus();
    const snap = new FeatureSnapshotter(bus);
    for (let i = 0; i < 8; i++) bus.publish({ type: 'beat', time: i * 0.5, strength: 0.9, detail: i % 4 });
    const f = snap.frame(3.75);
    expect(f.bpm).toBeCloseTo(120, 6);
    expect(f.beatPhase).toBeCloseTo(0.5, 6);
    expect(f.barPhase).toBeCloseTo(0.875, 6);
    expect(f.confident).toBe(true);
    expect(snap.frame(9).confident).toBe(false); // beats stopped
  });
  it('is deterministic over a whole song (Studio)', () => {
    const a = analyseSong({
      channels: drumLoop({ durationSec: 10, tempo: [[0, 124]] }).samples,
      sampleRate: 44100,
    });
    const run = (): string => {
      const bus = createAnalysisBus(a);
      const snap = new FeatureSnapshotter(bus);
      const out: number[] = [];
      for (let n = 0; n < 600; n++) {
        bus.advanceTo(n / 60);
        const f = snap.frame(n / 60);
        out.push(f.kick, f.beat, f.energy, f.barPhase);
      }
      snap.dispose();
      return JSON.stringify(out);
    };
    expect(run()).toBe(run());
  });
});

describe('scene catalogue', () => {
  it('COLUMNS and DRIFT are available; the rest are labelled with their phase', () => {
    expect(AVAILABLE_SCENES).toEqual(['COLUMNS', 'DRIFT']);
    expect(sceneInfo('ORBIT').phase).toBe('P6');
    expect(SCENES.find((s) => s.id === 'XRAY')?.channelSafe).toBe(false);
  });
  it('COLUMNS layout follows the P0 frame and fits 9:16', () => {
    const l = columnsLayout(1920, 1080);
    expect(l.floorY).toBeCloseTo(1080 * 0.66, 6);
    expect(l.x0 + 64 * l.gap).toBeCloseTo(1920 - l.x0, 6);
    const v = columnsLayout(1080, 1920);
    expect(v.x0).toBeGreaterThan(0);
    expect(v.floorY - v.maxH).toBeGreaterThan(0);
  });
  it('accent is linear light from the key, default without one', () => {
    const c = accentLinear('C', 'major', 0.5, 0.5);
    for (const v of c) expect(v).toBeGreaterThanOrEqual(0);
    expect(accentLinear(null, 'major', 0, 0)).toHaveLength(3);
  });
});
