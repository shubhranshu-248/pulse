/**
 * Studio main-process side (P4, ADR-005): the FFmpeg helper process. FFmpeg is a separate LGPL
 * binary (never linked); the renderer sends raw x2bgr10le frames over IPC, we pipe them to FFmpeg's
 * stdin with back-pressure, and mux the ORIGINAL song file. One FFmpeg decode feeds the analysis
 * (R19), and the finished file is decoded again for the sync and banding checks.
 */
import { createHash } from 'node:crypto';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { app, dialog, ipcMain } from 'electron';
import {
  candidates,
  concatList,
  concatMuxArgs,
  decodeArgs,
  encodeArgs,
  mixAudioArgs,
  parseQueue,
  thumbnailArgs,
  parseEncoderList,
  selfTestArgs,
  type EncodeJob,
} from '@pulse/studio';
import { safeName } from '../shared/harness';
import type {
  EncoderTest,
  FileInfo,
  LedgerFile,
  PreparedSong,
  StudioFinish,
  SyncCapture,
} from '../shared/studio';

/** FFmpeg binary: $PULSE_FFMPEG, then the repo's fetched LGPL build (tools/ffmpeg/bin), then PATH. */
export function ffmpegPath(): string {
  const env = process.env['PULSE_FFMPEG'];
  if (env && existsSync(env)) return env;
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  for (const base of [app.getAppPath(), process.cwd()]) {
    for (const up of ['../../tools/ffmpeg/bin', '../tools/ffmpeg/bin', 'tools/ffmpeg/bin']) {
      const p = resolve(base, up, exe);
      if (existsSync(p)) return p;
    }
  }
  return exe;
}

function run(args: string[], maxBuffer = 1 << 30): Promise<{ stdout: Buffer; stderr: string; ms: number }> {
  const t0 = performance.now();
  return new Promise((ok, fail) => {
    execFile(
      ffmpegPath(),
      args,
      { encoding: 'buffer', maxBuffer, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) fail(new Error(`${err.message}\n${stderr.toString().slice(-800)}`));
        else ok({ stdout, stderr: stderr.toString(), ms: performance.now() - t0 });
      },
    );
  });
}

let encoderCache: { tests: EncoderTest[]; ffmpeg: string; version: string } | null = null;

/** Encoder self-test (8.5): every candidate this FFmpeg has encodes a 10-bit test pattern. */
export async function selfTest(
  force = false,
): Promise<{ tests: EncoderTest[]; ffmpeg: string; version: string }> {
  if (encoderCache && !force) return encoderCache;
  const ffmpeg = ffmpegPath();
  const version = (await run(['-hide_banner', '-version'])).stdout.toString().split(/\r?\n/)[0] ?? '';
  const listed = parseEncoderList((await run(['-hide_banner', '-encoders'])).stdout.toString());
  const tests: EncoderTest[] = [];
  for (const e of candidates(listed, 'auto')) {
    try {
      const r = await run(selfTestArgs(e));
      tests.push({ encoder: e, ok: true, ms: Math.round(r.ms) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      tests.push({
        encoder: e,
        ok: false,
        ms: 0,
        error: msg.split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 300),
      });
    }
  }
  encoderCache = { tests, ffmpeg, version };
  return encoderCache;
}

export function sha256File(file: string): Promise<string> {
  return new Promise((ok, fail) => {
    const h = createHash('sha256');
    createReadStream(file)
      .on('data', (d) => h.update(d))
      .on('end', () => ok(h.digest('hex')))
      .on('error', fail);
  });
}

/** Decode a song once with FFmpeg to 48 kHz float stereo (the analysis input - R19). */
export async function prepareSong(file: string): Promise<PreparedSong> {
  const sampleRate = 48000;
  const [hash, decoded] = await Promise.all([sha256File(file), run(decodeArgs(file, sampleRate), 2 ** 31)]);
  const f = new Float32Array(
    decoded.stdout.buffer,
    decoded.stdout.byteOffset,
    Math.floor(decoded.stdout.byteLength / 4),
  );
  const frames = Math.floor(f.length / 2);
  const l = new Float32Array(frames);
  const r = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    l[i] = f[2 * i] ?? 0;
    r[i] = f[2 * i + 1] ?? 0;
  }
  return {
    file,
    name: basename(file),
    hash,
    sampleRate,
    durationSec: frames / sampleRate,
    channels: [l, r],
    decodeMs: Math.round(decoded.ms),
  };
}

/** Songs the renderer may open: picked in the dialog or given on the command line. */
const allowedSongs = new Set<string>();
export function allowSong(file: string): void {
  allowedSongs.add(resolve(file));
}
function checkSong(file: string): string {
  const f = resolve(file);
  if (!allowedSongs.has(f)) throw new Error('song was not chosen by the user');
  return f;
}

// ---- Encode session --------------------------------------------------------------------------
let enc: {
  proc: ChildProcessWithoutNullStreams;
  stderr: string;
  job: EncodeJob;
  t0: number;
  failed: Error | null;
} | null = null;
let outDir: string | null = null;
/** Folders the renderer may switch to: the default, --out / the queue folder, dialog picks (P4 review 1). */
const allowedOut = new Set<string>();
export function allowOutDir(dir: string): void {
  allowedOut.add(resolve(dir));
}

export function setOutDir(dir: string): void {
  const d = resolve(dir);
  if (!allowedOut.has(d)) throw new Error('that render folder was not chosen by the user');
  mkdirSync(d, { recursive: true });
  outDir = d;
}

/** Only plain names inside the chosen output folder (no paths from the renderer). */
function outFile(name: string): string {
  const safe = safeName(name);
  if (!outDir || !safe) throw new Error('no output folder or a bad file name');
  return join(outDir, safe);
}

export function beginEncode(job: Omit<EncodeJob, 'out'> & { outName: string }): string {
  if (enc) throw new Error('an encode is already running');
  const out = outFile(job.outName);
  const full: EncodeJob = { ...job, out };
  const proc = spawn(ffmpegPath(), encodeArgs(full), { windowsHide: true });
  const s = { proc, stderr: '', job: full, t0: performance.now(), failed: null as Error | null };
  proc.stderr.on('data', (d: Buffer) => {
    s.stderr = (s.stderr + d.toString()).slice(-4000);
  });
  proc.on('error', (e) => (s.failed = e));
  proc.stdin.on('error', (e) => (s.failed = e));
  proc.on('exit', (code) => {
    if (code !== 0 && code !== null && !s.failed)
      s.failed = new Error(`ffmpeg exited ${code}: ${s.stderr.slice(-600)}`);
  });
  enc = s;
  return out;
}

export async function writeFrame(bytes: Uint8Array): Promise<void> {
  const s = enc;
  if (!s) throw new Error('no encode running');
  if (s.failed) throw s.failed;
  if (!s.proc.stdin.write(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))) {
    await new Promise<void>((ok, fail) => {
      const onDrain = (): void => {
        s.proc.off('exit', onExit);
        ok();
      };
      const onExit = (): void => {
        s.proc.stdin.off('drain', onDrain);
        fail(s.failed ?? new Error('ffmpeg exited'));
      };
      s.proc.stdin.once('drain', onDrain);
      s.proc.once('exit', onExit);
    });
  }
}

export async function finishEncode(): Promise<StudioFinish> {
  const s = enc;
  if (!s) throw new Error('no encode running');
  enc = null;
  const code = await new Promise<number | null>((ok) => {
    if (s.proc.exitCode !== null) ok(s.proc.exitCode);
    else {
      s.proc.once('exit', (c) => ok(c));
      s.proc.stdin.end();
    }
  });
  if (code !== 0 || s.failed) throw s.failed ?? new Error(`ffmpeg exited ${code}: ${s.stderr.slice(-600)}`);
  return {
    file: s.job.out,
    name: basename(s.job.out),
    bytes: statSync(s.job.out).size,
    sha256: await sha256File(s.job.out),
    encodeSec: (performance.now() - s.t0) / 1000,
  };
}

export function abortEncode(): void {
  enc?.proc.kill();
  enc = null;
}

/**
 * Decode an encoded file for the sync check: the muxed audio (mono 48 kHz float) and the mean
 * level of the sync square per frame (16-bit grey, area-averaged to one pixel).
 */
export async function captureSync(
  name: string,
  square: [number, number, number, number],
): Promise<SyncCapture> {
  const file = outFile(name);
  const [x, y, w, h] = square;
  // Measure the inner half of the square (no edge blur from chroma subsampling).
  const ix = x + Math.round(w / 4);
  const iy = y + Math.round(h / 4);
  const audio = await run([
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    file,
    '-map',
    '0:a:0',
    '-ac',
    '1',
    '-ar',
    '48000',
    '-f',
    'f32le',
    'pipe:1',
  ]);
  const video = await run([
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    file,
    '-map',
    '0:v:0',
    '-vf',
    `crop=${Math.round(w / 2)}:${Math.round(h / 2)}:${ix}:${iy},scale=1:1:flags=area,format=gray16le`,
    '-f',
    'rawvideo',
    'pipe:1',
  ]);
  const a = audio.stdout;
  const v = video.stdout;
  const levels: number[] = [];
  for (let i = 0; i + 1 < v.length; i += 2) levels.push(v.readUInt16LE(i) / 65535);
  return {
    samples: new Float32Array(a.buffer.slice(a.byteOffset, a.byteOffset + (a.byteLength & ~3))),
    sampleRate: 48000,
    levels,
  };
}

/**
 * Grab 8-bit grey frames at `times` from an encoded file, converted WITHOUT dithering - the worst
 * case of what a viewer's 8-bit pipeline does to our 10-bit master (O5 banding check).
 */
export async function grabGrey(
  name: string,
  times: number[],
  width: number,
  height: number,
): Promise<Uint8Array[]> {
  const file = outFile(name);
  const out: Uint8Array[] = [];
  for (const t of times) {
    const r = await run([
      '-hide_banner',
      '-loglevel',
      'error',
      '-ss',
      t.toFixed(3),
      '-i',
      file,
      '-frames:v',
      '1',
      '-vf',
      'scale=sws_dither=none:flags=neighbor,format=gray',
      '-f',
      'rawvideo',
      'pipe:1',
    ]);
    if (r.stdout.length >= width * height) out.push(new Uint8Array(r.stdout.subarray(0, width * height)));
  }
  return out;
}

/** The current commit, for the manifest (dev checkouts); 'unknown' in a packaged app. */
export function pulseCommit(): Promise<string> {
  return new Promise((ok) => {
    execFile(
      'git',
      ['rev-parse', '--short', 'HEAD'],
      { cwd: app.getAppPath(), windowsHide: true },
      (err, stdout) => ok(err ? 'unknown' : stdout.toString().trim()),
    );
  });
}

export function writeOut(name: string, data: Uint8Array | string): string {
  const f = outFile(name);
  writeFileSync(f, typeof data === 'string' ? data : Buffer.from(data));
  return f;
}

// ---- P5 production: ledger (read-only), queue, thumbnails, mixes ---------------------------------

/** The licence ledger: --ledger=<file>, else claude-outputs/channel/licence-ledger.json above the repo. */
export function ledgerPath(flagPath: string | undefined): string {
  if (flagPath) return resolve(flagPath);
  for (const base of [app.getAppPath(), process.cwd()])
    for (const up of ['../../../claude-outputs', '../../claude-outputs', '../claude-outputs']) {
      const p = resolve(base, up, 'channel', 'licence-ledger.json');
      if (existsSync(p)) return p;
    }
  return resolve(process.cwd(), 'licence-ledger.json');
}

/** Read-only: the app never writes the ledger (claude-outputs is the source of truth). */
export function readLedger(path: string): LedgerFile {
  try {
    return { path, json: readFileSync(path, 'utf8'), error: null };
  } catch (e) {
    return { path, json: null, error: e instanceof Error ? e.message : String(e) };
  }
}

let queuePath: string | null = null;
/** --batch / --propose: the queue file is fixed at launch; its songs become openable. */
export function useQueue(file: string): void {
  const q = parseQueue(readFileSync(file, 'utf8'));
  queuePath = resolve(file);
  for (const j of q.jobs) {
    if (j.kind === 'song') allowSong(j.song);
    else for (const t of j.tracks) allowSong(t.song);
  }
  allowOutDir(dirname(queuePath));
  setOutDir(dirname(queuePath));
}

async function fileInfo(file: string): Promise<FileInfo> {
  return { name: basename(file), bytes: statSync(file).size, sha256: await sha256File(file) };
}

/** Thumbnail from the master at t (JPEG; YouTube limit 2 MB - retried at lower quality). */
export async function thumbnail(master: string, t: number, outName: string): Promise<FileInfo> {
  const src = outFile(master);
  const out = outFile(outName);
  for (const q of [2, 3, 5]) {
    await run(thumbnailArgs(src, t, out, q));
    if (statSync(out).size < 2_000_000) break;
  }
  return fileInfo(out);
}

export async function mixAudio(songs: string[], crossfadeSec: number, outName: string): Promise<FileInfo> {
  const out = outFile(outName);
  await run(mixAudioArgs(songs.map(checkSong), crossfadeSec, out));
  return fileInfo(out);
}

export async function concatSegments(
  segments: string[],
  audioName: string,
  frames: number,
  fps: number,
  outName: string,
): Promise<StudioFinish> {
  const t0 = performance.now();
  const files = segments.map(outFile);
  for (const f of files) if (!existsSync(f)) throw new Error(`segment missing: ${basename(f)}`);
  const list = outFile(`${safeName(outName) ?? 'mix'}.concat.txt`);
  writeFileSync(list, concatList(files.map((f) => basename(f))));
  const out = outFile(outName);
  await run(concatMuxArgs(list, outFile(audioName), frames, fps, out));
  const info = await fileInfo(out);
  return {
    file: out,
    name: info.name,
    bytes: info.bytes,
    sha256: info.sha256,
    encodeSec: (performance.now() - t0) / 1000,
  };
}

/** IPC for the Studio workspace and the --studio-render / --sync-test harness. */
export function registerStudioIpc(defaultOut: () => string | undefined, ledgerFlag?: string): void {
  const ledger = ledgerPath(ledgerFlag);
  ipcMain.handle('studio:ledger', () => readLedger(ledger));
  ipcMain.handle('studio:queue-read', () => {
    if (!queuePath) throw new Error('no queue (start with --batch or --propose)');
    return readFileSync(queuePath, 'utf8');
  });
  ipcMain.handle('studio:queue-write', (_e, json: string) => {
    if (!queuePath) throw new Error('no queue');
    const q = parseQueue(json); // never write an invalid queue
    writeFileSync(`${queuePath}.tmp`, JSON.stringify(q, null, 1));
    // Write a temp file, then rename over queue.json: a crash never leaves half a queue.
    renameSync(`${queuePath}.tmp`, queuePath);
  });
  ipcMain.handle('studio:read', (_e, name: string) => {
    const f = outFile(name);
    return existsSync(f) ? readFileSync(f, 'utf8') : null;
  });
  ipcMain.handle('studio:exists', async (_e, name: string) => {
    const f = outFile(name);
    return existsSync(f) ? fileInfo(f) : null;
  });
  ipcMain.handle('studio:thumbnail', (_e, master: string, t: number, outName: string) =>
    thumbnail(master, t, outName),
  );
  ipcMain.handle('studio:mix-audio', (_e, songs: string[], xf: number, outName: string) =>
    mixAudio(songs, xf, outName),
  );
  ipcMain.handle(
    'studio:concat',
    (_e, segments: string[], audioName: string, frames: number, fps: number, outName: string) =>
      concatSegments(segments, audioName, frames, fps, outName),
  );
  ipcMain.handle('studio:encoders', (_e, force: boolean) => selfTest(force));
  ipcMain.handle('studio:pick-song', async () => {
    const r = await dialog.showOpenDialog({
      title: 'Choose a song',
      properties: ['openFile'],
      filters: [{ name: 'Audio', extensions: ['wav', 'flac', 'mp3', 'm4a', 'aac', 'ogg', 'opus'] }],
    });
    const f = r.canceled ? null : (r.filePaths[0] ?? null);
    if (f) allowSong(f);
    return f;
  });
  ipcMain.handle('studio:pick-out', async () => {
    const r = await dialog.showOpenDialog({
      title: 'Render folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    const d = r.canceled ? null : (r.filePaths[0] ?? null);
    if (d) allowOutDir(d);
    return d;
  });
  ipcMain.handle('studio:default-out', () => {
    const d = defaultOut() ?? join(app.getPath('videos'), 'PULSE');
    allowOutDir(d);
    return d;
  });
  ipcMain.handle('studio:prepare', (_e, file: string) => prepareSong(checkSong(file)));
  ipcMain.handle('studio:set-out', (_e, dir: string) => {
    setOutDir(dir);
    return outDir;
  });
  ipcMain.handle(
    'studio:begin',
    (
      _e,
      job: Omit<EncodeJob, 'out' | 'audio'> & { outName: string; audioName?: string; audio?: string | null },
    ) => {
      // Audio is either the prepared song (absolute path from prepareSong) or a file we wrote ourselves.
      const audio = job.audioName ? outFile(job.audioName) : job.audio ? checkSong(job.audio) : null;
      if (audio && !existsSync(audio)) throw new Error(`audio not found: ${audio}`);
      return beginEncode({ ...job, audio });
    },
  );
  ipcMain.handle('studio:frame', (_e, bytes: Uint8Array) => writeFrame(bytes));
  ipcMain.handle('studio:finish', () => finishEncode());
  ipcMain.handle('studio:abort', () => abortEncode());
  ipcMain.handle('studio:capture-sync', (_e, name: string, square: [number, number, number, number]) =>
    captureSync(name, square),
  );
  ipcMain.handle('studio:grab-grey', (_e, name: string, times: number[], w: number, h: number) =>
    grabGrey(name, times, w, h),
  );
  ipcMain.handle('studio:write', (_e, name: string, data: Uint8Array | string) => writeOut(name, data));
  ipcMain.handle('studio:commit', () => pulseCommit());
  ipcMain.handle('studio:reveal', (_e, file: string) => {
    if (outDir && dirname(resolve(file)) === outDir)
      void import('electron').then(({ shell }) => shell.showItemInFolder(file));
  });
}
