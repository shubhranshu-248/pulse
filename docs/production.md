# Studio production (P5)

How channel videos are made: licence ledger -> proposals -> owner picks -> batch render.
Design: `claude-outputs/adr/ADR-013-studio-production.md` (outside this repo). Code:
`packages/pulse-studio` (pure, tested) and `apps/desktop/src/renderer/src/studio/production.ts`.

## 1. Ledger (read-only)

The app reads `claude-outputs/channel/licence-ledger.json` (found above the repo, or `--ledger=<file>`)
and never writes it. Every export is checked first (`checkExport`): unknown licence, a library that
is not NCS / YouTube Audio Library / Pixabay Music / Free Music Archive, a platform flag that is
false, CC ND or SA, CC NC marked monetisable, a missing credit (NCS, CC BY), NCS to Instagram, or a
missing evidence URL / date all **block**. The Studio workspace shows the ledger with a tag per platform.

## 2. queue.json

Put it in an empty render folder (big files land next to it, never in the repo):

```json
{
  "schemaVersion": 1,
  "scenes": ["DRIFT"],
  "recent": [],
  "jobs": [
    {
      "kind": "song",
      "id": "night-drive",
      "song": "E:\\Music\\channel\\night-drive.mp3",
      "ledgerId": "pix-0001",
      "choice": null,
      "outputs": ["main", "short", "thumbnail", "description"],
      "state": {}
    }
  ]
}
```

Defaults: 3840x2160, 60 fps, 8 sub-frames, codec auto (NVENC first). `scenes` = the scenes the
owner approved for the channel (COLUMNS only after its look approval). `recent` = scenes of the
latest videos, newest first (the director rotates for variety).

A mix job: `{ "kind": "mix", "id": "mix-01", "tracks": [{ "song", "ledgerId" } x 10-15],
"crossfadeSec": 6, "scenes": ["DRIFT"], "state": {} }`.

## 3. Propose

```
npx electron . --propose=E:\Renders\pulse-p5\queue.json
```

Per song: `<id>.analysis.json` (cached by song hash), `<id>.proposals.json` (treatments A/B/C:
scene, seed, profile, intensity spans, drop, rationale) and `<id>-<A|B|C>-<1..3>.png` preview
stills at 1080p. The owner picks one; copy its `scene`, `seed`, `profile` into the job's `choice`:
`{ "proposal": "B", "scene": "DRIFT", "seed": 62242, "profile": "steady" }`.

## 4. Batch

```
npx electron . --batch=E:\Renders\pulse-p5\queue.json
```

Order per song: `<id>-main.mp4` (4K60 10-bit) -> `<id>-thumb.jpg` (peak frame from the master,
1280x720) -> `<id>.description.txt` + `<id>.short-description.txt` (credits verbatim, chapters)
-> `<id>-short.mp4` (2160x3840, <= 58 s around the drop). Each render writes
`<id>-<kind>.manifest.json` + `.report.json`. `queue.json` is saved after every output; after a
crash, run the same command again: finished outputs are skipped, a half-done one is redone. A mix
resumes at the last finished track segment. `batch-report.json` sums it up.

Blocked by the ledger -> status `blocked` with the reason; failed (render/verify) -> `failed`.
Retry: set the status back to `pending`.
