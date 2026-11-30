# tools/ffmpeg

`pnpm ffmpeg:fetch` downloads the **LGPL** FFmpeg build for this OS into `tools/ffmpeg/bin/`
(gitignored) and checks its sha256. PULSE runs it as a separate helper process and never links it
(ADR-005); its licence and source link go in the app's About screen.

Notes for P4: LGPL builds include NVENC/AMF/QSV and SVT-AV1 but **not x265** (GPL). The software
fallback for 10-bit output is therefore SVT-AV1; HEVC needs a hardware encoder. macOS builds are
sourced in P8.
