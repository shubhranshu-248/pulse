import { describe, expect, it } from 'vitest';
import { blueNoise } from './bluenoise';
import { fixedSteps, frameTime, subframeTimes, ticksBetween } from './clock';
import { agx, halfToFloat, hexToRgb, relativeLuminance, srgbDecode, srgbEncode } from './color';
import { flashReport, luminanceChanges, maxFlashesPerSecond, measureFrame, type FrameLight } from './flash';
import { FrameStats } from './frame-stats';
import { halton, taaJitter } from './jitter';
import { TIERS, TIER_SETTINGS } from './tiers';

describe('clocks (Section 10)', () => {
  it('maps Studio frame n to n / fps', () => {
    expect(frameTime(120, 60)).toBe(2);
    expect(() => frameTime(1, 0)).toThrow(RangeError);
  });
  it('spreads supersampling sub-frames over the shutter around the frame time', () => {
    const t = subframeTimes(60, 60, 4, 0.5);
    expect(t).toHaveLength(4);
    expect(t.reduce((a, b) => a + b, 0) / 4).toBeCloseTo(1, 12);
    expect(t[3]! - t[0]!).toBeCloseTo((0.5 / 60) * 0.75, 12);
    expect(subframeTimes(3, 60, 1)).toEqual([0.05]);
  });
  it('steps a fixed-rate simulation and caps hitches', () => {
    expect(fixedSteps(0, 1 / 60)).toBe(1);
    expect(fixedSteps(0, 1 / 30)).toBe(2);
    expect(fixedSteps(0, 1)).toBe(4);
    expect(fixedSteps(1, 1)).toBe(0);
  });
  it('ticks: sub-frames inside a 60 Hz tick do not step; 240 Hz steps every 4th frame', () => {
    const fps = 60;
    let steps = 0;
    let prev = -1;
    for (let n = 0; n < 120; n++)
      for (const t of subframeTimes(n, fps, 8)) {
        if (prev >= 0) steps += ticksBetween(prev, t);
        prev = t;
      }
    expect(steps).toBe(119);
    const at240 = Array.from({ length: 8 }, (_, i) => ticksBetween(i / 240, (i + 1) / 240));
    expect(at240).toEqual([0, 0, 0, 1, 0, 0, 0, 1]);
    expect(ticksBetween(0, 1)).toBe(4);
  });
});

describe('TAA jitter', () => {
  it('is the Halton (2,3) sequence centred on zero', () => {
    expect(halton(1, 2)).toBe(0.5);
    expect(halton(2, 3)).toBeCloseTo(2 / 3, 12);
    const js = Array.from({ length: 8 }, (_, i) => taaJitter(i));
    for (const [x, y] of js) {
      expect(Math.abs(x)).toBeLessThan(0.5);
      expect(Math.abs(y)).toBeLessThan(0.5);
    }
    expect(taaJitter(8)).toEqual(taaJitter(0));
  });
});

describe('blue noise (void-and-cluster)', () => {
  const n = blueNoise(16, 3);
  it('is a permutation of evenly spaced ranks and deterministic', () => {
    const sorted = [...n].sort((a, b) => a - b);
    sorted.forEach((v, i) => expect(v).toBeCloseTo((i + 0.5) / 256, 6));
    expect(blueNoise(16, 3)).toEqual(n);
  });
  it('spreads low thresholds evenly (no clumps): the darkest 10 % never touch', () => {
    const size = 16;
    const dark = [...n.keys()].filter((i) => n[i]! < 0.1);
    for (const a of dark)
      for (const b of dark) {
        if (a === b) continue;
        const dx = Math.min(Math.abs((a % size) - (b % size)), size - Math.abs((a % size) - (b % size)));
        const dy = Math.min(
          Math.abs(((a / size) | 0) - ((b / size) | 0)),
          size - Math.abs(((a / size) | 0) - ((b / size) | 0)),
        );
        expect(Math.max(dx, dy)).toBeGreaterThan(1);
      }
  });
});

describe('colour', () => {
  it('AgX maps black to black, keeps grey neutral and compresses highlights below 1', () => {
    expect(agx([0, 0, 0]).every((v) => v < 1e-3)).toBe(true);
    const g = agx([0.18, 0.18, 0.18]);
    expect(Math.abs(g[0] - g[1])).toBeLessThan(1e-3);
    expect(g[1]).toBeGreaterThan(0.1);
    const hot = agx([50, 50, 50]);
    expect(hot[0]).toBeLessThan(1);
    expect(hot[0]).toBeGreaterThan(0.9);
    expect(agx([4, 4, 4])[0]).toBeGreaterThan(agx([1, 1, 1])[0]);
  });
  it('sRGB round-trips and the base colour is the charcoal token', () => {
    for (const x of [0, 0.002, 0.2, 0.7, 1]) expect(srgbDecode(srgbEncode(x))).toBeCloseTo(x, 6);
    expect(hexToRgb('#0E0F11').map((v) => Math.round(v * 255))).toEqual([14, 15, 17]);
    expect(relativeLuminance(1, 1, 1)).toBeCloseTo(1, 6);
  });
  it('decodes half floats', () => {
    expect(halfToFloat(0x3c00)).toBe(1);
    expect(halfToFloat(0xc000)).toBe(-2);
    expect(halfToFloat(0x3555)).toBeCloseTo(0.33325, 4);
    expect(halfToFloat(0x0001)).toBeCloseTo(5.96e-8, 9);
  });
});

describe('flash detector (R12, WCAG 2.3.1)', () => {
  const frame = (l: number): FrameLight => ({ luminance: new Array(10).fill(l), red: new Array(10).fill(0) });
  const series = (fps: number, sec: number, f: (t: number) => number): FrameLight[] =>
    Array.from({ length: fps * sec }, (_, i) => frame(f(i / fps)));

  it('fails a 5 Hz full-screen strobe', () => {
    const r = flashReport(
      series(60, 3, (t) => (Math.floor(t * 10) % 2 ? 0.9 : 0.05)),
      60,
    );
    expect(r.pass).toBe(false);
    expect(r.generalPerSecond).toBeGreaterThanOrEqual(4);
  });
  it('passes a 2 Hz pulse and a single big drop moment', () => {
    expect(
      flashReport(
        series(60, 4, (t) => 0.2 + 0.3 * (Math.sin(t * 2 * Math.PI * 2) * 0.5 + 0.5)),
        60,
      ).pass,
    ).toBe(true);
    const drop = flashReport(
      series(60, 4, (t) => (t > 2 && t < 2.3 ? 0.6 : 0.05)),
      60,
    );
    expect(drop.pass).toBe(true);
    expect(drop.generalPerSecond).toBe(1);
  });
  it('ignores fast flicker that stays small (< 10 %) or stays bright (darker side >= 0.8)', () => {
    expect(
      flashReport(
        series(60, 2, (t) => (Math.floor(t * 20) % 2 ? 0.1 : 0.15)),
        60,
      ).pass,
    ).toBe(true);
    expect(
      flashReport(
        series(60, 2, (t) => (Math.floor(t * 20) % 2 ? 0.85 : 0.98)),
        60,
      ).pass,
    ).toBe(true);
  });
  it('catches a strobe in one region only', () => {
    const frames = Array.from({ length: 120 }, (_, i) => {
      const f = frame(0.05);
      f.luminance[5] = Math.floor(i / 6) % 2 ? 0.9 : 0.05;
      return f;
    });
    const r = flashReport(frames, 60);
    expect(r.pass).toBe(false);
    expect(r.worstRegion).toBe(5);
  });
  it('fails red flashing', () => {
    const frames = Array.from({ length: 120 }, (_, i) => ({
      luminance: new Array(10).fill(0.1),
      red: new Array(10).fill(Math.floor(i / 6) % 2 ? 0.5 : 0),
    }));
    expect(flashReport(frames, 60).redPerSecond).toBeGreaterThan(3);
  });
  it('counts changes and flashes per second', () => {
    expect(luminanceChanges([0, 0.5, 0, 0.5, 0], 1)).toHaveLength(4);
    expect(maxFlashesPerSecond([0, 0.1, 0.2, 0.3, 1.5])).toBe(2);
  });
  it('measures luminance and red share from RGBA pixels', () => {
    const w = 6;
    const h = 6;
    const px = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) px.set([255, 0, 0, 255], i * 4);
    const m = measureFrame(px, w, h, 255, 1);
    expect(m.red[0]).toBe(1);
    expect(m.luminance[0]).toBeCloseTo(0.2126, 4);
  });
});

describe('frame stats + tiers', () => {
  it('reports percentiles', () => {
    const s = new FrameStats(100);
    for (let i = 1; i <= 100; i++) s.push(i);
    expect(s.percentile(50)).toBe(50);
    expect(s.percentile(99)).toBe(99);
    expect(s.summary().max).toBe(100);
  });
  it('tiers get cheaper monotonically', () => {
    const t = TIERS.map((k) => TIER_SETTINGS[k]);
    for (let i = 1; i < t.length; i++) {
      expect(t[i]!.particles).toBeLessThan(t[i - 1]!.particles);
      expect(t[i]!.renderScale).toBeLessThanOrEqual(t[i - 1]!.renderScale);
    }
    expect(TIER_SETTINGS.ultra.particles).toBeGreaterThanOrEqual(1_000_000);
  });
});
