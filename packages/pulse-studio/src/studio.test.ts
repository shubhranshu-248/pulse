import { describe, expect, it } from 'vitest';
import {
  bandingReport,
  candidates,
  clickTimes,
  createManifest,
  decodeArgs,
  detectClicks,
  detectFlashes,
  dither10,
  encodeArgs,
  manifestId,
  masterBitrate,
  packRgb10,
  parseEncoderList,
  parseManifest,
  sameRender,
  sha256Hex,
  stripRowPadding,
  synthClickTrack,
  syncReport,
  unpackRgb10,
  wavBytes,
} from './index';

const HASH = 'a'.repeat(64);
const base = {
  songHash: HASH,
  songFile: 'song.flac',
  ledgerId: null,
  test: true,
  scene: 'DRIFT',
  seed: 7,
  width: 3840,
  height: 2160,
  fps: 60,
  codec: 'hevc' as const,
  supersamples: 8,
  engineVersion: '0.3.0',
  renderVersion: '0.3.0',
  pulseCommit: 'abc1234',
  now: new Date('2026-12-01T00:00:00Z'),
};

describe('manifest', () => {
  it('round-trips through JSON and the schema', () => {
    const m = createManifest(base);
    expect(parseManifest(JSON.stringify(m))).toEqual(m);
    expect(m.id).toBe(manifestId(base));
    expect(m.bitDepth).toBe(10);
  });
  it('refuses a non-test render without a ledger id (R4)', () => {
    expect(() => createManifest({ ...base, test: false })).toThrow(/ledgerId/);
    expect(createManifest({ ...base, test: false, ledgerId: 'ncs-001' }).ledgerId).toBe('ncs-001');
  });
  it('same inputs = same render, whatever the time or commit', () => {
    const a = createManifest(base);
    const b = createManifest({ ...base, now: new Date('2027-01-01'), pulseCommit: 'def5678' });
    expect(sameRender(a, b)).toBe(true);
    expect(sameRender(a, createManifest({ ...base, seed: 8 }))).toBe(false);
  });
  it('bitrate scales with pixel rate; 4K60 HEVC is the channel master rate', () => {
    expect(masterBitrate(3840, 2160, 60, 'hevc')).toBe(120000);
    expect(masterBitrate(1920, 1080, 60, 'hevc')).toBe(30000);
    expect(masterBitrate(3840, 2160, 60, 'av1')).toBeLessThan(120000);
  });
  it('hashes bytes with sha256', async () => {
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

describe('encoders', () => {
  const listing = ` V....D libx264 x264\n V....D hevc_nvenc NVIDIA NVENC hevc encoder\n V..... libsvtav1 SVT-AV1\n A....D aac AAC\n V....D hevc_qsv QSV`;
  it('parses the encoder list and orders hardware first', () => {
    const l = parseEncoderList(listing);
    expect(l.has('aac')).toBe(false);
    expect(candidates(l, 'auto')).toEqual(['hevc_nvenc', 'hevc_qsv', 'libsvtav1']);
    expect(candidates(l, 'av1')).toEqual(['libsvtav1']);
  });
  it('builds a 10-bit BT.709 encode with the original audio cut to the video length', () => {
    const a = encodeArgs({
      encoder: 'hevc_nvenc',
      width: 3840,
      height: 2160,
      fps: 60,
      bitrateK: 120000,
      audio: 's.flac',
      frames: 600,
      out: 'o.mp4',
    });
    expect(a).toContain('x2bgr10le');
    expect(a.join(' ')).toMatch(/format=p010le/);
    expect(a.join(' ')).toMatch(/-profile:v main10/);
    expect(a.join(' ')).toMatch(/-colorspace bt709/);
    expect(a[a.indexOf('-t') + 1]).toBe('10.000000');
    expect(a).toContain('hvc1');
    const sw = encodeArgs({
      encoder: 'libsvtav1',
      width: 64,
      height: 64,
      fps: 60,
      bitrateK: 8000,
      audio: null,
      frames: 1,
      out: 'o.mp4',
    });
    expect(sw.join(' ')).toMatch(/yuv420p10le/);
    expect(sw).not.toContain('1:a:0');
    // Frames carry BT.709 primaries + transfer, not only the matrix (Card 19: tags were "unknown").
    expect(sw.join(' ')).toMatch(/setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709/);
    // SVT-AV1 4.x refuses -maxrate in VBR mode (found on the PC at Card 19).
    expect(sw).not.toContain('-maxrate');
    expect(sw[sw.indexOf('-b:v') + 1]).toBe('8000k');
  });
  it('decodes to float32 48 kHz stereo on stdout', () => {
    expect(decodeArgs('x.mp3').join(' ')).toMatch(/-ar 48000 -f f32le pipe:1/);
  });
});

describe('sync analysis', () => {
  const fps = 60;
  const clicks = clickTimes(10);
  /** Simulate a supersampled flash series: square on for 0.1 s from each click + offset, shutter 0.5. */
  const series = (offset: number) => {
    const n = 10 * fps;
    const out: number[] = [];
    for (let f = 0; f < n; f++) {
      let lit = 0;
      const S = 16;
      for (let s = 0; s < S; s++) {
        const t = f / fps + ((s + 0.5) / S - 0.5) * (0.5 / fps);
        if (clicks.some((c) => t >= c + offset && t < c + offset + 0.1)) lit++;
      }
      out.push(lit / S);
    }
    return out;
  };
  it('passes a perfectly synced render with sub-frame accuracy', () => {
    const r = syncReport(clicks, detectFlashes(series(0), fps), fps);
    expect(r.pass).toBe(true);
    expect(r.maxAbsErrorMs).toBeLessThan(4.5);
  });
  it('fails a render 2 frames late', () => {
    const r = syncReport(clicks, detectFlashes(series(2 / fps), fps), fps);
    expect(r.pass).toBe(false);
    expect(Math.abs(r.meanErrorMs - 33.3)).toBeLessThan(3);
  });
  it('flags missing and extra flashes', () => {
    const f = detectFlashes(series(0), fps);
    expect(syncReport(clicks, f.slice(1), fps).missing).toBe(1);
    expect(syncReport(clicks, [...f, 9.9], fps).extra).toBe(1);
  });
  it('finds clicks in a synthesised track and writes a WAV', () => {
    const track = synthClickTrack(clicks, 10, 48000);
    const found = detectClicks(track, 48000);
    expect(found.length).toBe(clicks.length);
    found.forEach((t, i) => expect(Math.abs(t - (clicks[i] ?? 0))).toBeLessThan(1e-4));
    expect(wavBytes(track, 48000).length).toBe(44 + track.length * 2);
  });
});

describe('banding', () => {
  const W = 960;
  const H = 120;
  const gradient = (dither: boolean) => {
    const img = new Uint8Array(W * H);
    let seed = 1;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const v = 14 + (x / W) * 12; // a dark charcoal gradient, 12 levels over 960 px
        img[y * W + x] = dither ? Math.floor(v + rnd()) : Math.floor(v);
      }
    return img;
  };
  it('fails a stepped dark gradient', () => {
    const r = bandingReport(gradient(false), W, H);
    expect(r.pass).toBe(false);
    expect(r.longestBandPx).toBeGreaterThan(60);
  });
  it('passes the same gradient dithered, and a flat field', () => {
    expect(bandingReport(gradient(true), W, H).pass).toBe(true);
    expect(bandingReport(new Uint8Array(W * H).fill(14), W, H).contoursPerMp).toBe(0);
  });
});

describe('10-bit pack', () => {
  it('matches x2bgr10le / rgb10a2unorm bit layout', () => {
    const p = packRgb10(1, 0, 0.5);
    expect(p & 1023).toBe(1023);
    expect(unpackRgb10(p)).toEqual([1023, 0, 512]);
    expect(p >>> 30).toBe(3);
  });
  it('dither rounds by threshold', () => {
    expect(dither10(0.5, 0)).toBe(511);
    expect(dither10(0.5, 0.99)).toBe(512);
  });
  it('strips 256-byte row padding', () => {
    const w = 3;
    const src = new Uint8Array(256 * 2).map((_, i) => i % 256);
    const out = stripRowPadding(src, w, 2);
    expect(out.length).toBe(24);
    expect(out[12]).toBe(0);
  });
});
