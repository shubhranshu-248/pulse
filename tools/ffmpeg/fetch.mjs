#!/usr/bin/env node
// Downloads an LGPL FFmpeg build (separate binary, never linked - ADR-005) into tools/ffmpeg/bin/
// and verifies it against the release's published sha256 checksums. Source: BtbN/FFmpeg-Builds.
// Usage: node tools/ffmpeg/fetch.mjs [--version 9.1]
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  copyFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const version = (() => {
  const i = process.argv.indexOf('--version');
  return i > 0 ? process.argv[i + 1] : '9.1';
})();
const base = 'https://github.com/BtbN/FFmpeg-Builds/releases/latest/download';
const target = { win32: { tag: 'win64', ext: 'zip' }, linux: { tag: 'linux64', ext: 'tar.xz' } }[
  process.platform
];
if (!target) {
  console.error(`No LGPL build source configured for ${process.platform} yet (macOS is handled in P8).`);
  process.exit(1);
}
const asset = `ffmpeg-n${version}-latest-${target.tag}-lgpl-${version}.${target.ext}`;

async function get(url) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

const sums = (await get(`${base}/checksums.sha256`)).toString('utf8');
const line = sums.split('\n').find((l) => l.trim().endsWith(asset));
if (!line) throw new Error(`${asset} is not in checksums.sha256 - try another --version`);
const expected = line.trim().split(/\s+/)[0];

console.info(`Downloading ${asset} …`);
const data = await get(`${base}/${asset}`);
const actual = createHash('sha256').update(data).digest('hex');
if (actual !== expected) throw new Error(`sha256 mismatch: expected ${expected}, got ${actual}`);

const work = mkdtempSync(join(tmpdir(), 'pulse-ffmpeg-'));
const archive = join(work, asset);
writeFileSync(archive, data);
if (target.ext === 'zip')
  execFileSync('tar', ['-xf', archive, '-C', work]); // bsdtar ships with Windows 10+
else execFileSync('tar', ['-xJf', archive, '-C', work]);
const root = readdirSync(work)
  .map((d) => join(work, d))
  .find((p) => statSync(p).isDirectory());
if (!root) throw new Error('archive layout unexpected');

const out = join(here, 'bin');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const f of readdirSync(join(root, 'bin'))) renameSync(join(root, 'bin', f), join(out, f));
for (const f of ['LICENSE.txt', 'LICENSE']) {
  try {
    copyFileSync(join(root, f), join(out, 'FFMPEG-LICENSE.txt'));
    break;
  } catch {
    /* try next */
  }
}
writeFileSync(
  join(out, 'SOURCE.txt'),
  `FFmpeg ${version} LGPL build from BtbN/FFmpeg-Builds\nasset: ${asset}\nsha256: ${actual}\nsource code: https://ffmpeg.org/download.html\n`,
);
rmSync(work, { recursive: true, force: true });
console.info(`FFmpeg ${version} (LGPL) ready in ${out}`);
