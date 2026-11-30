# PULSE - repo instructions for Claude Code

This repository is the code folder of the PULSE project. On the owner's PC it lives at
`E:\Claude Projects\pulse\pulse`, inside the main project folder. The master rules and the
current build status live one level up and are imported here, so every tool reads the same rules:

@../CLAUDE.md
@../claude-outputs/plans/PROGRESS.md

Key reminders (the master file wins if anything here disagrees):
- Code, configs, tests, scripts and code docs only in this repo; plans, reports and screenshots
  go in `../claude-outputs/` (W2, W3). Never commit `../resources/` or `../claude-outputs/`.
- Run on native Windows, never inside WSL, for anything that needs the GPU (R22). Every GPU test
  logs the adapter name and must show the NVIDIA RTX 4080 Laptop GPU, not Intel UHD.
- TypeScript strict; tests with every feature; small Conventional Commits (R5, R6, R11).
- Sync is sacred: analysis/render/encode changes re-run the sync test + golden set (R18).
- Never commit secrets; never upload copyrighted music; spend nothing without a "yes" (R3, R4, R8).
- Do only the card you were given, then stop with a DONE report (R17).

When this repo is cloned anywhere else (e.g. on GitHub), the two imports above do not exist;
read CLAUDE.md and PROGRESS.md from the PULSE project folder instead.
