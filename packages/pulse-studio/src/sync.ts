/**
 * A/V sync harness analysis (O3, R18). The harness renders a click track through the real pipeline
 * with the SYNC scene (a small square that lights from each click), encodes it, then decodes the
 * MP4: clicks are found in the DECODED audio (so the mux is tested too) and flashes in the decoded
 * video. Every flash must start within +-1 frame of its click.
 */

/** Click times (s) in decoded audio: rising edges above `threshold`, at least `minGapSec` apart. */
export function detectClicks(
  samples: Float32Array,
  sampleRate: number,
  threshold = 0.3,
  minGapSec = 0.1,
): number[] {
  const out: number[] = [];
  let last = -Infinity;
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i] ?? 0);
    if (v >= threshold && (i - last) / sampleRate >= minGapSec) {
      out.push(i / sampleRate);
      last = i;
    } else if (v >= threshold) {
      last = i;
    }
  }
  return out;
}

/**
 * Flash start times (s) from a per-frame level series of the sync square (0-1): the first frame of
 * each lit run. With temporal supersampling a frame that is only partly lit has a partial level;
 * the start time is interpolated inside that frame's shutter so sub-frame offsets are measured.
 * Levels are relative: 0 = the square's off level, 1 = fully lit (the harness normalises).
 */
export function detectFlashes(levels: number[], fps: number, threshold = 0.1, shutter = 0.5): number[] {
  const out: number[] = [];
  let lit = false;
  for (let n = 0; n < levels.length; n++) {
    const v = levels[n] ?? 0;
    if (!lit && v >= threshold) {
      // A rising edge: the light switched on somewhere in this frame's shutter window. The fraction of
      // the window that saw it lit is the level of this frame divided by a full-on level.
      const full = Math.max(v, levels[n + 1] ?? v, levels[n + 2] ?? v, 1e-6);
      const litFrac = Math.min(1, v / full);
      // A fully lit first frame means the switch happened in the unsampled gap between shutters:
      // take the gap's middle (error <= half the gap, 4.2 ms at 60 fps with a 180-degree shutter).
      const gapMid = litFrac >= 0.999 ? (1 - shutter) / (2 * fps) : 0;
      out.push(n / fps + (0.5 - litFrac) * (shutter / fps) - gapMid);
      lit = true;
    } else if (lit && v < threshold * 0.5) {
      lit = false;
    }
  }
  return out;
}

export interface SyncPair {
  click: number;
  flash: number;
  errorMs: number;
}

export interface SyncReport {
  fps: number;
  clicks: number;
  flashes: number;
  pairs: SyncPair[];
  /** Clicks with no flash within half a second. */
  missing: number;
  /** Flashes with no click. */
  extra: number;
  meanErrorMs: number;
  maxAbsErrorMs: number;
  maxAbsErrorFrames: number;
  pass: boolean;
}

/** Pair each click with the nearest flash (within 0.5 s) and judge against +-`toleranceFrames`. */
export function syncReport(
  clicks: number[],
  flashes: number[],
  fps: number,
  toleranceFrames = 1,
): SyncReport {
  const pairs: SyncPair[] = [];
  const used = new Set<number>();
  let missing = 0;
  for (const c of clicks) {
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < flashes.length; i++) {
      if (used.has(i)) continue;
      const d = Math.abs((flashes[i] ?? 0) - c);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best < 0 || bestD > 0.5) {
      missing++;
      continue;
    }
    used.add(best);
    const f = flashes[best] ?? 0;
    pairs.push({ click: c, flash: f, errorMs: (f - c) * 1000 });
  }
  const errs = pairs.map((p) => p.errorMs);
  const maxAbs = errs.reduce((m, e) => Math.max(m, Math.abs(e)), 0);
  const frameMs = 1000 / fps;
  const extra = flashes.length - used.size;
  return {
    fps,
    clicks: clicks.length,
    flashes: flashes.length,
    pairs,
    missing,
    extra,
    meanErrorMs: errs.length ? errs.reduce((a, b) => a + b, 0) / errs.length : 0,
    maxAbsErrorMs: maxAbs,
    maxAbsErrorFrames: maxAbs / frameMs,
    pass: clicks.length > 0 && missing === 0 && extra === 0 && maxAbs <= toleranceFrames * frameMs + 1e-6,
  };
}

/** Click-track times for the harness song: a click every `interval` s starting at `start`. */
export function clickTimes(durationSec: number, interval = 0.5, start = 0.5): number[] {
  const out: number[] = [];
  // Irregular offsets (prime-ish fractions of a frame) so a constant error cannot hide behind rounding.
  for (let i = 0; start + i * interval < durationSec - 0.25; i++)
    out.push(start + i * interval + ((i * 7) % 13) / 1000);
  return out;
}

/** Synthesises the harness click track: 3 ms 2 kHz bursts at `times`, float32 mono. */
export function synthClickTrack(times: number[], durationSec: number, sampleRate = 48000): Float32Array {
  const out = new Float32Array(Math.ceil(durationSec * sampleRate));
  const len = Math.round(0.003 * sampleRate);
  for (const t of times) {
    const s0 = Math.round(t * sampleRate);
    for (let i = 0; i < len && s0 + i < out.length; i++) {
      out[s0 + i] =
        0.8 * Math.sin((2 * Math.PI * 2000 * i) / sampleRate) * (1 - i / len) + (i === 0 ? 0.6 : 0);
    }
  }
  return out;
}

/** 16-bit PCM mono WAV bytes (the harness song file). */
export function wavBytes(samples: Float32Array, sampleRate: number): Uint8Array {
  const data = samples.length * 2;
  const buf = new ArrayBuffer(44 + data);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + data, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, data, true);
  for (let i = 0; i < samples.length; i++) {
    const x = Math.max(-1, Math.min(1, samples[i] ?? 0));
    v.setInt16(44 + i * 2, Math.round(x * 32767), true);
  }
  return new Uint8Array(buf);
}
