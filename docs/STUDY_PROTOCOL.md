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
3. In **Setup**:
   - Enter the participant ID (e.g. `P07`), the participant number (7) and the session (1 or 2).
   - Run the credit-card size check once per laptop.
   - Enter the viewing distance.
   - Confirm that the server shows the LLM as **ready** and that the camera preview works.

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
- **Calibration quality.** If validation fails (mean error at least 1/3 of the smallest control's side), recalibrate,
  at most twice. If it still fails, accept the result and note it. The validation report is logged either way.
- **Drift.** Every phrase starts with a centred **Start** target. A drift above 1.5° is corrected automatically and logged.
- **Pausing.** Press `Esc` to pause. From there you can resume, recalibrate, skip the trial or end the session.
  If you recalibrate in the middle of a phrase, that phrase is excluded from analysis (Majaranta et al., 2009).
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
  The browser keeps a copy in IndexedDB until it is exported.
- **Third-party telemetry:**
  - **MediaPipe tasks-vision sends anonymous usage metrics** (task name, timings, not images) to Google
    (`odml.pa.googleapis.com`), according to its README. Disclose this in the consent form, or block it with
    the DevTools network blocklist during sessions.
  - The gaze channel also loads assets from `cdn.jsdelivr.net` and `storage.googleapis.com`.
- **LLM:** the decoder runs **locally** on the GPU, so typed text never leaves the laptop. The optional cloud
  reranker is disabled by default.
- **Consent form checklist:**
  - purpose;
  - procedure and duration (2 sessions of about 90 min);
  - webcam use, with no recording;
  - possible eye or neck fatigue, breaks on request, and the right to stop at any time;
  - pseudonymous data and how it is stored;
  - the telemetry note above;
  - contact details for the researcher and the instructor.

## 7. Exclusions

These are decided before data collection:
- Practice and warm-up phrases.
- Phrases skipped by the experimenter, or interrupted by recalibration.
- Phrases with more than 30% tracking loss (`trackingLostMs / durationS`).
- Participants who complete fewer than half of the test cells. Report them separately.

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
