<p align="center"><img src="apps/desktop/src/renderer/src/assets/pulse-lockup.svg" alt="PULSE" height="28"></p>

# PULSE - music, made visible

A desktop music visualiser that **understands** music instead of only reacting to its volume.
`pulse-engine` detects onsets, tempo, beats, downbeats, drums, key, energy, sections and drops, and
**predicts the next beat** so visuals land on it, not 50-100 ms after it. One engine, two render paths:

- **PULSE Live** - real time, 60 fps, adaptive quality tiers, stage mode
- **PULSE Studio** - offline, frame-exact 4K60 10-bit renders for the
  [Visible Sound](https://www.youtube.com/@visiblesound.studio) channel

Electron app for Windows, macOS and Linux, built on WebGPU. MIT licence. Status: **P1 - desktop shell**.

## Develop

Needs Node 24 (`.nvmrc`), pnpm via corepack, and a GPU with WebGPU (native OS, not WSL - WSL renders in software).

```powershell
corepack enable
pnpm install
pnpm dev          # desktop app with hot reload
pnpm check        # lint + typecheck + unit tests
pnpm probe        # build, then print the WebGPU adapter report and exit (0 = hardware GPU + isolation OK)
pnpm ffmpeg:fetch # LGPL FFmpeg helper binary into tools/ffmpeg/bin (P4)
```

Flags for the app: `--window-size=1920x1080`, `--workspace=studio|live|engine`, `--probe`, `--probe-out=<file>`.

## Layout

```
packages/  pulse-engine  pulse-render  pulse-scenes  pulse-studio  pulse-live  ui  config
apps/      desktop (Electron: Studio, Live, Engine)   remote (phone remote, P9)
eval/      Python 3.12 evaluation (mir_eval, librosa, madmom)   tools/  docs/  firmware/esp32/
```

Packages are TypeScript source (`exports: ./src/index.ts`); the desktop app bundles them.

## Licence

MIT for the code. Music used on the channel belongs to its artists. FFmpeg is used as a separate LGPL
binary. Inter is under the SIL Open Font Licence.
