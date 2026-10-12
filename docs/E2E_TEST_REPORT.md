# FewKey end-to-end test report

_2026-10-11. Branch `main` at 48ef115 plus the working-tree changes listed in §5. Windows 11, Node 24,
Python 3.14. LLM server `HuggingFaceTB/SmolLM2-1.7B`, CUDA, bf16, format `prime-cap`, on 127.0.0.1:8765._

This report covers four things:
- the uploaded logs of two test-mode sessions (TEST01, from the interrupted earlier E2E run) and one new
  session (TEST02);
- the analysis pipeline on those logs;
- a live pass in the desktop app's browser pane, with the mouse;
- the defects found and fixed.

All test data was deleted afterwards (§7).

## 1. How it was tested

- **Log validator.** A throwaway script (`validate.mts`, run with `npx tsx` from `web/`; not in the repository)
  imports the app's own modules (`trialAnalysis.ts`, `protocol.ts`, `runner/setup.ts`, `logger.ts`, `tlx.ts`,
  `DwellEngine.ts`). It checks every JSON file under `data/logs/` against ARCHITECTURE §9, §10 and §12:
  - the server wrapper `{participantId, session, kind, name, savedAt, payload}`, its file name and directory;
  - `TrialLogPayload` / `SessionLogPayload` keys and types, and the upload `name` (`trialUploadName`);
  - every event against a schema table of required and optional fields per type, including the §12 additions
    (`attempt`, `skip_block`, `sourceKind`, the pause `step`/`phase` fields), with `p` values rounded to 0.1 px
    and no `dwell` event of role `ui`;
  - ordering:
    - `t` is monotonic;
    - each `trial_start` comes immediately after a `drift`;
    - `p`, `dwell`, `key`, `next`, `accept`, `delete`, `decode`, `noop` and `done` occur only inside a trial
      window and never while paused;
    - every pause ends with one of `resume`, `recalibrate`, `skip_trial`, `skip_block` or `session_end`;
    - a skip after the gate is followed by `trial_end`;
  - metrics: `analyzeTrial` is re-run on every trial upload and on every `trial_start…trial_end` slice of the
    session log, and must equal the logged `TrialMetrics` exactly (NaN = null);
  - each upload's events must equal the session log's slice;
  - the plan: `session_start.plan` must equal `generateSessionPlan(id, #, session, eligible, protocolFor(testMode))`,
    and the logged `condition_start` order must follow it. S2 must be the exact mirror of S1, with no phrase
    repeated across sessions. Condition dwell and hysteresis must equal the protocol (or the autopilot dwell)
    and `hysteresisPxFor(display)`.
- **Analysis.** `uv run python -m fewkey_analysis report --logs ../data/logs --out <scratch>`. It was also run
  on a copy of the logs with the test-mode markers removed, so the other exclusion reasons were exercised.
- **Browser.** `preview_start web` in the desktop app's browser pane, driven by real mouse moves (hovers),
  with no autopilot for free typing.
  - The pane was hidden, which stops `requestAnimationFrame`, so rAF was replaced from the console with a 16 ms
    timer. This is not a code change.
  - Hover timing through the tool varies by up to about 1 s. To get exactly one selection per key, the driver
    hovered, polled the in-memory log for the next `dwell select`, and then moved the pointer to the
    non-dwellable text panel.
  - The console was read after each step.

## 2. Log validation

| Session | Files | Events | Trials (start / end) | Control events | Metrics recomputed = logged | Result |
|---|---|---|---|---|---|---|
| TEST01-S1-20261006T014053 (#1, mouse for all, autopilot 400 ms, reduced) | 18 trial + 1 session | 30,426 | 18 / 18 | 2 pause, 1 resume, 1 skip_trial | 36 / 36 | pass |
| TEST01-S1-20261006T020505 (head only, reduced; camera unavailable) | 1 session | 5 | 0 / 0 | 1 pause (channel setup), skip_block (6 trials) | n/a | pass |
| TEST01-S2-20261006T015240 (#1, as S1) | 18 trial + 1 session | 32,151 | 19 / 18 | 1 pause, 1 recalibrate (attempt 1 of trial 1 aborted, attempt 2 uploaded) | 36 / 36 | pass |
| TEST02-S1-20261011T224412 (#2, live run of §4b; protocol dwell 800 ms) | 6 trial + 1 session | 11,913 | 7 / 6 | 3 pause, 1 resume, 1 skip_trial, End session (ended early) | 12 / 12 | pass |

All 46 files passed. The validator ran about 1.34 million checks with no failures.

- **Order.** S1 for participant 1 ran
  `mouse(k3 llm, k3 ngram, k5 ngram, k5 llm, k8 llm, k8 ngram) · head(k5, k8, k3) · gaze(k8, k3, k5)`:
  - channel order is Williams row 0;
  - key orders are rows 0, 1 and 2;
  - the decoder order flips on every key block (BA, AB, BA, …).

  S2 is the exact reverse cell by cell, and the logged order equals the plan in both sessions. TEST02 (#2)
  started head → gaze → mouse, which is Williams row 1.
- **Windows.** No pointer sample or keyboard event falls outside a trial window or inside a pause.
  - Two trial windows close without `trial_end`, both by design: the TEST01-S2 attempt aborted by a
    recalibration, and the TEST02 trial running when End session was chosen.
  - Both are in the session log only. The analysis rebuilds them as not completed.
- **Event coverage.** Every type in the §10 catalogue appears except `calibration`, `validation`, `delete` and
  `noop`.
  - The first two need a camera channel: mouse-for-all logs only `source_info`.
  - The autopilot made no errors, so it never deleted.

  These four are covered by unit tests: `delete` and `noop` in `eventContract.test.ts` and `Composer.test.ts`,
  `calibration` and `validation` in `study/runner/session.test.ts`. Delete and Next were also exercised live in
  free typing (§4a).

## 3. Analysis

On TEST01 (39 files), the analysis used all 39, built 37 trial rows (36 uploads plus 1 aborted attempt rebuilt
from the session log) and found **all metric fields equal** to the logged values in the cross-check.

All 37 rows were excluded as `test mode`, as intended. The underlying flags are right:
- S1 trial 1 is `skipped`;
- the aborted S2 attempt is `recalibrated`;
- the second attempt of that trial is `completed`.

With the test-mode markers removed, the exclusion table reads skipped 1, recalibrated 1, everything else 0, and
35 trials go through the whole pipeline: descriptives, LMMs (converged), entry-rate model and figures. After the
live run, TEST01 + TEST02 (46 files) also parsed fully. The TEST02 trial cut off by End session is rebuilt from the
session log as `completed = False`.

## 4. Live browser checks

| Step | What was done | Result |
|---|---|---|
| a. Free typing, mouse, K=3, LLM, 800 ms | Typed "hello" (top-1 at once), Accept, then "world" (top-1). Next went to "would", Delete removed the last key (sel reset to 0), the key was retyped, then Done. Earlier, holding Delete removed 10 keys by repeat-on-stay | "hello world", 15 selections (KSPC 1.36), 1 Next, 1 Delete; no console errors |
| a. Resting on Done (fix i) | After each Done the pointer was left on Done for 8–10 s | No further Done. The new surface keeps `ctl-done` disabled until the pointer leaves it |
| a. Free typing, mouse, K=8, n-gram | Typed "the" (keys 6, 2, 1), then Done | "the" top-1; no repeated Done; no console errors |
| b. Study, TEST02 #2, session 1, mouse for all + autopilot + reduced | Plan preview (18 trials, head → gaze → mouse). Block 1 run in full: pause and resume with Esc during trial 1; Skip phrase in trial 2; TLX after every cell (the first by real clicks on the scales). Break, block 2 intro, pointer check, condition intro, then End session from the pause menu during trial 7 | 6 trial uploads and 1 session upload reached `data/logs/TEST02/S1`. The summary showed "ended early, 5 of 18, 1 skipped"; no console errors |
| c. Channel check, head and gaze | Start with the camera blocked (the pane blocks capture) | Both show "… could not start: Camera permission was denied. Allow camera access …". The mouse channel then starts and runs; no uncaught errors |

Fullscreen could not be entered in the embedded pane: the request never settles, so the setup's 1.5 s timeout
continued without it, as designed. The Esc keyboard lock (fix ii) is therefore covered by unit tests here, and
§6 lists it for the live check.

## 5. Defects found and fixed

| # | Defect | Fix | Regression tests |
|---|---|---|---|
| 1 | **Free typing (known, i):** the next text's surface mounted under a pointer resting on Done and selected Done again, an empty text with a click, every ~1.75 s. | Already in 48ef115: `TypingSession` disables the key under a resting pointer until a valid sample lies outside it (ARCHITECTURE §12). It is scoped to the typing surface; DwellEngine is unchanged. Verified live (§4a). | Existing: 2 in `typingSession.test.ts`. New: a component-level test in `app/TypingSurface.test.tsx` that remounts the surface with a new key after each Done, as FreeTypingTexts does. All 3 fail with the guard disabled. |
| 2 | **Esc in fullscreen (known, ii):** the browser consumed Esc to leave fullscreen, so the experimenter's Esc reached the pause menu only through the `fullscreen_exit` auto-pause. | `useEscapeKeyLock` in `study/screens/sessionControls.ts`, used by `SessionView` while the session runs:<br>• it calls `navigator.keyboard.lock(['Escape'])` whenever fullscreen is entered;<br>• it calls `unlock()` when fullscreen is left, at the summary and on unmount;<br>• the API is feature-detected, and a refused or throwing lock is ignored;<br>• holding Esc still leaves fullscreen in Chrome, which then triggers the existing `fullscreen_exit` pause. | `sessionControls.test.ts`: feature detection; lock at mount in fullscreen; follow enter/leave; no double lock; release when inactive; never unlock a lock it did not take; rejection and throw ignored; no API. `SessionView.test.tsx`: Esc locked in fullscreen, pause by Esc, unlocked at the summary. |
| 3 | **Found in this pass:** with Esc now reaching the page, holding Esc to leave fullscreen auto-repeats the key. `PauseMenu` acted on the repeats, so the press that opened the menu also resumed it, logging pause → resume → pause (`fullscreen_exit`). | `PauseMenu` swallows auto-repeated Esc without acting. | `SessionView.test.tsx`: three `repeat: true` Esc keydowns after the opening press leave the menu open and log nothing. The test fails without the fix. |

Suites after the changes:
- web: `vitest` 646/646 (67 files), `npm run typecheck` clean, `oxlint src tools` clean;
- analysis: `pytest` 59/59.

The server suite was not run because the server code is unchanged and the server was in use.

Seen in this pass but not changed (by design, or outside this module's paths):
- **End session mid-trial.** It does not close the running trial, so there is no `trial_end` and no trial
  upload. `skip_trial` and `skip_block` do close it. The analysis handles this (rebuilt, not completed). If
  uniform per-trial uploads are wanted, `StudySession.endSession` could close a started trial like `skipBlock`.
- **TLX after a skipped cell.** In the reduced protocol, a cell whose only trial was skipped still asks for TLX.
- **Free typing in dev.** Free typing logs `trial_start` twice per text in development (React StrictMode
  double effect). The log is in memory only, and the metrics are unaffected.
- **Condition intro dwell.** The condition intro shows the protocol dwell (800 ms) even when an autopilot dwell
  is configured. This affects test mode only.
- **Docs.** ARCHITECTURE §12 (the `pause.reason` bullet) said that in fullscreen the browser takes Esc. With
  fix 2 that holds only where the Keyboard Lock API is missing (Firefox, Safari). In Chrome or Edge, Esc opens
  the pause menu, and holding Esc leaves fullscreen. Both ARCHITECTURE §12 and STUDY_PROTOCOL §4 were updated in
  the release review.
- **Vite watcher on Windows.** Three edits to one file within a second left the dev server serving an
  intermediate transform, a `ReferenceError` until the file was touched. This is a development-environment
  issue only. If a hot update looks wrong, touch the file or restart `npm run dev`.

## 6. Still needs a live webcam session with a person

- **Head calibration.** The 9-point fit and its feel: gains, the neutral-pose recentre, and how often points are
  repeated for too few samples.
- **Gaze calibration.** The WebEyeTrack warm-up (first frame 3–4 s), the 9-point `adapt()`, and that the gaze
  channel's CDN assets load on the study network.
- **Validation accuracy.** The 5-point `meanErrDeg`/`meanSdDeg` per channel against the acceptance threshold
  (1/3 of the minimum control side), the retry and override flow, and the `validation` events.
- **Drift correction.** The Start-target offsets for head and gaze, the 1.5° threshold, `applyOffset` taking
  effect, and `drift.applied` in the log.
- **1€ filter tuning.** Head (`minCutoff 0.5, beta 0.1`) and gaze (`0.7, 0.01`): jitter against lag on the keys,
  hysteresis, and the dwell-time pilot (800 ms).
- **Tracking loss.** Real face loss and blinks (`p.v = 0`, `trackingLostMs`), the 2 s `tracking_lost`
  auto-pause, and `source_error` with Recalibrate.
- **Fullscreen in a normal Chrome window.**
  - Start enters fullscreen.
  - Esc opens the pause menu, which needs the Keyboard Lock; the pane cannot test it.
  - Holding Esc leaves fullscreen with exactly one `pause` (`experimenter`) followed by the `fullscreen_exit`
    path.
  - F toggles fullscreen and the lock is re-taken.
  - The viewport in `session_start` is the fullscreen size.
- **Recalibrate during a real head/gaze trial.** A new attempt, and a `calibration`/`validation` pair in the
  log.
- **GPU contention.** MediaPipe (GPU delegate) and WebEyeTrack/TF.js WebGL run alongside SmolLM2-1.7B on the
  same GPU:
  - camera fps and inference ms (`source_info`);
  - decode latency p95 and LLM fallbacks under load;
  - that the 2 s LLM timeout is never hit during a session.
- **Sound and visibility.** Selection sound and feedback at the participant's distance, and the gaze-cursor
  visibility setting.

## 7. Clean-up

- `data/logs/TEST01` and `data/logs/TEST02` were deleted (test data only).
- The test sessions were cleared from the pane's IndexedDB and localStorage.
- The dev server was stopped, and no `web/dist` was left.
- The validator, the analysis output and the logs copy stayed in the session scratch directory, outside the
  repository.
