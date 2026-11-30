import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyseSong } from '@pulse/engine';
import { compareRecords, toRecord, type GoldenRecord } from './compare';
import { GOLDEN_SONGS } from './songs';

const expectedDir = resolve(__dirname, '..', 'expected');

describe('golden set v0 (R18: no beat moves more than 10 ms)', () => {
  it('has 20 songs', () => expect(GOLDEN_SONGS).toHaveLength(20));
  for (const s of GOLDEN_SONGS) {
    it(s.id, () => {
      const expected = JSON.parse(readFileSync(join(expectedDir, `${s.id}.json`), 'utf8')) as GoldenRecord;
      const r = s.render();
      const actual = toRecord(s.id, analyseSong({ channels: r.samples, sampleRate: r.sampleRate }));
      expect(compareRecords(expected, actual)).toEqual([]);
    });
  }
});

describe('compareRecords', () => {
  const base: GoldenRecord = {
    id: 'x',
    engineVersion: '0',
    bpm: 120,
    key: 'C major',
    beats: [1, 1.5, 2],
    downbeats: [1],
    drops: [],
    sections: [{ start: 0, label: 'A' }],
  };
  it('passes a beat moved 9 ms and fails one moved 11 ms', () => {
    expect(compareRecords(base, { ...base, beats: [1.009, 1.5, 2] })).toEqual([]);
    expect(compareRecords(base, { ...base, beats: [1.011, 1.5, 2] })[0]).toMatch(/beats\[0\] moved 11/);
  });
  it('fails a changed beat count, tempo, key or section labels', () => {
    expect(compareRecords(base, { ...base, beats: [1, 1.5] })).toHaveLength(1);
    expect(compareRecords(base, { ...base, bpm: 121 })).toHaveLength(1);
    expect(compareRecords(base, { ...base, key: 'A minor' })).toHaveLength(1);
    expect(compareRecords(base, { ...base, sections: [{ start: 0, label: 'B' }] })).toHaveLength(1);
  });
});
