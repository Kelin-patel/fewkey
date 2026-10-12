# FewKey: hands-free typing with a webcam, trading target count for LLM decoding

**CSE 518 Foundations of Human-Computer Interaction, Fall 2026, Stony Brook University.**

Webcam gaze and head tracking are off by 2–5°, which forces hands-free keyboards to use big keys and long dwell
times. FewKey works from the other side of the problem. It shrinks the keyboard to **3, 5 or 8 large letter-group
keys** and passes the resulting ambiguity to a decoder. The decoder is either a trie-based **n-gram** baseline or a
local **LLM** that picks the most probable word for the ambiguous key sequence, given the sentence so far.

The repository contains:
- the full interactive system;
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

The system, the study harness and the analysis are complete and tested with the mouse, the autopilot and synthetic
data. What remains before data collection (webcam pilot, 1€ and dwell tuning, the IRB check) is listed in
`docs/PROGRESS.md`; `docs/STUDY_PROTOCOL.md` §9 has the pilot checklist.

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
