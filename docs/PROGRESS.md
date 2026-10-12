# FewKey: status and remaining work

_Last updated 2026-10-12. Paused in the middle of the live webcam check; see "Resume here" below._

## Status

The software is complete. Everything that can be checked without a participant at a webcam has been checked.

| Part | State |
|---|---|
| Research: 5 reports in `docs/research/` | done |
| Architecture and contracts: `docs/ARCHITECTURE.md` (§12 is the final state), `web/src/core/types.ts` | done |
| Web app: mouse, head and gaze sources, dwell engine, keyboard, n-gram and LLM decoders, free typing, channel check, settings, data page | done |
| Study harness: counterbalanced plan, calibration and validation, Start-target drift correction, trials, RTLX, pause menu and automatic pauses, logging and uploads, test options | done |
| LLM server: packed scoring, log storage, benchmark (SmolLM2-1.7B chosen) | done |
| Offline decoder simulation and ambiguity metrics | done |
| Analysis: log loading, metric cross-check, exclusion rules, LMMs, entry-rate model, pointing model, plots, synthetic data | done |
| End-to-end test: logs, analysis and a live browser run with the mouse (`docs/E2E_TEST_REPORT.md`) | done |
| Release review: clean-clone install, tests and build; docs checked against the code | done |
| Webcam pilot, tuning, IRB check, recruiting, data collection, report | **to do (the user)** |

Test suites on a clean clone: web 646 vitest tests (67 files) plus `npm run typecheck` and `oxlint`; server 81
pytest tests; analysis 59 pytest tests (one is skipped until `npm run ambiguity` has been run).

## Resume here (live webcam check, paused 2026-10-12)

**Git state:**
- `main` is at `ff36b9f`.
- Branch `camera-diagnostics` holds two more commits, not yet merged into `main`:
  - `4503491`: the mouse-validation cursor and the camera test pages;
  - the latest commit: closed-loop head validation, `ValidationReport.cursorShown`, the "Send diagnostics"
    button in Channel check, and docs.
- To merge: `git switch main && git merge --ff-only camera-diagnostics`.

**Restart the servers** in two terminals:

```bash
cd server
uv run python -m fewkey_server
```

```bash
cd web
npm run dev
```

**Use Brave or Chrome at http://localhost:5173**, not an embedded browser panel, which may block the camera.

**Findings so far** (user's laptop, Brave, sitting about 40 cm away; the display setting still assumes 60 cm):
- **Camera:** the default is "FHD Camera" at 30 fps. Brave does not expose the IR camera. An "OBS Virtual Camera"
  also exists. MediaPipe runs on the GPU at about 20 fps with about 9 ms inference.
- **Head, open-loop validation (old behaviour):** accuracy 3.21°, precision 0.92°. It failed the 1.56° threshold.
  This is why validation was changed to closed loop.
- **Head, closed-loop validation:** accuracy 1.35°, precision 1.18°. It passed (threshold 90 px = 1.56°).
  - The calibration fit residual was **248 px RMS**, which is high.
  - Precision is somewhat shaky for the 8-key layout.
- **Gaze (open loop):** accuracy 1.64° (95 px), median 0.94°, precision 0.52°. It just missed the 90 px threshold;
  one or two edge points are off.

**Next steps:**
1. Head: Calibrate, then Validate, then **Send diagnostics** (Channel check → Diagnostics). Read
   `data/logs/DIAG/S0/*_check_head.json` to see the per-dot calibration data and find the cause of the 248 px fit
   residual: dot timing (head arrives after the 700 ms settle?), eye/head mismatch, or the mapping itself.
   Consider a longer head settle time or a calibration with the cursor visible.
2. Gaze: Send diagnostics after a validation, to see which point misses.
3. Free typing with Head and with Gaze (5 keys, LLM): does an 800 ms dwell feel right? Is the cursor shaky
   (lower the 1€ `minCutoff`) or laggy (raise `beta`)?
4. Set the real viewing distance in Settings (the tracker estimated about 40 cm).
5. Merge `camera-diagnostics` into `main` (fast-forward).
6. Delete `data/logs/DIAG/` (diagnostic uploads) before the real study.

## What remains (in order)

1. **Finish the webcam check** (see "Resume here" above), then commit and merge.
2. **IRB.** Ask the course instructor whether a class project at Stony Brook needs IRB review or an exemption.
   Prepare the consent form from STUDY_PROTOCOL §6, including the MediaPipe telemetry note.
3. **Webcam pilot.** Follow the checklist in STUDY_PROTOCOL §9 ("How to run a pilot session"). The items only a
   person at a webcam can check are listed in `docs/E2E_TEST_REPORT.md` §6:
   - head and gaze calibration and validation accuracy, drift correction, real tracking loss and the automatic
     pauses, and recalibration during a trial;
   - GPU sharing between MediaPipe/WebGL and the LLM server (decode latency, no fallbacks);
   - Esc and fullscreen in a normal Chrome window: Esc opens the pause menu, holding Esc leaves fullscreen with
     one pause, and `F` returns to fullscreen.
4. **Tuning.** Adjust the 1€ parameters (`web/src/input/headPointer.ts`, `web/src/input/gaze/gazePointer.ts`) and
   the dwell time (`DEFAULT_PROTOCOL.dwellMsByChannel` in `web/src/study/protocol.ts`, 800 ms now) from the pilot,
   then freeze them and record the values.
5. **Recruiting.** N = 12, so that each of the 6 channel orders is used twice. Each participant does 2 sessions,
   1–7 days apart, of about 90 minutes each.
6. **Data collection** as in STUDY_PROTOCOL §4. Back up `data/logs/` after every session.
7. **Analysis:** `cd analysis && uv run python -m fewkey_analysis report --logs ../data/logs --out out/report`, plus
   the robustness run (`--include paused decoder_fallback --out out/robust`). Optionally confirm with ART in R.
8. **Report writing.** The offline results below, the study results from `out/report/report.md`, and the frozen
   settings.

### Known behaviour, not changed

- **End session during a trial** leaves that trial without `trial_end` or upload. The analysis rebuilds it from
  the session log as not completed. *Skip phrase* and *Skip block* do close the trial.
- **RTLX after a skipped cell.** In the reduced test protocol, a cell whose only trial was skipped still asks for
  RTLX.
- **The condition intro** shows the protocol dwell even when an autopilot dwell is set (test mode only).
- **Development mode only:** free typing logs `trial_start` twice per text (React StrictMode).
- **Experimenter "⚠ n" badge.** The fallback badge in the trial bar has a hover tooltip that names the LLM. With
  the mouse channel a participant could hover it, but only after a fallback, and that trial is excluded anyway.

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
  rescores the top 200 by log P(word, then end of word | context) on a local GPU server, with a cache and prefetch
  of the next key. After 2 s without scores it falls back to the n-gram ranking, and the analysis excludes that
  LLM trial.
- **Server:** FastAPI on 127.0.0.1:8765, with all routes under `/api`; Vite proxies `/api`. Torch 2.14.1 comes from
  the cu130 index. The default model is SmolLM2-1.7B (bf16, format `prime-cap`), chosen by benchmark against
  Qwen3-1.7B-Base and SmolLM2-360M (`server/BENCHMARK.md`).
- **Gaze:** WebEyeTrack 0.0.2 runs in our own module worker with an importScripts shim. The library's Kalman filter
  is disabled and a 1€ filter runs on the main thread. 9-point calibration uses one `adapt()` call. Needs internet
  (MediaPipe wasm comes from a CDN).
- **Head:** MediaPipe tasks-vision 1.0.1, self-hosted. Yaw and pitch come from the transformation matrix. Absolute
  affine mapping, 9-point least-squares calibration, which fails if the head barely moved (eyes-only pointing).
- **Study:**
  - 3 channels × 3 K × 2 decoders × 2 sessions;
  - Williams counterbalancing; session 2 mirrors session 1;
  - per cell, 1 practice + 2 test phrases; RTLX per cell;
  - the exclusion rules are fixed in advance (STUDY_PROTOCOL §7), including trials with a pause and LLM trials
    with a decoder fallback.

## Notes

- `npm audit` flags mathjs and argparse, which come in through webeyetrack and tfjs. They are not exploitable here
  because there is no untrusted input.
- MediaPipe tasks-vision sends usage telemetry to Google. Mention this in the consent form (see STUDY_PROTOCOL.md).

## Offline results

The offline decoder simulation uses oracle keys and the 478 eligible MacKenzie phrases, written to `analysis/out/offline_sim.csv`:

| Layout | n-gram top-1 | LLM top-1 (SmolLM2-1.7B) | WER, oracle history (n-gram → LLM) |
|---|---|---|---|
| ACD-3 | 72.9% | 88.1% | 27.1% → 11.9% |
| ACD-5 | 89.8% | 95.3% | 10.2% → 4.7% |
| ACD-8 | 95.5% | 98.0% | 4.5% → 2.0% |

Server latency is about 36 ms at p95 for 200 candidates on the RTX 5070 Ti. VRAM peaks at 3.7 GB.
