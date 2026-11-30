# pulse-engine (P2)

The listening engine (CLAUDE.md 8.1). One frame pipeline, two paths.

```
                    FrameAnalyser (2048 Hann, hop 512, own FFT)
                    flux · kick/snare/hat flux · RMS · centroid · 64 bands · chroma
                          |                                   |
   OFFLINE (Studio)  analyseSong()                    LiveAnalyser  (LIVE)
   pickOnsets (centred median)                        OnsetDetector (causal, +1 frame)
   estimateTempo + tempoCurve                         rolling estimateTempo (8 s, every 0.5 s)
   trackBeats (Ellis DP, local period)                BeatPredictor (PLL) -> nextBeatTime
   downbeatPhase · estimateKey                        running downbeat phase · slow key
   findSections (Foote) · findDrops                   energy-jump drop detector
          |                                                   |
   song.analysis.json (Zod, schemaVersion 1)          events + snapshots on the AudioContext clock
          |                                                   |
   createAnalysisBus (deterministic t = n / fps)      createFeatureBus (Live)
```

Frame n is stamped at n * hop / sampleRate (window centre); onsets and beats add
`ONSET_BIAS_SEC` (6 ms, measured) so they land on the attack.

## Live capture (desktop)

AudioWorklet (`capture.worklet.ts`) downmixes to mono and writes into a SharedArrayBuffer ring
(`RingWriter`) with the context frame of each block. The live worker (`live.worker.ts` ->
`runLiveWorker`) polls every 4 ms, analyses complete hops and posts events. Beats are published
100 ms before they happen (`lookaheadSec`). It never falls more than 0.5 s behind (skips and
reports `skipped`).

## X-RAY flags (Engine workspace)

| Flag                                                               | Meaning                                                           |
| ------------------------------------------------------------------ | ----------------------------------------------------------------- |
| `--workspace=engine`                                               | open the Engine workspace                                         |
| `--xray-file=<song>`                                               | load and play a song on start (offline + live analysis)           |
| `--xray-seek=<s>`                                                  | start that many seconds in                                        |
| `--mute`                                                           | play silently (still analysed)                                    |
| `--xray-report=<file.json>`                                        | write latency / lock / live-vs-offline numbers at capture or quit |
| `--capture=<png> --capture-delay=<ms> --scale=1 --window-size=WxH` | window-only screenshot (R8)                                       |

## Golden set

`tools/golden/` - see its README. `pnpm golden:check` must pass for any analysis change (R18).
