/**
 * Golden set CLI (R18).
 *   build                    write expected/<id>.json for the 20 synthetic songs
 *   build --local <folder>   analyse every audio file in <folder> -> local/<name>.json
 *   check [--local <folder>] re-analyse and fail if any beat moved > 10 ms
 * Audio never enters the repo: local songs stay in their folder, only beat times are written.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyseSong } from '@pulse/engine';
import { compareRecords, toRecord, type GoldenRecord } from './compare';
import { decodeAudio, ffmpegPath } from './decode';
import { GOLDEN_SONGS } from './songs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const repo = resolve(root, '..', '..');
const AUDIO = new Set(['.wav', '.flac', '.mp3', '.aac', '.ogg', '.m4a', '.opus']);

const [cmd, ...rest] = process.argv.slice(2);
const li = rest.indexOf('--local');
const localDir = li >= 0 ? rest[li + 1] : undefined;

function* entries(): Generator<{ id: string; dir: string; analyse: () => GoldenRecord }> {
  if (localDir) {
    const ff = ffmpegPath(repo);
    for (const f of readdirSync(localDir).sort()) {
      if (!AUDIO.has(extname(f).toLowerCase())) continue;
      const id = basename(f, extname(f))
        .replace(/[^\w.-]+/g, '-')
        .toLowerCase();
      yield {
        id,
        dir: join(root, 'local'),
        analyse: () =>
          toRecord(id, analyseSong({ channels: decodeAudio(join(localDir, f), ff), sampleRate: 44100 })),
      };
    }
    return;
  }
  for (const s of GOLDEN_SONGS) {
    yield {
      id: s.id,
      dir: join(root, 'expected'),
      analyse: () => {
        const r = s.render();
        return toRecord(s.id, analyseSong({ channels: r.samples, sampleRate: r.sampleRate }));
      },
    };
  }
}

let failed = 0;
let count = 0;
for (const e of entries()) {
  count++;
  const t0 = performance.now();
  const rec = e.analyse();
  const ms = Math.round(performance.now() - t0);
  const file = join(e.dir, `${e.id}.json`);
  if (cmd === 'build') {
    mkdirSync(e.dir, { recursive: true });
    writeFileSync(file, `${JSON.stringify(rec, null, 1)}\n`);
    console.info(`wrote ${e.id}  ${rec.bpm} BPM  ${rec.key}  ${rec.beats.length} beats  ${ms} ms`);
  } else if (cmd === 'check') {
    const diff = compareRecords(JSON.parse(readFileSync(file, 'utf8')) as GoldenRecord, rec);
    if (diff.length) failed++;
    console.info(
      `${diff.length ? 'FAIL' : 'ok  '} ${e.id}  ${ms} ms${diff.length ? `\n     ${diff.join('\n     ')}` : ''}`,
    );
  } else {
    console.error('usage: golden build|check [--local <folder>]');
    process.exit(2);
  }
}
if (cmd === 'check') {
  console.info(`GOLDEN ${failed === 0 ? 'PASS' : 'FAIL'}: ${count - failed}/${count} within 10 ms`);
  process.exit(failed === 0 ? 0 : 1);
}
