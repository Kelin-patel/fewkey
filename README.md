# FewKey: hands-free typing with a webcam, trading target count for LLM decoding

**CSE 518 Foundations of Human-Computer Interaction, Fall 2026, Stony Brook University.**

Webcam gaze and head tracking are off by 2–5°, which forces hands-free keyboards to use big keys and long dwell
times. FewKey works from the other side of the problem. It shrinks the keyboard to **3, 5 or 8 large letter-group
keys** and passes the resulting ambiguity to a decoder. The decoder is either a trie-based **n-gram** baseline or a
local **LLM** that picks the most probable word for the ambiguous key sequence, given the sentence so far.

The repository contains:
- the full interactive system (head and mouse pointing; webcam gaze is experimental, see Status);
- a within-subjects **study harness**: 3 channels × 3 key counts × 2 decoders × 2 sessions, with Williams
  counterbalancing, logging and NASA-TLX;
- offline decoder simulations;
- a Python analysis pipeline, including an entry-rate model to look for the target-count vs. ambiguity
  "sweet spot".

```
 ┌─────────────── browser (web/) ────────────────┐        ┌──── server/ (Python, GPU) ────┐
 │ pointer source ─► 1€ filter ─► DwellEngine     │  /api  │ FastAPI                        │
 │  mouse | head (MediaPipe) | gaze (WebEyeTrack) │ ─────► │  /api/score  SmolLM2-1.7B     │
 │ letter keys ─► Composer ─► Decoder (n-gram|LLM)│        │  /api/logs   data/logs/…json   │
 │ study runner ─► SessionLogger ─► IndexedDB     │        └────────────────────────────────┘
 └────────────────────────────────────────────────┘
```

## Offline result

Both decoders were replayed with **perfect key presses** over the 478 eligible MacKenzie phrases
(`web/tools/simulate.ts`). The keys use the alphabetically constrained letter groupings (ACD):

| Keys | n-gram top-1 | LLM top-1 | Word error, top-1 commit with oracle history (n-gram → LLM) |
|---|---|---|---|
| 3 | 72.9% | **88.1%** | 27.1% → **11.9%** |
| 5 | 89.8% | **95.3%** | 10.2% → **4.7%** |
| 8 | 95.5% | **98.0%** | 4.5% → **2.0%** |

With 3 keys and the LLM, word error is 11.9%. That matches Kimura (2026), who reported about 12% offline. The user
study measures what happens once real pointing errors and dwell time are added.

## Repository layout

| Path | Contents |
|---|---|
| `web/` | Vite 8 + React 19 + TypeScript app: input sources, dwell engine, keyboard, decoders, study runner, Node tools |
| `server/` | FastAPI server: LLM word scoring on the GPU (`/api/score`) and participant log storage (`/api/logs`) |
| `analysis/` | Python: log loading, metric cross-check, mixed models, entry-rate and pointing models, plots, synthetic data |
| `docs/ARCHITECTURE.md` | Design and module contracts (start here) |
| `docs/STUDY_PROTOCOL.md` | Experimenter guide: design, counterbalancing, procedure, instruction script, privacy, exclusions, analysis plan, pilot checklist |
| `docs/PROGRESS.md` | Build status and what remains to do before and during the study |
| `docs/E2E_TEST_REPORT.md` | End-to-end test of the logs, the analysis and the app in a browser |
| `docs/research/` | Background research behind the design decisions |
| `data/raw/` | Source data (Norvig n-gram counts, MacKenzie & Soukoreff phrases). Gitignored; see Setup |
| `data/logs/` | Participant logs written by the server. Gitignored |

## Code structure

A key press travels through the code in this order:

```
camera frame ─► input/ (HeadSource | GazeSource | MouseSource) ─► 1€ filter ─► PointerSample
PointerSample ─► dwell/DwellEngine ─► key id ─► keyboard/Composer ─► decoder/ (n-gram | LLM) ─► candidates
candidates ─► keyboard/TextPanel (Accept / Next / Delete) ─► committed text ─► study/logger ─► server /api/logs
```

### `web/src/`: the browser app (TypeScript + React)

| Folder | What it does | Key files |
|---|---|---|
| `core/` | Shared types and contracts used by every module; settings; unit conversions (px ↔ cm ↔ degrees of visual angle) | `types.ts` (`PointerSource`, `Decoder`, log payloads), `settings.ts`, `units.ts` |
| `input/` | **Pointing channels.** Each source turns the camera or mouse into a filtered screen point at 60 Hz | `MouseSource.ts`; `HeadSource.ts` + `headPose.ts` (MediaPipe Face Landmarker → yaw/pitch) + `headPointer.ts` (affine map to the screen); `GazeSource.ts`; `oneEuro.ts` (1€ filter); `camera.ts` (one shared webcam stream) |
| `input/gaze/` | WebEyeTrack gaze estimation in a Web Worker, so the UI thread stays smooth | `wet.worker.ts`, `wetCore.ts`, `gazePointer.ts`, `importScriptsShim.ts` |
| `input/calibration/` | 9-point calibration and validation screens (accuracy and precision in degrees) | `CalibrationScreen.tsx`, `ValidationScreen.tsx`, `../calibrationMath.ts` (least-squares fit) |
| `dwell/` | **Dwell selection:** lock-on, 800 ms dwell, a grace period for brief slips, hysteresis, refractory time; the on-screen cursor and the click sounds | `DwellEngine.ts`, `PointerCursor.tsx`, `sounds.ts` |
| `keyboard/` | **The keyboard:** the 3/5/8-key letter-group layouts, key geometry, the composer that turns key presses into a key-code sequence and commits words | `layouts.ts` (ACD groupings), `geometry.ts`, `Composer.ts`, `KeyboardView.tsx`, `TextPanel.tsx` |
| `decoder/` | **Decoders:** turn an ambiguous key sequence into ranked words | `keymap.ts` (letter → key), `trie.ts` (all dictionary words matching a key sequence), `ngram.ts` + `NgramDecoder.ts` (bigram baseline), `LLMDecoder.ts` + `scorerClient.ts` (LLM rescoring through the server, cache, prefetch, n-gram fallback), `createDecoder.ts` |
| `study/` | **Study harness:** counterbalancing, phrase sampling, the session state machine, logging, metrics, NASA-TLX | `protocol.ts` (conditions and trial plan), `latinSquare.ts`, `phrases.ts`, `rng.ts`, `logger.ts`, `metrics.ts` (WPM, CER, WER), `tlx.ts`, `StudyRunner.tsx` |
| `study/runner/` | The session flow: setup → channel calibration → condition intro → trials → TLX → break; pause handling and tracking-loss watchdog | `session.ts`, `flow.ts`, `steps.ts`, `channelSetup.ts`, `watchdog.ts`, `hotkeys.ts` |
| `study/screens/` | React screens for each study step | `SetupScreen.tsx`, `TrialScreen.tsx`, `TlxScreen.tsx`, `PauseMenu.tsx`, `SummaryScreen.tsx` |
| `app/` | App shell: router, home page, free typing, channel check, settings (credit-card display calibration), data export | `App.tsx`, `router.ts`, `TypingSurface.tsx`, `free/`, `check/`, `settings/`, `data/` |
| `dev/` | Developer playground with a fake decoder | `Playground.tsx` |

`web/tools/` holds Node scripts: `build-data.ts` (builds the 50k-word lexicon and the phrase set), `simulate.ts`
(offline decoder replay) and `ambiguity.ts` (layout ambiguity metrics). `web/public/` holds the generated data, the
MediaPipe face model and the WebEyeTrack weights. `web/public/camtest.html` and `web/diag/apptest.html` are camera
diagnostic pages.

Each module has its tests beside it (`*.test.ts`, run with vitest).

### `server/`: the LLM decoder and log server (Python)

| File | What it does |
|---|---|
| `fewkey_server/app.py` | FastAPI routes: `/api/health`, `/api/score` (rank candidate words), `/api/logs` (save and list participant logs) |
| `fewkey_server/scorer.py` | Loads SmolLM2-1.7B on the GPU and scores all candidates in one packed forward pass with a tree attention mask (≈36 ms for 200 candidates) |
| `fewkey_server/formatting.py` | Turns the sentence so far plus a candidate word into model input |
| `fewkey_server/logs.py` | Safe log storage under `data/logs/<participant>/S<session>/` |
| `fewkey_server/config.py`, `interface.py` | Settings (model, device, port) and request/response schemas |
| `bench/` | Latency and accuracy benchmark used to choose the model |

### `analysis/`: the statistics (Python)

| File | What it does |
|---|---|
| `fewkey_analysis/load.py` | Reads the JSON logs into tables and applies the exclusion rules |
| `fewkey_analysis/metrics.py` | Recomputes every per-trial metric from raw events (cross-checks the app) |
| `fewkey_analysis/stats.py` | Linear mixed models with participant and phrase random effects |
| `fewkey_analysis/model.py` | The entry-rate model: typing speed from key size, pointing error and decoder ambiguity |
| `fewkey_analysis/pointing.py` | Theoretical hit-probability model for the target-count "sweet spot" |
| `fewkey_analysis/offline.py`, `design.py` | Offline simulation results and layout ambiguity metrics |
| `fewkey_analysis/plots.py`, `report.py`, `markdown.py` | Figures and the Markdown report |
| `fewkey_analysis/synth.py`, `synth_trial.py` | Synthetic participants for testing the pipeline |

`paper/` holds the course report (`FewKey_report.pdf`) and its source.

## Setup

Requirements:
- Windows, macOS or Linux, with Node 24.15 or newer (or Node 22.22+; vitest 5 and jsdom 30 need one of these),
  Python 3.14 and [uv](https://docs.astral.sh/uv/).
- An NVIDIA GPU is recommended. The server falls back to a small CPU model without one.
- Chrome, with a webcam for the head and gaze channels.

**Source data (`data/raw/`, not committed).** Download these files into `data/raw/`:
- `count_1w.txt` and `count_2w.txt` from <https://norvig.com/ngrams/>;
- `phrases2.txt` from `PhraseSets.zip` at <https://www.yorku.ca/mack/PhraseSets.zip>. Use the copy in the zip
  (MD5 `d6e578936a39acef81a492ba01670030`), not the standalone file, which has a broken line.

The generated `web/public/data/lexicon.json` and `phrases.json` are committed, so the app, the tests and the
analysis run without `data/raw/`. It is needed only to rebuild them (`npm run data`) and for the server benchmark.
The MediaPipe face model and the WebEyeTrack weights are committed under `web/public/`.

```bash
cd web
npm ci            # exact versions from package-lock.json
npm run data      # optional: rebuilds public/data/lexicon.json and phrases.json from data/raw/
```

```bash
cd server
uv sync
```

`uv sync` installs torch 2.14.1 (CUDA 13.0 build), transformers and FastAPI. The first download is about 3 GB.

```bash
cd analysis
uv sync
```

## Running

Use two terminals. First the decoder and log server:

```bash
cd server
uv run python -m fewkey_server
```

The model downloads on first start. After that it is ready in about 15 s and serves 127.0.0.1:8765.

Then the web app:

```bash
cd web
npm run dev
```

`npm run dev` first copies the MediaPipe WASM files from `node_modules` into `public/mediapipe/wasm/`
(`scripts/copy-assets.mjs`, also run before `npm run build`). For a production build use `npm run build`, then
`npm run preview` (port 4173, same `/api` proxy). A bare `npx vite build` skips the copy, and the head channel then
cannot load MediaPipe.

Open <http://localhost:5173> in Chrome. The app has these pages:
- **Settings:** run the credit-card display calibration once per laptop, and set the viewing distance.
- **Free typing:** try any channel × key count × decoder.
- **Channel check:** calibrate and validate head or gaze tracking, and see the live cursor.
- **Run study:** the full counterbalanced protocol. Follow `docs/STUDY_PROTOCOL.md`. For dry runs, the experimenter
  test options offer *mouse for all channels*, *autopilot* (a simulated typist), a *reduced protocol* and a subset of
  channels. Any of them marks the session as a test, and the analysis excludes it.
- **Data:** export locally stored sessions and list the logs saved on the server.

## Tools and analysis

| Command (from `web/`) | Purpose |
|---|---|
| `npm run ambiguity` | Layout ambiguity metrics (DA@k, E[rank], H(W\|T), KSPC), written to `analysis/out/ambiguity.csv` |
| `npm run simulate -- --decoders ngram,llm --layouts all` | Offline oracle-key decoder replay (LLM needs the server), written to `analysis/out/offline_sim*.csv` |
| `npm test` / `npm run typecheck` / `npx oxlint src tools` | Test suite (vitest) / TypeScript checks / lint |

Run these from `analysis/`:

```bash
uv run python -m fewkey_analysis report --logs ../data/logs --out out/report
```

This loads the logs, cross-checks the metrics, applies the exclusions (STUDY_PROTOCOL §7), then runs the LMMs, the
entry-rate model and the plots. `--include paused decoder_fallback` gives the labelled robustness run with those
two exclusions waived. See `analysis/README.md` for every command.

```bash
uv run python -m fewkey_analysis pointing --out out/pointing
```

This runs the theoretical hit-probability "sweet spot" model.

```bash
uv run python -m fewkey_analysis synth --out out/synth_logs --participants 12
```

This writes synthetic logs, so the whole pipeline can be tested before real data exist.

```bash
uv run pytest
```

This runs the Python tests. Run it in `server/` as well as in `analysis/`. The server tests download two tiny test
models (about 10 MB) on the first run; after that `HF_HUB_OFFLINE=1` skips the network check. One analysis test is
skipped until `npm run ambiguity` has written `analysis/out/ambiguity.csv`.

## Status

The system, the study harness and the analysis are complete and tested with the mouse, the autopilot, synthetic
data and a webcam pilot.

- **Head pointing works end to end.** In a one-session pilot by the author (N = 1, so a feasibility check rather
  than a user study), head pointing reached 6.3 WPM over 24 test phrases with error-free final text, 88% of the
  mouse's speed, and 3 keys were its fastest layout (7.4 WPM). Validation accuracy was 1.35°.
- **Eye gaze is experimental.** The WebEyeTrack channel is implemented and passes validation, but it is not yet
  reliable enough for dwell typing, so the pilot skipped the gaze block. Making it usable is the next step.

The course report, with the pilot results, is in `paper/` (`FewKey_report.pdf`). What remains before the full study
(gaze, 1€ and dwell tuning, the IRB check) is listed in `docs/PROGRESS.md`; `docs/STUDY_PROTOCOL.md` §9 has the pilot
checklist.

## Practical notes

- **Webcam quality.** Turn off Windows Studio Effects (auto framing, eye contact) and give Chrome the high-performance
  GPU. Use frontal lighting and sit about 60 cm from the screen.
- **The gaze channel needs internet.** WebEyeTrack 0.0.2 loads MediaPipe's WASM from jsDelivr. The app must be served
  at the domain root.
- **Telemetry and privacy.** MediaPipe tasks-vision sends anonymous usage metrics (timings, not images) to Google;
  disclose this in consent materials. No camera frames are stored or transmitted by FewKey. The LLM runs locally.
- **Dependency audit.** `npm audit` flags mathjs and argparse, which arrive through webeyetrack and tfjs. They do not
  process untrusted input here.

## Credits and licences

| Component | Licence and source |
|---|---|
| WebEyeTrack | MIT; Davalos et al., 2025 |
| MediaPipe tasks-vision | Apache-2.0 |
| SmolLM2 | Apache-2.0; Hugging Face |
| Norvig n-gram counts | Derived from the Google Web Trillion Word Corpus; research use |
| Phrase set | MacKenzie & Soukoreff, 2003 |
| Letter groupings | Gong & Tarasewich, 2005 |
| Dwell design | Informed by OptiKey and Majaranta et al. |
| Related work | Kimura, 2026 (3-Key-Input); Ma et al., CHI 2025; Li et al., KeySense, 2026 |
