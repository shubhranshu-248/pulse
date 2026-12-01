# Render core + scenes (P3)

```
FeatureBus --FeatureSnapshotter--> FeatureFrame --scene.update--> scene.encode --> HDR rgba16float
   --> TAA (Live; Halton jitter, YCoCg clamp)  --> bloom (13-tap down / tent up, Karis first mip)
   --> composite: exposure, bloom mix, faint CA, AgX, charcoal base (#0E0F11), 4 % vignette,
       grain, outro fade, blue-noise dither (8 or 10 bit)  --> canvas | rgba16float read-back
```

- `packages/pulse-render`: `RenderCore`, `acquireGpu`, tiers (`TIER_SETTINGS`, `TierGovernor`),
  clocks (`frameTime`, `subframeTimes`, `fixedSteps`), `blueNoise`, `agx`, `readbackHalf`,
  flash detector (`measureFrame`, `flashReport`). ADR-010: raw WebGPU, no three.js in P3.
- `packages/pulse-scenes`: `FeatureSnapshotter` (closed-form envelopes, early Live events wait for
  their time), `ColumnsScene`, `DriftScene`, `createScene`, `accentLinear`.
- Determinism: no wall clock or Math.random in scenes; DRIFT steps at a fixed 60 Hz with seeded
  respawns. Studio (P4) renders frame n at t = n / fps and reads back rgba16float.

## Tiers (Live)

| Tier   | Render scale | DRIFT particles | Bloom levels | TAA |
| ------ | ------------ | --------------- | ------------ | --- |
| ultra  | 1.0          | 1,048,576       | 6            | yes |
| high   | 1.0          | 524,288         | 5            | yes |
| medium | 0.85         | 262,144         | 5            | yes |
| low    | 0.67         | 131,072         | 4            | no  |

## Desktop flags (Card 16)

| Flag                                                                                              | What                                                                                        |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `--scene-test=<COLUMNS\|DRIFT> --tier --size=WxH --fps --seconds --from --stills=s,s --out=<dir>` | frame-exact render of the fixture song, flash report JSON + PNG stills; exit 0 = flash pass |
| `--benchmark=<scene> --size=WxH --out=<dir>`                                                      | p50/p99 per tier + the pick                                                                 |
| `--soak=<scene>:<tier\|auto>:<seconds> --out=<dir> [--xray-file=<song>]`                          | real Live loop on screen; GPU work p50/p99, pacing, tier changes                            |
| GPU validation errors fail every harness run. Live: `1-6` cue, `Space` take, `B` blackout,        |
| `Esc` closes the projector window.                                                                |

## Timing (Card 16 review)

Frame cost = GPU time from `timestamp-query` (`RenderCore.onGpuTime`, `GpuTimer`); the benchmark,
the soak and the Live tier governor use it. GPUs without timestamps fall back to frame pacing.
(`onSubmittedWorkDone` round trips measured queue latency - ~20 ms on the Intel UHD while frames
arrived every 4 ms - and are no longer used for budgets.) The governor judges the p90 of a rolling
2 s window.

## Recording a window on Windows

FFmpeg `gdigrab` records BLACK frames from GPU-composited windows (Electron/WebGPU). Use FFmpeg's
Windows Graphics Capture source (`gfxcapture`, by the PULSE window handle) - window only (R8).
The soak disables Chromium's native window occlusion + background throttling so a covered or idle
window keeps rendering, and fails when coverage < 95 % or any gap > 1 s.
