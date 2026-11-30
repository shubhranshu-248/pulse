# Golden set (R18)

Any change to analysis, scheduling, rendering or encoding must keep every golden beat within
10 ms. Two halves:

- **Synthetic (CI)** - 20 deterministic songs generated in code (`src/songs.ts`); expected results
  in `expected/`. `pnpm test` runs them on every push (Windows, macOS, Linux).
- **Local (owner's PC)** - real royalty-free songs. The audio never enters the repo; only beat
  times are written to `local/`. Claude Code runs the check before merging engine changes.

```sh
pnpm golden:build                       # rewrite expected/ (only after an intended change + ADR)
pnpm golden:check                       # synthetic set
pnpm golden:build --local "E:\music\golden"   # first time: pin the local set
pnpm golden:check --local "E:\music\golden"   # every engine change
```

Decoding uses `tools/ffmpeg/bin/ffmpeg` if fetched, else `ffmpeg` on PATH.
