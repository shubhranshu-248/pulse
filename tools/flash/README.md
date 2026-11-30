# Flash detector (R12, WCAG 2.3.1)

No full-screen (or ~11 %-area) luminance flash more than 3 times per second, no red flashing.
The detector lives in `packages/pulse-render/src/flash.ts`; the desktop scene test runs it on every
rendered frame (whole frame + a 3 x 3 grid, general + red flashes):

```sh
# from apps/desktop after `pnpm --filter @pulse/desktop build`
pnpm exec electron . --scene-test=COLUMNS --tier=ultra --size=1920x1080 --seconds=30 --from=6 --out=<folder>
```

It writes `<scene>-<tier>-flash.json` and exits non-zero when the check fails.
Re-check saved reports (whole-frame series) from the repo root:

```sh
pnpm flash:check <folder>/columns-ultra-flash.json
```
