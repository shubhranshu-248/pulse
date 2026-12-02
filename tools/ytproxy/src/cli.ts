/**
 * YouTube proxy (O5, Card 20): re-encode a master the way YouTube delivers it (8-bit 4:2:0, VP9 at
 * ~5 Mbit/s for 1080p60 / ~20 Mbit/s for 2160p60) with the bundled LGPL FFmpeg, then run the
 * banding probe and the dark-field flat-step count on frames of the result.
 *
 *   pnpm yt:proxy <master.mp4> --height=1080 --times=2,8.37,11.68,17.5 [--out=<folder>]
 *     [--bitrate=5M] [--codec=vp9|av1] [--clip=<from>:<to>] [--stills=11.68] [--margin=40] [--reuse] [--dither]
 *
 * Paths must be absolute (pnpm runs this from tools/ytproxy). Times are in the master's seconds.
 * Output: <out>/<name>-yt<height>.webm|mp4, <name>-yt<height>.json and optional PNG stills.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bandingReport } from '@pulse/studio';
import { darkFieldLevels } from './darkfield';

const here = dirname(fileURLToPath(import.meta.url));

function ffmpegPath(): string {
  const env = process.env.PULSE_FFMPEG;
  if (env && existsSync(env)) return env;
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const local = resolve(here, '../../ffmpeg/bin', exe);
  return existsSync(local) ? local : 'ffmpeg';
}
const FFMPEG = ffmpegPath();

function run(args: string[], capture = false): Promise<Buffer> {
  return new Promise((ok, fail) => {
    const p = spawn(FFMPEG, args, {
      stdio: ['ignore', capture ? 'pipe' : 'ignore', 'inherit'],
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    p.stdout?.on('data', (c: Buffer) => chunks.push(c));
    p.on('error', fail);
    p.on('close', (code) =>
      code === 0 ? ok(Buffer.concat(chunks)) : fail(new Error(`ffmpeg exited ${code}`)),
    );
  });
}

async function hasEncoder(name: string): Promise<boolean> {
  const out = await run(['-hide_banner', '-encoders'], true);
  return new RegExp(`\\s${name}\\s`).test(out.toString());
}

function arg(name: string): string | undefined {
  const a = process.argv.find((x) => x.startsWith(`--${name}=`));
  return a?.slice(name.length + 3);
}

async function main(): Promise<void> {
  const input = process.argv.slice(2).find((a) => !a.startsWith('--'));
  if (!input || !existsSync(input)) throw new Error('usage: yt:proxy <master.mp4> --height=1080 --times=...');
  const height = Number(arg('height') ?? 1080);
  const width = Math.round((height * 16) / 9 / 2) * 2;
  const bitrate = arg('bitrate') ?? (height >= 2160 ? '20M' : height >= 1440 ? '10M' : '5M');
  const times = (arg('times') ?? '2').split(',').map(Number);
  const stills = (arg('stills') ?? '').split(',').filter(Boolean).map(Number);
  const clipArg = arg('clip');
  const [clipFrom, clipTo] = clipArg ? clipArg.split(':').map(Number) : [];
  const from = clipFrom ?? 0;
  const margin = Number(arg('margin') ?? Math.round((40 * height) / 1080));
  const out = arg('out') ?? dirname(input);
  mkdirSync(out, { recursive: true });

  let codec = arg('codec') ?? 'vp9';
  if (codec === 'vp9' && !(await hasEncoder('libvpx-vp9'))) codec = 'av1';
  // 10 -> 8-bit without dither by default: the Card 20 upload showed flat plateaus (base 15), and
  // swscale's default ordered dither turns the base into a 14/15 pattern that YouTube does not show.
  const dither = process.argv.includes('--dither');
  const name = `${basename(input, extname(input))}-yt${height}${dither ? 'd' : ''}`;
  const proxy = join(out, `${name}.${codec === 'vp9' ? 'webm' : 'mp4'}`);
  const kbps = parseFloat(bitrate) * (bitrate.endsWith('M') ? 1000 : 1);
  const enc =
    codec === 'vp9'
      ? ['-c:v', 'libvpx-vp9', '-deadline', 'good', '-cpu-used', '4', '-row-mt', '1', '-tile-columns', '2']
      : ['-c:v', 'libsvtav1', '-preset', '8'];
  const clip = clipArg ? ['-ss', String(clipFrom), '-to', String(clipTo)] : [];
  console.info(`proxy: ${codec} ${width}x${height} ${bitrate}bit/s 8-bit 4:2:0 -> ${proxy}`);
  const t0 = Date.now();
  // --reuse: probe an existing proxy again (new times / stills) without re-encoding.
  if (!(process.argv.includes('--reuse') && existsSync(proxy))) {
    // prettier-ignore
    await run([
      '-hide_banner', '-loglevel', 'error', '-stats', '-y', ...clip, '-i', input,
      '-vf', `scale=${width}:${height}:flags=bicubic${dither ? '' : ':sws_dither=none'},format=yuv420p`,
      ...enc, '-b:v', `${kbps}k`, '-maxrate', `${Math.round(kbps * 1.5)}k`, '-bufsize', `${kbps * 2}k`,
      '-g', '120', '-an', proxy,
    ]);
    console.info(`encoded in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }

  // Same 8-bit grey view as the app's banding check (no dither, full-range grey).
  const grab = async (t: number) => {
    // prettier-ignore
    const buf = await run([
      '-hide_banner', '-loglevel', 'error', '-ss', (t - from).toFixed(3), '-i', proxy, '-frames:v', '1',
      '-vf', 'scale=sws_dither=none:flags=neighbor,format=gray', '-f', 'rawvideo', 'pipe:1',
    ], true);
    return new Uint8Array(buf.subarray(0, width * height));
  };

  const rows = [];
  for (const t of times) {
    const img = await grab(t);
    const b = bandingReport(img, width, height);
    const d = darkFieldLevels(img, width, height, { marginPx: margin });
    rows.push({ t, banding: b, darkField: d });
    const lv = d.levels
      .filter((l) => l.share >= 0.001)
      .map((l) => `${l.grey}:${(l.share * 100).toFixed(1)}%`)
      .join(' ');
    console.info(
      `t=${t.toFixed(2).padStart(7)}  banding ${b.contoursPerMp.toFixed(1).padStart(6)}/MP ${b.pass ? 'pass' : 'FAIL'}` +
        `  dark field ${(d.fieldShare * 100).toFixed(0)}% of frame, ${d.significant} level(s) >= 1%: ${lv}`,
    );
  }

  for (const t of stills) {
    const stem = join(out, `${name}-${t.toFixed(2)}`);
    // prettier-ignore
    await run(['-hide_banner', '-loglevel', 'error', '-y', '-ss', (t - from).toFixed(3), '-i', proxy,
      '-frames:v', '1', `${stem}-normal.png`]);
    const img = await grab(t);
    const st = new Uint8Array(img.length);
    for (let i = 0; i < img.length; i++)
      st[i] = Math.round(Math.min(1, Math.max(0, (img[i]! - 8) / 22)) * 255);
    await new Promise<void>((ok, fail) => {
      // prettier-ignore
      const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray',
        '-s', `${width}x${height}`, '-i', 'pipe:0', '-frames:v', '1', `${stem}-stretch.png`], { windowsHide: true });
      p.on('error', fail);
      p.on('close', (c) => (c === 0 ? ok() : fail(new Error(`ffmpeg exited ${c}`))));
      p.stdin.end(Buffer.from(st));
    });
    console.info(`stills: ${stem}-{normal,stretch}.png (stretch = grey 8-30 -> 0-255)`);
  }

  const report = { input, proxy, codec, width, height, bitrate, marginPx: margin, rows };
  writeFileSync(join(out, `${name}.json`), JSON.stringify(report, null, 2));
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
