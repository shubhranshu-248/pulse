# eval/ - beat-tracking evaluation (P7)

Python 3.12 + mir_eval, with librosa and madmom as baselines. Not part of the app.

```powershell
py -3.12 -m venv eval\.venv
eval\.venv\Scripts\python -m pip install -r eval\requirements.txt
```
madmom is built from source (needs Cython and a C compiler). If that fails on Windows, run eval in
WSL instead - it uses no GPU, so R22 is not affected.

- `datasets/` - **gitignored audio** (Ballroom, GTZAN beats, our self-annotated set). Ballroom and GTZAN
  audio is research-use only: never committed, never uploaded anywhere.
- `annotations/` - our own tap annotations (text, committed).
- `scripts/` - mir_eval runners (P7).
- `results/` - metric tables that feed the report (Section 12).
