import { describe, expect, it } from 'vitest';
import {
  type AnalysisLike,
  type LedgerEntry,
  type MixTrack,
  OUTRO_FADE_SEC,
  RAMP_SEC,
  SHORT_MAX_SEC,
  assertExport,
  camelot,
  camelotDistance,
  ccParts,
  chapters,
  checkExport,
  concatList,
  createManifest,
  description,
  diffLedger,
  encodeArgs,
  intensityAt,
  mixAudioArgs,
  mood,
  nextWork,
  orderTracks,
  parseLedger,
  parseQueue,
  planMix,
  platformFor,
  propose,
  retryFailed,
  seamFade,
  setState,
  shortWindow,
  summary,
  thumbnailArgs,
  thumbnailTime,
  timestamp,
} from './index';

// ---- fixtures ------------------------------------------------------------------------------------

const TODAY = new Date('2026-12-02T12:00:00Z');

const entry = (o: Partial<LedgerEntry> = {}): LedgerEntry => ({
  id: 'pix-0001',
  title: 'Night Drive',
  artist: 'Some Artist',
  source: 'Pixabay Music',
  sourceUrl: 'https://pixabay.com/music/night-drive-1/',
  licence: 'Pixabay Content License',
  licenceUrl: 'https://pixabay.com/service/license-summary/',
  attribution: '',
  platforms: { youtube: true, shorts: true, instagram: true },
  monetisable: true,
  evidenceUrl: 'https://pixabay.com/music/night-drive-1/',
  checkedAt: '2026-12-01',
  notes: '',
  ...o,
});

/** A synthetic 4-minute song: quiet intro, build, drop at 96 s, breakdown, peak, outro. */
function song(o: Partial<AnalysisLike> & { drop?: number | null; beatConf?: number } = {}): AnalysisLike {
  const durationSec = o.durationSec ?? 240;
  const frameRate = 93.75;
  const n = Math.floor(durationSec * frameRate);
  const drop = o.drop === undefined ? 96 : o.drop;
  const sections = o.sections ?? [
    { start: 0, end: 32, label: 'A', energy: 0.2 },
    { start: 32, end: 64, label: 'B', energy: 0.4 },
    { start: 64, end: 96, label: 'B', energy: 0.55 },
    { start: 96, end: 128, label: 'C', energy: 0.85 },
    { start: 128, end: 160, label: 'A', energy: 0.35 },
    { start: 160, end: 208, label: 'C', energy: 0.8 },
    { start: 208, end: durationSec, label: 'A', energy: 0.2 },
  ];
  const energy = Array.from({ length: n }, (_, i) => {
    const t = i / frameRate;
    const s = sections.find((x) => t >= x.start && t < x.end) ?? sections[sections.length - 1]!;
    return s.energy;
  });
  const beats = Array.from({ length: Math.floor(durationSec / 0.5) }, (_, i) => i * 0.5);
  return {
    durationSec,
    frameRate,
    bpm: 120,
    bpmConfidence: o.beatConf ?? 0.8,
    beatConfidence: beats.map(() => o.beatConf ?? 0.8),
    beats,
    downbeats: beats.filter((_, i) => i % 4 === 0),
    energy,
    centroid: energy.map(() => 0.5),
    sections,
    drops: drop === null ? [] : [drop],
    ...o,
  };
}
const HASH = 'c0ffee'.padEnd(64, '1');

// ---- ledger --------------------------------------------------------------------------------------

describe('licence ledger (R4, O8)', () => {
  it('allows a complete Pixabay entry on every allowed platform', () => {
    for (const p of ['youtube', 'shorts', 'instagram'] as const)
      expect(checkExport(entry(), p, TODAY).allowed).toBe(true);
  });
  it('blocks an unknown licence', () => {
    for (const l of ['', 'unknown', 'TBD', 'exact licence name'])
      expect(checkExport(entry({ licence: l }), 'youtube', TODAY).blocked).toContain('unknown licence');
  });
  it('blocks the template example entry', () => {
    const c = checkExport(
      entry({ id: 'example-0001', title: 'EXAMPLE - delete this entry' }),
      'youtube',
      TODAY,
    );
    expect(c.allowed).toBe(false);
  });
  it('blocks a platform the entry does not allow', () => {
    const e = entry({ platforms: { youtube: true, shorts: false, instagram: false } });
    expect(checkExport(e, 'youtube', TODAY).allowed).toBe(true);
    expect(checkExport(e, 'shorts', TODAY).allowed).toBe(false);
    expect(checkExport(e, 'instagram', TODAY).blocked.join()).toMatch(/instagram/);
  });
  it('blocks sources outside the four libraries', () => {
    expect(checkExport(entry({ source: 'Spotify' }), 'youtube', TODAY).blocked.join()).toMatch(
      /not an allowed library/,
    );
  });
  it('needs evidence + source URLs and a date', () => {
    const c = checkExport(
      entry({ evidenceUrl: '', sourceUrl: 'http://x', checkedAt: '1 Dec' }),
      'youtube',
      TODAY,
    );
    expect(c.blocked).toHaveLength(3);
  });
  it('NCS needs the exact credit and is never auto-cleared for Instagram', () => {
    const ncs = entry({ source: 'NCS', licence: 'NCS Usage Policy', attribution: '' });
    expect(checkExport(ncs, 'youtube', TODAY).blocked).toContain('attribution text is required');
    const ok = { ...ncs, attribution: 'Song: X - Y [NCS Release]\nMusic provided by NoCopyrightSounds' };
    expect(checkExport(ok, 'youtube', TODAY).allowed).toBe(true);
    expect(checkExport(ok, 'instagram', TODAY).blocked.join()).toMatch(/NCS is not automatically cleared/);
  });
  it('reads Creative Commons licences', () => {
    expect(ccParts('CC BY-NC-SA 4.0')).toMatchObject({ cc: true, by: true, nc: true, sa: true, nd: false });
    expect(ccParts('CC0 1.0').zero).toBe(true);
    expect(ccParts('Pixabay Content License').cc).toBe(false);
  });
  it('CC BY needs a credit; ND and SA are blocked; NC cannot be monetisable', () => {
    const fma = entry({
      source: 'Free Music Archive',
      licence: 'CC BY 4.0',
      attribution: 'X by Y, CC BY 4.0',
    });
    expect(checkExport(fma, 'youtube', TODAY).allowed).toBe(true);
    expect(checkExport({ ...fma, attribution: '' }, 'youtube', TODAY).allowed).toBe(false);
    expect(checkExport({ ...fma, licence: 'CC BY-ND 4.0' }, 'youtube', TODAY).blocked.join()).toMatch(/ND/);
    expect(checkExport({ ...fma, licence: 'CC BY-SA 4.0' }, 'youtube', TODAY).blocked.join()).toMatch(/SA/);
    expect(checkExport({ ...fma, licence: 'CC BY-NC 4.0' }, 'youtube', TODAY).allowed).toBe(false);
    const nc = checkExport({ ...fma, licence: 'CC BY-NC 4.0', monetisable: false }, 'youtube', TODAY);
    expect(nc.allowed).toBe(true);
    expect(nc.warnings).toContain('not monetisable');
  });
  it('warns when the licence was checked over a year ago, blocks a future date', () => {
    expect(checkExport(entry({ checkedAt: '2025-06-01' }), 'youtube', TODAY).warnings.join()).toMatch(
      /check again/,
    );
    expect(checkExport(entry({ checkedAt: '2027-06-01' }), 'youtube', TODAY).allowed).toBe(false);
  });
  it('parses the file, refuses duplicates, assertExport throws for a missing entry', () => {
    const json = JSON.stringify({ schemaVersion: 1, tracks: [entry()] });
    const l = parseLedger(json);
    expect(assertExport(l, 'pix-0001', 'youtube').title).toBe('Night Drive');
    expect(() => assertExport(l, 'nope', 'youtube')).toThrow(/no licence-ledger entry/);
    expect(() => assertExport(l, null, 'youtube')).toThrow(/blocked/);
    expect(() => parseLedger(JSON.stringify({ schemaVersion: 1, tracks: [entry(), entry()] }))).toThrow(
      /duplicate/,
    );
  });
  it('the template ledger in claude-outputs blocks everything', () => {
    const template = {
      schemaVersion: 1,
      tracks: [
        entry({
          id: 'example-0001',
          title: 'EXAMPLE - delete this entry',
          licence: 'exact licence name',
          source: 'NCS | YouTube Audio Library | Pixabay Music | Free Music Archive',
          sourceUrl: 'https://...',
          evidenceUrl: 'https://... (page that shows the licence)',
        }),
      ],
    };
    const l = parseLedger(JSON.stringify(template));
    expect(() => assertExport(l, 'example-0001', 'youtube')).toThrow();
  });
  it('flags every difference between the app copy and the source of truth', () => {
    const a = parseLedger(JSON.stringify({ schemaVersion: 1, tracks: [entry(), entry({ id: 'b' })] }));
    const b = parseLedger(
      JSON.stringify({ schemaVersion: 1, tracks: [entry({ title: 'changed' }), entry({ id: 'c' })] }),
    );
    expect(diffLedger(a, b)).toEqual([
      'pix-0001: differs',
      'b: missing from the copy',
      'c: not in the source of truth',
    ]);
    expect(diffLedger(a, a)).toEqual([]);
  });
  it('maps outputs to platforms', () => {
    expect(platformFor('short')).toBe('shorts');
    expect(platformFor('main')).toBe('youtube');
    expect(platformFor('mix')).toBe('youtube');
  });
});

// ---- art director --------------------------------------------------------------------------------

describe('art director', () => {
  const both = ['COLUMNS', 'DRIFT'] as const;
  it('is deterministic and gives 3 distinct treatments', () => {
    const a = propose(song(), { songHash: HASH, scenes: both });
    expect(propose(song(), { songHash: HASH, scenes: both })).toEqual(a);
    expect(a.map((t) => t.id)).toEqual(['A', 'B', 'C']);
    const keys = new Set(a.map((t) => `${t.scene}/${t.seed}/${t.profile}`));
    expect(keys.size).toBe(3);
    expect(a.every((t) => t.fadeOutSec === OUTRO_FADE_SEC)).toBe(true);
  });
  it('rhythmic songs lead with COLUMNS, sparse songs with DRIFT', () => {
    expect(propose(song(), { songHash: HASH, scenes: both })[0]!.scene).toBe('COLUMNS');
    const amb = song({ beatConf: 0.2, bpmConfidence: 0.2 });
    expect(mood(amb).ambient).toBe(true);
    expect(propose(amb, { songHash: HASH, scenes: both })[0]!.scene).toBe('DRIFT');
  });
  it('only proposes approved scenes, never X-RAY', () => {
    const t = propose(song(), { songHash: HASH, scenes: ['DRIFT'] });
    expect(t.every((x) => x.scene === 'DRIFT')).toBe(true);
    expect(() => propose(song(), { songHash: HASH, scenes: [] })).toThrow();
  });
  it('rotates away from the scene of the last two videos', () => {
    const s = song({ beatConf: 0.6 });
    const t = propose(s, { songHash: HASH, scenes: both, recent: ['COLUMNS', 'COLUMNS'] });
    expect(t[0]!.scene).toBe('DRIFT');
    expect(t[0]!.rationale).toMatch(/variety/);
  });
  it('the drop section is the single maximum; ramps are smooth', () => {
    for (const t of propose(song(), { songHash: HASH, scenes: both })) {
      expect(t.dropAt).toBe(96);
      const dropSpan = t.spans.find((s) => s.start === 96)!;
      for (const s of t.spans) if (s !== dropSpan) expect(s.level).toBeLessThan(dropSpan.level);
      let prev = intensityAt(t.spans, 0);
      for (let x = 0; x < 240; x += 1 / 60) {
        const v = intensityAt(t.spans, x);
        expect(Math.abs(v - prev)).toBeLessThan((0.3 / (RAMP_SEC * 60)) * 2 + 1e-3);
        prev = v;
      }
    }
  });
  it('a song without a drop has no big moment', () => {
    const t = propose(song({ drop: null }), { songHash: HASH, scenes: both });
    expect(t[0]!.dropAt).toBeNull();
    expect(t[0]!.rationale).toMatch(/no drop/);
  });
});

// ---- Short + thumbnail ---------------------------------------------------------------------------

describe('Short window', () => {
  it('puts the drop ~40 % in, on downbeats, <= 58 s', () => {
    const w = shortWindow(song());
    expect(w.reason).toBe('drop');
    expect(w.end - w.start).toBeLessThanOrEqual(SHORT_MAX_SEC);
    expect(w.end - w.start).toBeGreaterThan(40);
    expect(w.start).toBeLessThan(96);
    expect(w.end).toBeGreaterThan(96);
    expect((96 - w.start) / (w.end - w.start)).toBeGreaterThan(0.3);
    expect(w.start % 2).toBe(0); // downbeats every 2 s
  });
  it('falls back to the loudest stretch, and the whole song when short', () => {
    const w = shortWindow(song({ drop: null }));
    expect(w.reason).toBe('loudest');
    expect(w.start).toBeGreaterThanOrEqual(94);
    expect(
      shortWindow(song({ durationSec: 50, sections: [{ start: 0, end: 50, label: 'A', energy: 0.5 }] })),
    ).toEqual({
      start: 0,
      end: 50,
      reason: 'whole',
    });
  });
  it('the window stays inside the song when the drop is near the end', () => {
    const w = shortWindow(song({ drop: 230 }));
    expect(w.end).toBeLessThanOrEqual(240);
    expect(w.start).toBeGreaterThanOrEqual(0);
  });
});

describe('thumbnail', () => {
  it('picks a moment just after the drop, never the edges', () => {
    const t = thumbnailTime(song());
    expect(t).toBeGreaterThanOrEqual(97);
    expect(t).toBeLessThanOrEqual(104);
    const n = thumbnailTime(song({ drop: null }));
    expect(n).toBeGreaterThanOrEqual(24);
    expect(n).toBeLessThanOrEqual(216);
  });
  it('FFmpeg args make a 1280x720 JPEG from the master', () => {
    const a = thumbnailArgs('main.mp4', 98.25, 'thumb.jpg');
    expect(a).toContain('98.250');
    expect(a.join(' ')).toMatch(/scale=1280:720/);
    expect(a[a.length - 1]).toBe('thumb.jpg');
  });
});

// ---- chapters + description ----------------------------------------------------------------------

describe('chapters + description', () => {
  it('follow YouTube rules: 0:00 first, >= 3, each >= 10 s', () => {
    const ch = chapters(song());
    expect(ch[0]).toEqual({ start: 0, title: 'intro' });
    expect(ch.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < ch.length; i++) expect(ch[i]!.start - ch[i - 1]!.start).toBeGreaterThanOrEqual(10);
    expect(ch.map((c) => c.title)).toEqual([
      'intro',
      'groove',
      'build',
      'drop',
      'breakdown',
      'peak',
      'outro',
    ]);
  });
  it('merges short sections; too few chapters -> none', () => {
    const s = song({
      sections: [
        { start: 0, end: 5, label: 'A', energy: 0.2 },
        { start: 5, end: 120, label: 'B', energy: 0.5 },
        { start: 120, end: 126, label: 'C', energy: 0.9 },
        { start: 126, end: 240, label: 'A', energy: 0.2 },
      ],
    });
    const ch = chapters(s);
    expect(ch.length === 0 || ch.length >= 3).toBe(true);
    expect(chapters(song({ sections: [{ start: 0, end: 240, label: 'A', energy: 0.5 }] }))).toEqual([]);
  });
  it('copies the credit verbatim and carries no external link (owner, 3 Dec 2026)', () => {
    const credit = 'Song: Night Drive - Some Artist [NCS Release]\nMusic provided by NoCopyrightSounds';
    const d = description({
      kind: 'main',
      tracks: [{ entry: entry({ source: 'NCS', attribution: credit }) }],
      chapters: chapters(song()),
    });
    expect(d).toContain(credit);
    expect(d).toContain('0:00 intro');
    expect(d).not.toMatch(/https?:\/\//);
    expect(d).toContain('visuals: PULSE');
    expect(d.endsWith('\n')).toBe(true);
    expect(d).not.toMatch(/\n{3,}/);
  });
  it('mix description lists every track with its start', () => {
    const tracks = Array.from({ length: 3 }, (_, i) => ({
      entry: entry({ id: `t${i}`, title: `T${i}` }),
      start: i * 300,
    }));
    const d = description({ kind: 'mix', tracks });
    expect(d).toContain('0:00 Some Artist - T0');
    expect(d).toContain('5:00 Some Artist - T1');
    expect(timestamp(3725)).toBe('1:02:05');
  });
});

// ---- encode window -------------------------------------------------------------------------------

describe('Short audio window', () => {
  it('seeks the audio input and fades both ends', () => {
    const a = encodeArgs({
      encoder: 'hevc_nvenc',
      width: 2160,
      height: 3840,
      fps: 60,
      bitrateK: 60000,
      audio: 'song.flac',
      frames: 3000,
      out: 'short.mp4',
      audioWindow: { start: 72.5, fadeInSec: 0.5, fadeOutSec: 1.5 },
    }).join(' ');
    expect(a).toMatch(/-ss 72\.500000 -i song\.flac/);
    expect(a).toMatch(/afade=t=in:st=0:d=0\.5/);
    expect(a).toMatch(/afade=t=out:st=48\.500000:d=1\.5/);
  });
});

// ---- queue ---------------------------------------------------------------------------------------

describe('queue + resume', () => {
  const q0 = () =>
    parseQueue(
      JSON.stringify({
        schemaVersion: 1,
        jobs: [
          {
            kind: 'song',
            id: 'one',
            song: 'E:/m/1.mp3',
            ledgerId: 'pix-0001',
            choice: { proposal: 'A', scene: 'DRIFT', seed: 4, profile: 'steady' },
            outputs: ['main', 'short', 'thumbnail', 'description'],
            state: {},
          },
          {
            kind: 'song',
            id: 'two',
            song: 'E:/m/2.mp3',
            ledgerId: 'pix-0002',
            choice: null,
            outputs: ['main'],
            state: {},
          },
        ],
      }),
    );
  it('fills defaults (4K60, DRIFT only until COLUMNS is approved)', () => {
    const q = q0();
    expect([q.width, q.height, q.fps, q.supersamples]).toEqual([3840, 2160, 60, 8]);
    expect(q.scenes).toEqual(['DRIFT']);
  });
  it('works main -> thumbnail -> description -> short, skips jobs without a choice', () => {
    let q = q0();
    const order: string[] = [];
    for (let w = nextWork(q); w; w = nextWork(q)) {
      order.push(`${w.job.id}:${w.output}`);
      q = setState(q, w.job.id, w.output, { status: 'done' });
    }
    expect(order).toEqual(['one:main', 'one:thumbnail', 'one:description', 'one:short']);
    expect(summary(q)).toMatchObject({ done: 4, pending: 1 });
  });
  it('resumes a crashed (running) output and survives a JSON round trip', () => {
    let q = setState(q0(), 'one', 'main', { status: 'done', file: 'a.mp4' });
    q = setState(q, 'one', 'thumbnail', { status: 'running' });
    const back = parseQueue(JSON.stringify(q));
    expect(nextWork(back)).toMatchObject({ output: 'thumbnail' });
  });
  it('thumbnail waits for main; failed outputs can be retried', () => {
    let q = setState(q0(), 'one', 'main', { status: 'failed', error: 'x' });
    expect(nextWork(q)?.output).toBe('description');
    q = retryFailed(q);
    expect(nextWork(q)?.output).toBe('main');
  });
  it('refuses bad ids, duplicate ids and mixes outside 10-15 tracks', () => {
    const bad = (jobs: unknown[]) => () => parseQueue(JSON.stringify({ schemaVersion: 1, jobs }));
    expect(
      bad([
        { kind: 'song', id: '../x', song: 'a', ledgerId: 'b', choice: null, outputs: ['main'], state: {} },
      ]),
    ).toThrow();
    const j = { kind: 'song', id: 'x', song: 'a', ledgerId: 'b', choice: null, outputs: ['main'], state: {} };
    expect(bad([j, j])).toThrow(/duplicate/);
    expect(
      bad([
        {
          kind: 'mix',
          id: 'm',
          tracks: [{ song: 'a', ledgerId: 'b' }],
          crossfadeSec: 6,
          scenes: ['DRIFT'],
          state: {},
        },
      ]),
    ).toThrow();
  });
});

// ---- mix -----------------------------------------------------------------------------------------

describe('mix builder', () => {
  const KEYS = ['C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'A#', 'F'];
  const tracks = (n: number): MixTrack[] =>
    Array.from({ length: n }, (_, i) => ({
      ledgerId: `t${String(i).padStart(2, '0')}`,
      song: `E:/m/${i}.mp3`,
      durationSec: 300 + i * 7,
      bpm: 100 + i * 2,
      key: KEYS[(i * 5) % 12]!,
      mode: i % 3 === 0 ? 'minor' : 'major',
      energy: ((i * 37) % 100) / 100,
    }));
  it('knows the Camelot wheel', () => {
    expect(camelot('C', 'major')).toEqual({ n: 8, letter: 'B' });
    expect(camelot('A', 'minor')).toEqual({ n: 8, letter: 'A' });
    expect(camelot('G', 'major').n).toBe(9);
    expect(camelot('F', 'major').n).toBe(7);
    const t = tracks(10);
    expect(
      camelotDistance({ ...t[0]!, key: 'C', mode: 'major' }, { ...t[1]!, key: 'A', mode: 'minor' }),
    ).toBe(1);
  });
  it('needs 10-15 unique tracks', () => {
    expect(() => orderTracks(tracks(9))).toThrow(/10-15/);
    expect(() => orderTracks(tracks(16))).toThrow(/10-15/);
    const t = tracks(10);
    expect(() => orderTracks([...t.slice(0, 9), { ...t[9]!, ledgerId: 't00' }])).toThrow(/repeats/);
  });
  it('orders deterministically, starting from the calmest track, using every track once', () => {
    const o = orderTracks(tracks(12));
    expect(o).toHaveLength(12);
    expect(new Set(o.map((t) => t.ledgerId)).size).toBe(12);
    expect(o[0]!.energy).toBe(Math.min(...tracks(12).map((t) => t.energy)));
    expect(orderTracks([...tracks(12)].reverse())).toEqual(o);
  });
  it('plans contiguous segments that cover every frame, seams inside the crossfades', () => {
    const p = planMix(tracks(12), {
      crossfadeSec: 6,
      fps: 60,
      scenes: ['DRIFT', 'COLUMNS'],
      mixId: 'mix-01',
    });
    expect(p.segments[0]!.frameStart).toBe(0);
    expect(p.segments[p.segments.length - 1]!.frameEnd).toBe(p.frames);
    for (let i = 1; i < p.segments.length; i++) {
      const s = p.segments[i]!;
      expect(s.frameStart).toBe(p.segments[i - 1]!.frameEnd);
      const seam = s.frameStart / 60;
      expect(seam).toBeGreaterThan(s.trackStart);
      expect(seam).toBeLessThan(s.trackStart + 6);
      expect(s.scene).toBe(i % 2 ? 'COLUMNS' : 'DRIFT');
    }
    const sum = tracks(12).reduce((a, t) => a + t.durationSec, 0);
    expect(p.durationSec).toBeCloseTo(sum - 11 * 6, 6);
    expect(p.warnings).toEqual([]);
  });
  it('fades to the base colour exactly at each seam and at the end', () => {
    const p = planMix(tracks(10), { crossfadeSec: 6, fps: 60, scenes: ['DRIFT'], mixId: 'm' });
    const seam = p.segments[3]!.frameStart / 60;
    expect(seamFade(p, seam, 60)).toBe(1);
    expect(seamFade(p, seam + 5, 60)).toBe(0);
    expect(seamFade(p, p.durationSec, 60)).toBe(1);
  });
  it('builds the FFmpeg crossfade chain and a safe concat list', () => {
    const p = planMix(tracks(10), { crossfadeSec: 6, fps: 60, scenes: ['DRIFT'], mixId: 'm' });
    const a = mixAudioArgs(
      p.tracks.map((t) => t.song),
      p.crossfadeSec,
      'mix.flac',
    ).join(' ');
    expect(a.match(/acrossfade=d=6/g)).toHaveLength(9);
    expect(a).toMatch(/\[mix\]/);
    expect(concatList(['seg-00.mp4', "it's.mp4"])).toBe("file 'seg-00.mp4'\nfile 'it'\\''s.mp4'\n");
  });
});

// ---- manifest additions --------------------------------------------------------------------------

describe('manifest (P5 fields)', () => {
  const base = {
    songHash: HASH,
    songFile: 'song.mp3',
    ledgerId: 'pix-0001',
    test: false,
    scene: 'DRIFT',
    seed: 4,
    width: 2160,
    height: 3840,
    fps: 60,
    codec: 'hevc' as const,
    supersamples: 8,
    engineVersion: '0.3.0',
    renderVersion: '0.3.0',
    pulseCommit: 'abc',
  };
  it('stores a Short window + treatment and gives it its own id', () => {
    const m = createManifest({
      ...base,
      kind: 'short',
      window: { start: 72, end: 128, prerollSec: 6 },
      treatment: {
        proposal: 'A',
        profile: 'steady',
        spans: [{ start: 0, end: 240, level: 0.8 }],
        fadeOutSec: 2,
      },
    });
    expect(m.id.startsWith('short-')).toBe(true);
    expect(m.window?.start).toBe(72);
  });
  it('X-RAY can never be a channel render', () => {
    expect(() => createManifest({ ...base, scene: 'XRAY' })).toThrow(/X-RAY/);
    expect(createManifest({ ...base, scene: 'XRAY', test: true, ledgerId: null }).scene).toBe('XRAY');
  });
});
