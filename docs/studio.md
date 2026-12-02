# Studio render + encode (P4)

Frame-exact renders for the Visible Sound channel (CLAUDE.md 8.3, ADR-005, ADR-011). Quality is
fixed and only time varies (P3): the same manifest renders the same frames on every machine (R19).

## Pipeline

```
song file ──FFmpeg decode (48 kHz float, once)──► analysis worker ──► song.analysis.json
     │                                                                   │
     │                     AnalysisBus + FeatureSnapshotter ◄────────────┘
     │                                   │
     │      frame n: N sub-frames over a 180° shutter around t = n / 60
     │      each: scene.update → full post chain (no TAA, Halton jitter)
     │      average (rgba16float) → grain + 10-bit blue-noise dither → rgb10a2unorm
     │                                   │ read-back = x2bgr10le, 4 B/pixel
     ▼                                   ▼
 original audio ──────────────► FFmpeg helper (stdin, back-pressure) → 10-bit HEVC / AV1 MP4
                                          │
                       verify: flashes (every frame), banding (8-bit view), sync (harness)
```

- **One decode (R19):** FFmpeg decodes the song; the analysis never uses a browser decoder (MP3
  decoders differ by platform). The ORIGINAL file is muxed (AAC 320k, 48 kHz, starts at t = 0,
  cut to `frames / fps`).
- **Sub-frames:** default 8 at 4K. Each sub-frame has its own Halton jitter, so the average is both
  motion blur and anti-aliasing; no TAA history means any frame renders on its own.
- **Simulation:** DRIFT advances on 60 Hz ticks (`ticksBetween`), so sub-frames inside a tick do not
  step it (and a 240 Hz Live screen steps once every 4th frame, not 4x too fast).
- **Outro:** the last 2 s fade to the base colour (7.5).
- **Encoders:** self-test at first use: `hevc_nvenc → hevc_amf → hevc_qsv → hevc_videotoolbox →
av1_nvenc → libsvtav1`. HEVC main10 at 120 Mbit/s for 4K60 (AV1 85), BT.709 limited range.
  The LGPL FFmpeg build has no x265, so SVT-AV1 is the software fallback.

## Command line (Card 19)

Run from `apps/desktop` after `pnpm build`. Output goes to `--out`.

```
npx electron . --encoders --out=<folder>
npx electron . --sync-test --size=1920x1080 --out=<folder>          # 10 s click track, +-1 frame
npx electron . --sync-test --size=3840x2160 --out=<folder>
npx electron . --studio-render=<song> --scene=DRIFT --seed=1 --size=3840x2160 --out=<folder>
   [--fps=60] [--codec=auto|hevc|av1] [--supersamples=8] [--seconds=N  (first N s only)]
```

Each prints `PULSE_HARNESS PASS|FAIL ...` and writes into the folder:

| File                              | What                                                                                           |
| --------------------------------- | ---------------------------------------------------------------------------------------------- |
| `<id>-<stamp>.mp4`                | the 10-bit master                                                                              |
| `<id>-<stamp>.manifest.json`      | render manifest (Section 9): song sha256, scene, seed, format, versions, commit, output sha256 |
| `<id>-<stamp>.analysis.json`      | the analysis the render used                                                                   |
| `<id>-<stamp>.report.json`        | render time, encoder, flash, banding (and sync) results                                        |
| `sync-*.mp4`, `sync-clicks-*.wav` | the sync harness render and its click track                                                    |

FFmpeg is found at `$PULSE_FFMPEG`, then `tools/ffmpeg/bin/` (`node tools/ffmpeg/fetch.mjs`), then
`PATH`.

## Checks

- **A/V sync (O3, R18):** clicks are found in the DECODED audio of the MP4 and flashes in the
  decoded video (a small test square, never full screen); each flash must start within ±1 frame.
  Sub-frame accuracy: a partly lit frame is interpolated inside the shutter; a flash that starts in
  the gap between shutters is placed in the gap's middle (±4.2 ms).
- **Banding (O5):** frames at the start, the drop, section middles and the outro are converted to
  8-bit grey WITHOUT dithering (worst case of a viewer's pipeline); 1-level steps between runs
  ≥ 24 px wide are counted per megapixel; > 100 / MP fails. The private YouTube upload (Card 20) is
  the real test.
- **YouTube proxy (O5, Card 20):** `pnpm yt:proxy <master.mp4> --height=1080|2160 --times=...`
  (absolute paths) re-encodes the master the way YouTube delivers it (8-bit 4:2:0 VP9, 10 -> 8 bit
  without dither, ~5 Mbit/s at 1080p60, ~20 Mbit/s at 2160p60; SVT-AV1 if the FFmpeg build has no
  libvpx; `--dither` for swscale's ordered dither as a worst case), then runs the
  banding probe and counts the grey levels of the dark field (pixels < grey 30 farther than 40 px,
  scaled by height, from any brighter pixel): after the re-encode the grain is gone and every
  extra level there is a visible flat step. Target: one level, the base. `--stills=<t>` writes the
  frame normal and stretched (grey 8-30 -> 0-255); `--reuse` probes an existing proxy again.
- **Flashes (R12):** every rendered frame through the WCAG detector.

Test renders are `test: true` with no ledger id and must never be uploaded publicly. From P5 a
non-test manifest needs a ledger id (schema-enforced).
