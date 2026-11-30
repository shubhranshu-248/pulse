import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** Find ffmpeg: the repo's fetched LGPL build first, then PATH. */
export function ffmpegPath(repoRoot: string): string {
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const local = join(repoRoot, 'tools', 'ffmpeg', 'bin', exe);
  return existsSync(local) ? local : 'ffmpeg';
}

/** Decode any audio file to mono float32 at 44.1 kHz with FFmpeg (local songs only). */
export function decodeAudio(file: string, ffmpeg: string, sampleRate = 44100): Float32Array {
  const r = spawnSync(
    ffmpeg,
    ['-v', 'error', '-i', file, '-ac', '1', '-ar', String(sampleRate), '-f', 'f32le', '-'],
    {
      maxBuffer: 1 << 30,
    },
  );
  if (r.status !== 0)
    throw new Error(`ffmpeg failed on ${file}: ${r.stderr?.toString() ?? r.error?.message}`);
  const buf = r.stdout;
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4).slice();
}
