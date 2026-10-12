# FewKey user study protocol

This is the experimenter's guide for the FewKey within-subjects study (CSE 518, Fall 2026). It covers the design,
counterbalancing, procedure, an instruction script, data handling and the analysis plan. The design follows
`docs/research/methodology-data.md` §6. Defaults live in `web/src/study/protocol.ts` (`DEFAULT_PROTOCOL`).

> Before running real participants, check with the course instructor whether IRB review or an exemption is required
> for a class project at Stony Brook. The consent notes below are a checklist, not legal advice.

---

## 1. Research questions and hypotheses

**RQ.** With a hands-free webcam pointer, where is the sweet spot between target count, which affects pointing
difficulty, and decoder ambiguity, which affects disambiguation cost? Does that sweet spot depend on the input channel?

| # | Hypothesis | Main measures |
|---|---|---|
| H1 | Fewer, larger keys reduce key selection errors and aborted dwells. The effect is largest for gaze, smaller for head, and close to zero for mouse. | key error rate, aborted dwells / char |
| H2 | The LLM decoder raises top-1 word accuracy and lowers Next presses compared with the n-gram decoder. The gain is largest at K=3, where ambiguity is highest. | top-1 rate, Nexts / word, KSPC |
| H3 | Entry rate shows a **Keys × Channel interaction**: gaze is fastest at small K and mouse at large K. The LLM decoder shifts every channel's optimum toward smaller K. | WPM |
| H4 | Workload (RTLX) follows error rate more than key count. | RTLX |

## 2. Design

- **Factors.** All four are within subjects.
  - Channel: mouse, head, gaze.
  - Keys: 3, 5, 8.
  - Decoder: n-gram, LLM. Participants see the decoders only as "A" and "B".
  - Session: 1, 2.
- **Nesting.** Channel is the outermost block, because each channel needs its own calibration. Keys come next, and
  Decoder is innermost, so the two decoder cells of a key count sit next to each other on an identical keyboard.
- **Counterbalancing.** Participant *p* is numbered from 1.
  - Channel order: row (p−1) mod 6 of the Williams square for 3.
  - Key order inside channel block *b*: row (p−1+b) mod 6.
  - Decoder order: AB when (p + key-block index) is even, otherwise BA.
  - Session 2 runs the exact mirror of session 1.
  - With **N = 12**, each channel order is used by 2 participants.
- **Trials.** In every cell and every session there is 1 practice phrase and 2 test phrases. Each channel block also
  starts with 1 warm-up phrase. That gives 57 phrases per session, of which 36 are test phrases, and 72 test phrases
  per participant overall.
- **Phrases.** Use the MacKenzie & Soukoreff (2003) set, lowercased, keeping only phrases whose words are all in the
  50k-word lexicon. Each participant gets a seeded random order with no repeats across sessions.
- **Dwell.** 800 ms for every channel, so only pointing differs between channels. Done needs twice the dwell.
  Freeze any changes made during piloting before the first real participant.

## 3. Apparatus

- **Laptop.** Use the study laptop (15.6", 1920×1080) with the built-in FHD webcam, in Chrome, full screen,
  with display scaling recorded.
- **Windows settings.**
  - Set Chrome to **High performance** under Settings → Display → Graphics.
  - Turn **off** Windows Studio Effects and any auto-framing or eye-contact correction.
- **Lighting.** Even, frontal light on the face. Avoid a bright window behind the participant.
- **Viewing distance.** About 60 cm, entered in the setup screen. Use a chair without wheels if possible, and mark
  the chair position on the floor.
- **Software.** Run `server/` (the LLM decoder and log storage) and `web/` (the app) as described in `README.md`.
  - The gaze channel needs internet, because WebEyeTrack loads MediaPipe wasm from a CDN.
  - The server must report `ready` in the setup screen before you start.

## 4. Procedure

### Before each session (≈5 min)
1. Start the server: `cd server && uv run python -m fewkey_server`. Wait until the log says the model is loaded.
2. Start the app: `cd web && npm run dev`. Open http://localhost:5173 in Chrome.
3. Open **Run study** (the setup screen):
   - Enter the participant ID (e.g. `P07`), the participant number (7) and the session (1 or 2).
   - Run the credit-card size check once per laptop. It is in **Settings**; the Display card of the setup
     screen shows the current value and links there.
   - Enter the viewing distance.
   - Confirm that the server shows the LLM as **ready** and that the camera preview works (**Check camera**).
   - Leave every **experimenter test option** unchecked. Any of them marks the session as a test, which the
     analysis excludes; a "Test mode" note appears under the options when one is on. *Autopilot* starts ticked
     when Settings → Testing → Autopilot is on, so switch that off after demos.

### Session 1 (≈85–95 min)
| Step | Time |
|---|---|
| Welcome, consent, demographics (age range, vision correction, prior eye/head tracking use, typing habits) | 10 min |
| Tutorial: how dwell works, what the keys and controls do, a short free-typing demo with the mouse | 5 min |
| **Block 1** (channel from counterbalancing): calibrate (head or gaze), validate, type the warm-up phrase, then 6 cells × (1 practice + 2 test) with RTLX after each cell | 20–30 min |
| Break | 3–5 min |
| **Block 2**, as above | 20–30 min |
| Break | 3–5 min |
| **Block 3**, as above | 20–30 min |
| Short debrief: preferred channel and key count, and why | 3 min |

### Session 2 (within 1–7 days; ≈75 min)
Same as session 1 in the mirrored order. Skip consent and the tutorial, and add a final preference questionnaire.

### Rules during the study
- **What validation measures.** Validation uses the same feedback as typing.
  - **Head:** the head cursor is visible, so the participant steers it onto each dot. This measures how
    steadily they can hold a target.
  - **Gaze:** no cursor is shown. This measures the raw tracker offset.
- **Calibration quality.** If validation fails (mean error at least 1/3 of the smallest control's side), recalibrate,
  at most twice. If it still fails, accept the result and note it. The validation report is logged either way.
- **Drift.** Every phrase starts with a centred **Start** target. A drift above 1.5° is corrected automatically and logged.
- **Pausing.** Press `Esc` to pause. From there you can resume (`Esc` again), recalibrate, skip the phrase, skip
  the rest of the block, or end the session (the last two ask for confirmation). The app also pauses by itself
  when fullscreen is left, when tracking is lost for more than 2 s, when the pointer source fails, and when a
  Back navigation is blocked.
  - In Chrome, `Esc` reaches the pause menu even in fullscreen. **Holding** `Esc` leaves fullscreen (one pause
    is logged); press `F` to return to fullscreen before resuming.
  - **Any phrase that contains a pause is excluded** from analysis, whatever caused the pause, because paused
    time counts toward the phrase's entry time. After resuming, let the participant finish the phrase; it is
    not repeated.
  - A pause at the **Start** target, before the phrase begins, does not affect any phrase. If a break is needed,
    take it there.
- **Recalibration.** If you recalibrate in the middle of a phrase, that attempt is excluded (Majaranta et al.,
  2009). After the calibration and validation, the app re-runs the same phrase from its Start target. The
  re-run (logged as attempt 2) counts as a normal trial.
- **LLM decoder fallbacks.** If the LLM server fails or takes longer than 2 s, the decoder falls back to n-gram
  ranking, and the trial bar shows a neutral "⚠ n". In an LLM condition, **any phrase with a decoder fallback
  is excluded**, because that condition has effectively become n-gram. N-gram phrases are unaffected.
  - When "⚠" appears, fix the server before continuing. Press `Esc`, check the server console, and confirm that
    http://127.0.0.1:8765/api/health reports `"ready": true`. Restart the server if needed, wait until the
    model is loaded, and then resume.
  - The current phrase is excluded in any case.
- Do not coach the participant during test phrases. Answer questions during practice phrases only.

## 5. Instructions script (read aloud)

> "You'll type short phrases without using your hands. The letters are grouped onto a few large keys. To select a key,
> keep pointing at it until it fills up. For each letter, select the key that contains it. Don't try to find the exact
> letter. After the last letter of a word, a word appears in the middle panel. If it's the word you wanted, select
> **Accept**. If not, select **Next** until it appears, then **Accept**. **Delete** removes the last key. If you're
> between words, Delete brings back the previous word so you can fix it. When the whole phrase is done, hold **Done**.
> Please type as quickly and accurately as you can. Fix mistakes you notice in the current word, but don't worry about
> going back further. There are two word-guessing methods, called A and B. You don't need to do anything differently
> for them."

Channel-specific additions:
- **Head:** "Point with your nose, as if it were a laser pointer. Keep your body still and move only your head."
- **Gaze:** "Just look at the key. Keep your head fairly still and at the same distance. Blinking is fine."
- **Mouse:** "Use the mouse to point, but don't click. Rest on the key until it fills."

## 6. Data and privacy

- **What is logged:** pseudonymous ID, condition, phrases, pointer positions, selections, decoder outputs, TLX
  ratings and calibration accuracy.
- **What is not logged:** no camera images or video are stored or transmitted by FewKey. All face and gaze
  processing happens in the browser.
- **Storage:** logs are written to `data/logs/<ID>/S<session>/` on the study laptop, which is gitignored.
  The browser also keeps a copy of every session in IndexedDB (database `fewkey-logs`), which the **Data** page
  exports as JSON if an upload failed. Exporting does not remove it. After the study, delete that database in
  Chrome DevTools (Application → IndexedDB); clearing all site data would also reset the display calibration.
- **Third-party telemetry:**
  - **MediaPipe tasks-vision sends anonymous usage metrics** (task name, timings, not images) to Google
    (`odml.pa.googleapis.com`), according to its README. Disclose this in the consent form, or block it with
    the DevTools network blocklist during sessions.
  - The gaze channel also loads assets from `cdn.jsdelivr.net` and `storage.googleapis.com`.
- **LLM:** the decoder runs **locally** on the GPU, so typed text never leaves the laptop. FewKey has no cloud
  component; the server listens on 127.0.0.1 only.
- **Consent form checklist:**
  - purpose;
  - procedure and duration (2 sessions of about 90 min);
  - webcam use, with no recording;
  - possible eye or neck fatigue, breaks on request, and the right to stop at any time;
  - pseudonymous data and how it is stored;
  - the telemetry note above;
  - contact details for the researcher and the instructor.

## 7. Exclusions

These rules are decided before data collection. Nothing is deleted: every phrase keeps its row in the
analysis tables, together with the first rule that excludes it. The rules are applied in this order, and
`analysis/` implements them as `EXCLUSION_RULES`.
- Test-mode sessions.
- Practice and warm-up phrases.
- Phrases skipped by the experimenter.
- **Recalibration.** An attempt interrupted by a recalibration is excluded. The app re-runs that phrase after
  the recalibration, and the re-run (`attempt` 2, 3, …) counts as a normal trial.
- Phrases that were never finished (no Done).
- **Pauses.** A phrase is excluded if its trial contains a `pause` event, whatever the reason: experimenter,
  fullscreen exit, tracking lost, source error or blocked navigation. Paused time inflates the entry time S
  in WPM. Pauses at the Start target, before the phrase starts, do not count. The paused time is reported
  for each trial (`pausedMs`).
- **Decoder fallbacks.** In an LLM condition, a phrase is excluded if any decode fell back to n-gram ranking
  (`fallbacks` > 0), because the condition has effectively become n-gram. N-gram phrases are unaffected.
  The experimenter fixes the server before continuing (§4).
- Phrases with more than 30% tracking loss (`trackingLostMs / (1000 · durationS)`).
- Phrases with no text entry (WPM of 0).
- Participants who complete fewer than half of the test cells. Report them separately.

The pause and decoder-fallback rules may be waived only in a separate, labelled robustness analysis
(`fewkey_analysis report --include paused decoder_fallback --out out/robust`). The main analysis applies
every rule.

## 8. Analysis plan (summary)

`analysis/` implements all of these: `uv run python -m fewkey_analysis report --logs ../data/logs --out out/`.

- **Entry rate.** LMM on log WPM ~ Channel × Keys × Decoder + Session, with crossed random intercepts for participant
  and phrase. Run Holm-corrected pairwise contrasts of Keys within Channel × Decoder.
- **Errors.** WER, MSD error rate, key error rate and aborted dwells. Use LMMs on transformed rates, and confirm with
  ART (`analysis/R/art.R`, which needs R).
- **Workload.** RTLX per cell. Analyse with ART, or an LMM as a robustness check.
- **Decoder.** Online top-1, mean rank and latency (p50/p95), plus the offline oracle simulation
  (`npm run simulate` in `web/`).
- **Entry-rate model.** Fit WPM = 12 / (KSPC_eff · (a_c + b_c·ID + T_dwell)) per channel, using measured KSPC and the
  effective target size relative to each participant's tracker precision. Validate with leave-one-participant-out.
  Report the predicted best K per channel (the sweet spot) and compare it with the theoretical curve from
  `fewkey_analysis pointing`.

## 9. Pilot (before participant 1)

Run 2–3 pilot participants, whose data are not analysed.
- **Dwell time:** about 800 ms should feel slightly slow but safe for gaze. Change it only if gaze selection is
  nearly impossible.
- **1€ parameters:** with the head held still, lower `minCutoff` until the jitter is gone. Then move quickly and raise
  `beta` until lag is acceptable (Casiez et al., 2012).
- **Session length:** if a session is over 100 minutes, give RTLX once per block in session 1.
- **Logs:** check that the server receives trial uploads, and that `fewkey_analysis report` runs on the pilot data.

Freeze every setting after the pilot, and record the final values in the report.

### How to run a pilot session

**A. Dry run without a participant (≈15 min, once per laptop and after any code change)**
1. Start the server and the app as in §4, and check that **Settings** has the credit-card calibration and the
   viewing distance.
2. In **Run study**, enter participant ID `TEST01`, number 1, session 1, and tick *mouse for all channels*,
   *autopilot* and *reduced protocol*. Start, and let the autopilot type a block. Try `Esc` (pause, resume), *Skip
   phrase*, and *End session*.
3. Check that the uploads are in `data/logs/TEST01/S1/` (or on the **Data** page), then run
   `cd analysis && uv run python -m fewkey_analysis report --logs ../data/logs --out out/dryrun`. The report must
   show "all fields agree" in the metric cross-check, with every trial excluded as `test mode`.
4. Delete `data/logs/TEST01/` and `analysis/out/dryrun/`.

**B. Webcam check by the experimenter (≈20 min)**
1. Set up the room as in §3 (lighting, chair mark, Windows Studio Effects off, Chrome on the high-performance GPU).
2. On **Channel check**, calibrate and validate **head**, then **gaze**. Note the validation error (°) of each;
   it must be below one third of the smallest control's side, or the study offers recalibration.
3. Use the cursor sandbox to judge jitter and lag. The 1€ parameters are code constants:
   `DEFAULT_HEAD_POINTER_CONFIG.filter` in `web/src/input/headPointer.ts` and `DEFAULT_GAZE_POINTER_CONFIG.filter` in
   `web/src/input/gaze/gazePointer.ts`.
4. In **Free typing**, type a phrase with each channel at K = 3 and K = 8. The free-typing dwell is set per channel
   in Settings; the study's dwell is `DEFAULT_PROTOCOL.dwellMsByChannel` in `web/src/study/protocol.ts`.
5. Type with the LLM decoder while the head or gaze channel runs (they share the GPU with the server). The
   "⚠ LLM unavailable" warning must not appear; if it does, the server is too slow under load (see
   `server/README.md`, "GPU sharing").

**C. Pilot participants (2–3 people, full session 1)**
1. Keep pilot logs apart from the study data, so the real analysis of `data/logs/` never reads them: start the
   server with a log directory outside the repository, e.g.
   `FEWKEY_LOG_DIR=$HOME/fewkey_pilot_logs uv run python -m fewkey_server` (PowerShell:
   `$env:FEWKEY_LOG_DIR="$HOME\fewkey_pilot_logs"; uv run python -m fewkey_server`), and use IDs such as `PILOT1`.
2. Run the full procedure of §4 with no test options, including consent, the instruction script and RTLX.
3. Write down: calibration and validation results, the number of recalibrations and pauses, any "⚠" in the trial
   bar (LLM fallbacks), the time per block and in total, and the participant's comments on dwell time, key size
   and fatigue.
4. Run `uv run python -m fewkey_analysis report --logs $HOME/fewkey_pilot_logs --out out/pilot` in `analysis/`, and
   check the exclusion table and the `paused`, `pausedMs` and `trackingLostMs` columns of `tables/trials.csv`.
5. Change the dwell time, the 1€ parameters or the RTLX schedule (`DEFAULT_PROTOCOL.tlx`, `'cell'` or `'block'`)
   if needed (top of this section), then freeze them, re-run the web tests (`cd web && npx vitest run`), and
   record the final values. Some tests pin the current defaults and will need the new values too. A new dwell
   time also goes into `DWELL_DEFAULTS` in `analysis/fewkey_analysis/design.py`, which the theoretical
   `pointing` model uses (the study analysis reads the dwell from the logs).
