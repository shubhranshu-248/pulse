import type { FeatureEvent, SignalFrame, SongAnalysis } from '@pulse/engine';

/** Lane groups the toolbar can switch off (P0 mockup: onsets, beats + prediction, drums, chroma, sections). */
export const LANE_GROUPS = ['onsets', 'beats', 'drums', 'chroma', 'sections'] as const;
export type LaneGroup = (typeof LANE_GROUPS)[number];
export type LaneId =
  'spectrum' | 'onsets' | 'kick' | 'snare' | 'hat' | 'beats' | 'chroma' | 'energy' | 'sections';

export interface Lane {
  id: LaneId;
  label: string;
  y: number;
  h: number;
}

const LANES: { id: LaneId; label: string; weight: number; group?: LaneGroup }[] = [
  { id: 'spectrum', label: 'SPECTRUM', weight: 26 },
  { id: 'onsets', label: 'ONSETS', weight: 11, group: 'onsets' },
  { id: 'kick', label: 'KICK', weight: 7, group: 'drums' },
  { id: 'snare', label: 'SNARE', weight: 7, group: 'drums' },
  { id: 'hat', label: 'HAT', weight: 7, group: 'drums' },
  { id: 'beats', label: 'BEATS', weight: 8, group: 'beats' },
  { id: 'chroma', label: 'CHROMA', weight: 17, group: 'chroma' },
  { id: 'energy', label: 'ENERGY', weight: 10 },
  { id: 'sections', label: 'SECTIONS', weight: 7, group: 'sections' },
];

export const AXIS_H = 18;

/** Vertical layout of the visible lanes inside a canvas of `height` CSS px. */
export function layoutLanes(height: number, hidden: ReadonlySet<LaneGroup>): Lane[] {
  const visible = LANES.filter((l) => !l.group || !hidden.has(l.group));
  const total = visible.reduce((s, l) => s + l.weight, 0);
  const avail = Math.max(0, height - AXIS_H);
  let y = 0;
  return visible.map((l) => {
    const h = Math.floor((l.weight / total) * avail);
    const lane = { id: l.id, label: l.label, y, h };
    y += h;
    return lane;
  });
}

export interface XrayFrame {
  width: number;
  height: number;
  /** AudioContext time being heard now. */
  now: number;
  past: number;
  future: number;
  frames: readonly SignalFrame[];
  events: readonly FeatureEvent[];
  nextBeat: number;
  /** Offline analysis of the playing file + where song time 0 sits on the audio clock. */
  analysis: SongAnalysis | null;
  songStart: number;
  accentHue: number;
  hidden: ReadonlySet<LaneGroup>;
}

export const LABEL_W = 92;
const C = {
  bg: '#0E0F11',
  line: '#2A2E33',
  text: '#E8E6E1',
  text2: '#8C8F94',
  text3: '#5C6066',
};

/** HSL -> [r,g,b] 0-255. */
export function hsl(h: number, s: number, l: number): [number, number, number] {
  const S = s / 100;
  const L = l / 100;
  const k = (n: number): number => (n + h / 30) % 12;
  const a = S * Math.min(L, 1 - L);
  const f = (n: number): number => L - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

/** 256-step heat ramp in the accent hue: near-black -> accent -> soft white top. */
export function heatRamp(hue: number): Uint8ClampedArray {
  const ramp = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const v = i / 255;
    const [r, g, b] = hsl(hue, 30 + 30 * v, 8 + 62 * v ** 1.6);
    ramp.set([r, g, b], i * 3);
  }
  return ramp;
}

let scratch: HTMLCanvasElement | null = null;

/** Draw rows x columns of 0-1 values as a heat strip (spectrum, chroma). */
function heatStrip(
  g: CanvasRenderingContext2D,
  cols: Float32Array[],
  rows: number,
  ramp: Uint8ClampedArray,
  x0: number,
  x1: number,
  y: number,
  h: number,
): void {
  if (cols.length === 0) return;
  scratch ??= document.createElement('canvas');
  scratch.width = cols.length;
  scratch.height = rows;
  const sg = scratch.getContext('2d');
  if (!sg) return;
  const img = sg.createImageData(cols.length, rows);
  cols.forEach((col, c) => {
    for (let r = 0; r < rows; r++) {
      const v = Math.max(0, Math.min(255, Math.round((col[r] ?? 0) * 255)));
      const p = ((rows - 1 - r) * cols.length + c) * 4; // low rows at the bottom
      img.data.set(ramp.subarray(v * 3, v * 3 + 3), p);
      img.data[p + 3] = 255;
    }
  });
  sg.putImageData(img, 0, 0);
  g.imageSmoothingEnabled = false;
  g.drawImage(scratch, x0, y, x1 - x0, h);
}

/** Display range of the spectrum (dB-mapped 0-1 bands): the top `SPECTRUM_RANGE` below the loudest band in view. */
export const SPECTRUM_RANGE = 0.55;

/** Loudest band value among the frames in view (sets the spectrum colour scale; quiet mic input stays visible). */
export function spectrumPeak(frames: readonly { bands: Float32Array }[]): number {
  let peak = 0;
  for (const f of frames) for (const v of f.bands) if (v > peak) peak = v;
  return peak;
}

/** Spectrum display: map [peak - range, peak] to 0-1. */
export function lift(bands: Float32Array, peak: number): Float32Array {
  const out = new Float32Array(bands.length);
  if (peak < 0.05) return out; // silence stays dark
  const floor = peak - SPECTRUM_RANGE;
  for (let i = 0; i < bands.length; i++) out[i] = Math.max(0, ((bands[i] ?? 0) - floor) / SPECTRUM_RANGE);
  return out;
}

export function drawXray(g: CanvasRenderingContext2D, f: XrayFrame): void {
  const { width: W, height: H } = f;
  const lanes = layoutLanes(H, f.hidden);
  const plotX = LABEL_W;
  const plotW = Math.max(1, W - LABEL_W - 8);
  const t0 = f.now - f.past;
  const span = f.past + f.future;
  const x = (t: number): number => plotX + ((t - t0) / span) * plotW;
  const inView = (t: number): boolean => t >= t0 && t <= t0 + span;
  const accent = `hsl(${f.accentHue} 55% 66%)`;
  const accentDim = `hsl(${f.accentHue} 40% 50%)`;
  const ramp = heatRamp(f.accentHue);

  g.fillStyle = C.bg;
  g.fillRect(0, 0, W, H);
  g.font = '500 10px Inter, system-ui, sans-serif';
  g.textBaseline = 'top';

  const visibleFrames = f.frames.filter((fr) => fr.time >= t0 - 0.05 && fr.time <= f.now);
  const first = visibleFrames[0];
  const last = visibleFrames[visibleFrames.length - 1];
  const xa = first ? x(first.time) : plotX;
  const xb = last ? x(last.time) : plotX;
  const songT = (t: number): number => t - f.songStart;
  const ctxT = (s: number): number => s + f.songStart;

  // Bar lines: live downbeats (accent) through every lane.
  g.lineWidth = 1;
  for (const e of f.events) {
    if (e.type !== 'downbeat' || !inView(e.time)) continue;
    g.strokeStyle = C.line;
    g.beginPath();
    g.moveTo(Math.round(x(e.time)) + 0.5, 0);
    g.lineTo(Math.round(x(e.time)) + 0.5, H - AXIS_H);
    g.stroke();
  }

  for (const lane of lanes) {
    const { y, h } = lane;
    g.fillStyle = C.text3;
    g.fillText(lane.label, 10, y + 6);
    g.strokeStyle = C.line;
    g.beginPath();
    g.moveTo(plotX, y + h - 0.5);
    g.lineTo(W, y + h - 0.5);
    g.stroke();
    const pad = 4;
    switch (lane.id) {
      case 'spectrum': {
        const peak = spectrumPeak(visibleFrames);
        heatStrip(
          g,
          visibleFrames.map((fr) => lift(fr.bands, peak)),
          64,
          ramp,
          xa,
          xb,
          y + pad,
          h - 2 * pad,
        );
        break;
      }
      case 'chroma':
        heatStrip(
          g,
          visibleFrames.map((fr) => fr.chroma),
          12,
          ramp,
          xa,
          xb,
          y + pad,
          h - 2 * pad,
        );
        g.fillStyle = C.text3;
        g.font = '400 8px Inter, system-ui, sans-serif';
        (
          [
            ['C', 0],
            ['D', 2],
            ['E', 4],
            ['F', 5],
            ['G', 7],
            ['A', 9],
            ['B', 11],
          ] as const
        ).forEach(([n, pc]) => g.fillText(n, plotX - 12, y + pad + (h - 2 * pad) * (1 - (pc + 1) / 12)));
        g.font = '500 10px Inter, system-ui, sans-serif';
        break;
      case 'onsets': {
        g.strokeStyle = C.text2;
        g.beginPath();
        visibleFrames.forEach((fr, i) => {
          const yy = y + h - pad - (fr.onset ?? 0) * (h - 2 * pad);
          if (i === 0) g.moveTo(x(fr.time), yy);
          else g.lineTo(x(fr.time), yy);
        });
        g.stroke();
        break;
      }
      case 'kick':
      case 'snare':
      case 'hat': {
        g.fillStyle = lane.id === 'kick' ? accent : lane.id === 'snare' ? C.text : C.text2;
        for (const e of f.events) {
          if (e.type !== lane.id || !inView(e.time) || e.time > f.now) continue;
          g.globalAlpha = 0.35 + 0.65 * e.strength;
          g.fillRect(Math.round(x(e.time)) - 1, y + h * 0.2, 2, h * 0.6);
        }
        g.globalAlpha = 1;
        break;
      }
      case 'beats': {
        // Offline beats of the file (truth reference): thin grey ticks in the lower half.
        if (f.analysis) {
          g.fillStyle = C.text3;
          for (const b of f.analysis.beats) {
            const t = ctxT(b);
            if (inView(t)) g.fillRect(Math.round(x(t)), y + h * 0.55, 1, h * 0.35);
          }
        }
        // Live predicted beats: accent; downbeats taller; future beats outlined.
        for (const e of f.events) {
          if (e.type !== 'beat' || !inView(e.time)) continue;
          const down = e.detail === 0;
          const top = y + (down ? h * 0.08 : h * 0.25);
          const bh = h * 0.5 - (top - y) + h * 0.05;
          if (e.time <= f.now) {
            g.fillStyle = down ? accent : accentDim;
            g.fillRect(Math.round(x(e.time)) - 1, top, down ? 3 : 2, bh);
          } else {
            g.strokeStyle = accentDim;
            g.strokeRect(Math.round(x(e.time)) - 1.5, top + 0.5, 3, bh);
          }
        }
        break;
      }
      case 'energy': {
        const curve = (key: 'energy' | 'centroid', color: string): void => {
          g.strokeStyle = color;
          g.beginPath();
          visibleFrames.forEach((fr, i) => {
            const yy = y + h - pad - fr[key] * (h - 2 * pad);
            if (i === 0) g.moveTo(x(fr.time), yy);
            else g.lineTo(x(fr.time), yy);
          });
          g.stroke();
        };
        curve('centroid', C.text3);
        curve('energy', accent);
        break;
      }
      case 'sections': {
        if (!f.analysis) {
          g.fillStyle = C.text3;
          g.fillText('files only (offline analysis)', plotX + 8, y + h / 2 - 5);
          break;
        }
        for (const s of f.analysis.sections) {
          const a = Math.max(plotX, x(ctxT(s.start)));
          const b = Math.min(plotX + plotW, x(ctxT(s.end)));
          if (b <= a) continue;
          g.fillStyle = `hsla(${f.accentHue} 30% ${18 + 30 * s.energy}% / 0.9)`;
          g.fillRect(a + 1, y + pad, b - a - 2, h - 2 * pad);
          g.fillStyle = C.text;
          g.fillText(s.label, a + 6, y + h / 2 - 5);
        }
        g.fillStyle = accent;
        for (const d of f.analysis.drops) {
          const t = ctxT(d);
          if (!inView(t)) continue;
          g.beginPath();
          g.moveTo(x(t), y + pad);
          g.lineTo(x(t) + 6, y + h / 2);
          g.lineTo(x(t), y + h - pad);
          g.fill();
          g.fillText('DROP', x(t) + 9, y + h / 2 - 5);
        }
        break;
      }
    }
  }

  // Bottom axis: bar numbers from the offline downbeats (files) or seconds.
  const axisY = H - AXIS_H + 4;
  g.fillStyle = C.text3;
  if (f.analysis && f.analysis.downbeats.length) {
    f.analysis.downbeats.forEach((d, i) => {
      const t = ctxT(d);
      if (inView(t)) g.fillText(`bar ${i + 1}`, x(t) + 3, axisY);
    });
  } else {
    for (let s = Math.ceil(t0); s <= t0 + span; s++) g.fillText(`${Math.round(songT(s))} s`, x(s) + 3, axisY);
  }

  // Now line (what is heard) and the predicted next beat.
  const xn = Math.round(x(f.now)) + 0.5;
  g.strokeStyle = C.text;
  g.beginPath();
  g.moveTo(xn, 0);
  g.lineTo(xn, H - AXIS_H);
  g.stroke();
  g.fillStyle = C.text;
  g.fillText('now', xn + 4, 4);
  if (Number.isFinite(f.nextBeat) && f.nextBeat > f.now && inView(f.nextBeat)) {
    const xb2 = Math.round(x(f.nextBeat)) + 0.5;
    g.strokeStyle = accent;
    g.setLineDash([4, 4]);
    g.beginPath();
    g.moveTo(xb2, 0);
    g.lineTo(xb2, H - AXIS_H);
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = accent;
    g.fillText('next beat', xb2 + 5, 18);
    g.fillText(`+${Math.round((f.nextBeat - f.now) * 1000)} ms`, xb2 + 5, 31);
  }
}
