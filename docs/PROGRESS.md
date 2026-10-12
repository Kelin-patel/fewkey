# FewKey build: progress and handoff

_Last updated 2026-10-05. To resume, open `C:\Users\KP\Desktop\HCI` and continue from this file._

## Status

| Phase | State |
|---|---|
| Research: 5 reports in `docs/research/` | done |
| Architecture and contracts: `docs/ARCHITECTURE.md`, `web/src/core/types.ts` | done |
| Scaffold: Vite + React + TS (`web/`), uv server (`server/`), git, data in `data/raw/`, gaze/head model assets | done |
| Wave 1: build + review of 5 modules (input 112 tests, dwell+keyboard 151, decoder 80, server 81 pytest, study-core 111); offline LLM simulation done | done |
| **Wave 2**: app shell + TypingSurface (start gate, autopilot), study runner + screens, UI review, E2E browser test; analysis pipeline finish + review | **running** |
| Wave 3: end-to-end verification in the browser (mouse), offline simulation with the LLM, adversarial review, docs | todo |
| User check at the webcam: head and gaze calibration feel, 1€ tuning, dwell time pilot | todo (needs the user) |

## Key decisions (see ARCHITECTURE.md for detail)

- **Layouts:** Gong & Tarasewich alphabetically constrained designs.
  - `acd-3` `abcdefg|hijklmno|pqrstuvwxyz`
  - `acd-5` `abcd|efghij|klmno|pqrs|tuvwxyz`
  - `acd-8` `abcd|efg|hijkl|mn|o|pqrs|tuv|wxyz`
- **Screen:** letters on top (K=3 is 1×3, K=5 is 1×5, K=8 is 4×2), then a non-dwellable text panel, then 4
  constant controls: Delete, Accept, Next, Done (Done needs a 2× dwell).
- **Candidates:** Accept + Next cycling over exact-length matches only (no completions). Delete on an empty word
  un-commits the previous word.
- **Dwell:**
  - lock-on 150 ms, dwell 800 ms (all channels), resume TTL 600 ms, hysteresis about 0.75°, refractory 300 ms;
  - repeat-on-stay, because 18–31% of consecutive letters share a key.
- **Decoders:** the same trie candidates for both. The n-gram is a bigram with stupid backoff. The LLM decoder
  rescores the top-200 by log P(word, then end of word | context) on a local GPU server, with a cache and prefetch
  of the next key.
- **Server:** FastAPI on 127.0.0.1:8765, with all routes under `/api`; Vite proxies `/api`. Torch 2.14.1 comes from
  the cu130 index. The default model is picked by benchmark (SmolLM2-1.7B vs Qwen3-1.7B-Base vs SmolLM2-360M).
- **Gaze:** WebEyeTrack 0.0.2 runs in our own module worker with an importScripts shim. The library's Kalman filter
  is disabled and a 1€ filter runs on the main thread. 9-point calibration uses one `adapt()` call. Needs internet
  (MediaPipe wasm comes from a CDN).
- **Head:** MediaPipe tasks-vision 1.0.1, self-hosted. Yaw and pitch come from the transformation matrix. Absolute
  affine mapping, 9-point least-squares calibration.
- **Study:**
  - 3 channels × 3 K × 2 decoders × 2 sessions;
  - Williams counterbalancing; session 2 mirrors session 1;
  - per cell, 1 practice + 2 test phrases; RTLX per cell.

## Notes

- `npm audit` flags mathjs and argparse, which come in through webeyetrack and tfjs. They are not exploitable here
  because there is no untrusted input.
- MediaPipe tasks-vision sends usage telemetry to Google. Mention this in the consent form (see STUDY_PROTOCOL.md).

## Results so far

The offline decoder simulation uses oracle keys and the 478 eligible MacKenzie phrases, written to `analysis/out/offline_sim.csv`:

| Layout | n-gram top-1 | LLM top-1 (SmolLM2-1.7B) | WER, oracle history (n-gram → LLM) |
|---|---|---|---|
| ACD-3 | 72.9% | 88.1% | 27.1% → 11.9% |
| ACD-5 | 89.8% | 95.3% | 10.2% → 4.7% |
| ACD-8 | 95.5% | 98.0% | 4.5% → 2.0% |

Server latency is about 36 ms at p95 for 200 candidates on the RTX 5070 Ti. VRAM peaks at 3.7 GB.
