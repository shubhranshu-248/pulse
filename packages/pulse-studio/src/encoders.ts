import type { Codec } from './manifest';

/**
 * Encoder choice (CLAUDE.md 8.5, ADR-005): hardware first, software last - same quality targets,
 * only time varies (P3). The LGPL FFmpeg build has no x265, so SVT-AV1 is the software fallback.
 */
export const ENCODER_ORDER = [
  'hevc_nvenc',
  'hevc_amf',
  'hevc_qsv',
  'hevc_videotoolbox',
  'av1_nvenc',
  'libsvtav1',
] as const;
export type EncoderName = (typeof ENCODER_ORDER)[number];

export const ENCODER_CODEC: Record<EncoderName, Codec> = {
  hevc_nvenc: 'hevc',
  hevc_amf: 'hevc',
  hevc_qsv: 'hevc',
  hevc_videotoolbox: 'hevc',
  av1_nvenc: 'av1',
  libsvtav1: 'av1',
};

/** Encoder names listed by `ffmpeg -hide_banner -encoders` (V..... name  description). */
export function parseEncoderList(text: string): Set<string> {
  const out = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*V[.A-Z]{5}\s+(\S+)/.exec(line);
    if (m?.[1]) out.add(m[1]);
  }
  return out;
}

/** Candidates to self-test, in order, that this FFmpeg build has and that fit the wanted codec. */
export function candidates(listed: Set<string>, codec: Codec | 'auto'): EncoderName[] {
  return ENCODER_ORDER.filter((e) => listed.has(e) && (codec === 'auto' || ENCODER_CODEC[e] === codec));
}

/** Pixel format each encoder takes for 10-bit 4:2:0. */
export function encoderPixFmt(e: EncoderName): string {
  return e === 'libsvtav1' ? 'yuv420p10le' : 'p010le';
}

/** Rate control + quality flags per encoder; bitrate in kbit/s (constrained VBR, max = 1.5 x). */
export function encoderArgs(e: EncoderName, bitrateK: number, fps: number): string[] {
  const b = `${bitrateK}k`;
  const max = `${Math.round(bitrateK * 1.5)}k`;
  const buf = `${bitrateK * 2}k`;
  const gop = String(fps * 2);
  const vbr = ['-b:v', b, '-maxrate', max, '-bufsize', buf, '-g', gop];
  switch (e) {
    case 'hevc_nvenc':
      return [
        '-c:v',
        e,
        '-profile:v',
        'main10',
        '-preset',
        'p7',
        '-tune',
        'hq',
        '-rc',
        'vbr',
        '-multipass',
        'fullres',
        '-spatial-aq',
        '1',
        '-temporal-aq',
        '1',
        '-bf',
        '3',
        ...vbr,
      ];
    case 'av1_nvenc':
      return [
        '-c:v',
        e,
        '-preset',
        'p7',
        '-tune',
        'hq',
        '-rc',
        'vbr',
        '-multipass',
        'fullres',
        '-spatial-aq',
        '1',
        '-temporal-aq',
        '1',
        ...vbr,
      ];
    case 'hevc_amf':
      return ['-c:v', e, '-profile:v', 'main10', '-quality', 'quality', '-rc', 'vbr_peak', ...vbr];
    case 'hevc_qsv':
      return ['-c:v', e, '-profile:v', 'main10', '-preset', 'veryslow', ...vbr];
    case 'hevc_videotoolbox':
      return ['-c:v', e, '-profile:v', 'main10', '-allow_sw', '0', ...vbr];
    case 'libsvtav1':
      // preset 6: the quality/time balance the channel can afford overnight; tune 0 = visual quality.
      // SVT-AV1 >= 4.x rejects -maxrate outside CRF mode ("Max Bitrate only supported with CRF
      // mode"), so the software path is plain VBR at the same target bitrate.
      return [
        '-c:v',
        e,
        '-preset',
        '6',
        '-svtav1-params',
        `tune=0:enable-overlays=1:keyint=${gop}`,
        '-b:v',
        b,
        '-g',
        gop,
      ];
  }
}

/** BT.709 limited-range colour flags + the RGB -> YUV conversion (FFmpeg's scaler, with error diffusion off - dither is ours). */
export function colourArgs(e: EncoderName): string[] {
  return [
    '-vf',
    // setparams tags the frames themselves: FFmpeg 9 takes primaries/transfer from the frames, so
    // the output flags below alone left them "unknown" in the MP4 (found on the PC at Card 19).
    `scale=in_range=full:out_range=tv:out_color_matrix=bt709:flags=accurate_rnd+full_chroma_int,format=${encoderPixFmt(e)},` +
      'setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709',
    '-color_range',
    'tv',
    '-colorspace',
    'bt709',
    '-color_primaries',
    'bt709',
    '-color_trc',
    'bt709',
  ];
}

/** Raw-frame input from the renderer: x2bgr10le = WebGPU rgb10a2unorm read-back, 4 bytes/pixel. */
export function rawInputArgs(width: number, height: number, fps: number): string[] {
  return [
    '-f',
    'rawvideo',
    '-pix_fmt',
    'x2bgr10le',
    '-s',
    `${width}x${height}`,
    '-r',
    String(fps),
    '-i',
    'pipe:0',
  ];
}

export interface EncodeJob {
  encoder: EncoderName;
  width: number;
  height: number;
  fps: number;
  bitrateK: number;
  /** Original song file to mux, or null for video only. */
  audio: string | null;
  /** Total frames - the audio is cut at exactly frames / fps. */
  frames: number;
  out: string;
  /**
   * Short / excerpt (P5): take the audio from `start` seconds (input seek - FFmpeg decodes and
   * drops samples before it, sample-accurate), with fades in and out at the window edges.
   */
  audioWindow?: { start: number; fadeInSec: number; fadeOutSec: number };
}

/**
 * Full FFmpeg argument list. Audio: the ORIGINAL file, re-encoded once to 320k AAC (MP4 carries no
 * FLAC on every player) with sample-accurate alignment: no priming offset applied to video, audio
 * starts at t = 0 (`-af aresample=async=0`, first_pts=0), cut to the video's exact length.
 */
export function encodeArgs(j: EncodeJob): string[] {
  const args = ['-hide_banner', '-loglevel', 'error', '-y', ...rawInputArgs(j.width, j.height, j.fps)];
  if (j.audio) {
    if (j.audioWindow && j.audioWindow.start > 0) args.push('-ss', j.audioWindow.start.toFixed(6));
    args.push('-i', j.audio);
  }
  args.push(...colourArgs(j.encoder), ...encoderArgs(j.encoder, j.bitrateK, j.fps));
  if (j.encoder.startsWith('hevc')) args.push('-tag:v', 'hvc1');
  args.push('-map', '0:v:0');
  if (j.audio) {
    const dur = j.frames / j.fps;
    const w = j.audioWindow;
    const af = ['aresample=first_pts=0'];
    if (w && w.fadeInSec > 0) af.push(`afade=t=in:st=0:d=${w.fadeInSec}`);
    if (w && w.fadeOutSec > 0)
      af.push(`afade=t=out:st=${Math.max(0, dur - w.fadeOutSec).toFixed(6)}:d=${w.fadeOutSec}`);
    args.push('-map', '1:a:0', '-c:a', 'aac', '-b:a', '320k', '-ar', '48000', '-af', af.join(','));
  }
  args.push('-t', (j.frames / j.fps).toFixed(6), '-movflags', '+faststart', j.out);
  return args;
}

/** Self-test: encode a short 10-bit test pattern with the encoder's real flags to null output. */
export function selfTestArgs(e: EncoderName): string[] {
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=1280x720:rate=60:duration=0.5',
    ...colourArgs(e),
    ...encoderArgs(e, 8000, 60),
    '-f',
    'null',
    '-',
  ];
}

/** Decode a song to mono-preserving 48 kHz float32 interleaved stereo (one decode feeds analysis - R19). */
export function decodeArgs(file: string, sampleRate = 48000): string[] {
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    file,
    '-map',
    '0:a:0',
    '-vn',
    '-ac',
    '2',
    '-ar',
    String(sampleRate),
    '-f',
    'f32le',
    'pipe:1',
  ];
}
