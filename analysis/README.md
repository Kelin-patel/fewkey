# FewKey analysis

Python analysis of the FewKey study (Python 3.14, uv). It reads the logs the study app uploads,
recomputes every per-trial metric and checks it against the app, applies the pre-registered
exclusions, fits the mixed models, fits an entry-rate model, predicts the theoretical sweet spot, and
writes a Markdown report with CSV tables and figures. A synthetic-participant generator writes logs in
exactly the server's format, so the whole pipeline can be run and tested before real data exist.

```
cd analysis
uv sync                                         # once
uv run pytest                                   # about 1 minute (one test skips until out/ambiguity.csv exists)

uv run python -m fewkey_analysis synth          # 12 synthetic participants -> out/synth_logs/
uv run python -m fewkey_analysis report --logs out/synth_logs
uv run python -m fewkey_analysis report         # real data: ../data/logs -> out/report.md
uv run python -m fewkey_analysis report --include paused decoder_fallback --out out/robust   # robustness run
uv run python -m fewkey_analysis pointing       # theoretical sweet spot -> out/pointing.md
uv run python -m fewkey_analysis offline        # offline decoder tables -> out/offline.md
```

Every command takes `--help`. `report`, `pointing` and `offline` take `--out` (default `out/`),
`--offline` (`out/offline_sim.csv`), `--ambiguity` (`out/ambiguity.csv`) and `--phrases`
(`../web/public/data/phrases.json`). The two CSVs are written by `npm run simulate` and
`npm run ambiguity` in `web/`. Without them the report still runs: the decoder covariates fall back to
the values recorded in `offline.py`, and the sections that need the files say so.

## Outputs

| Path | Content |
|---|---|
| `out/report.md` | The study report: data inventory, metric cross-check, exclusions, entry rate, errors, selections and decoder, RTLX, speed–accuracy and learning, entry-rate model, theoretical sweet spot, offline decoders |
| `out/pointing.md`, `out/offline.md` | The `pointing` and `offline` commands on their own |
| `out/tables/trials.csv` | One row per trial with every metric, condition, covariate and exclusion flag (input of `R/art.R`) |
| `out/tables/*.csv` | Every table of the report: `descriptives(_by_session)`, `models`, `model_terms`, `keys_contrasts`, `emmeans`, `crosscheck(_mismatches)`, `exclusions`, `participants`, `sessions`, `files`, `tlx(_descriptives)`, `validations`, `entry_model_*`, `sweet_spot`, `pointing_*`, `offline_summary`, `ambiguity_summary`, `learning_power_law` |
| `out/figures/*.png`, `*.svg` | WPM, errors, RTLX, speed–accuracy, learning, model fit, pointing sweet spot, offline top-1 |

`out/` is not committed (`.gitignore`).

## Package layout

| Module | Role |
|---|---|
| `design.py` | Twins of the app: layouts, display units, screen geometry with drawn and hit rects (`geometry.ts`), dwell defaults, the mulberry32 RNG and the counterbalanced session plan (`protocol.ts`), bit-identical |
| `metrics.py` | `compute_trial_metrics`: every `TrialMetrics` field from a trial's events, a line-for-line twin of `trialAnalysis.ts`; `cross_check` against the logged values |
| `load.py` | Log directory → `StudyData` (trials, logged metrics, events, TLX, validations, sessions, file inventory); exclusion flags |
| `stats.py` | Descriptives with 95% CIs; LMMs with crossed random effects; Wald term tests; marginal means; Holm-corrected Keys contrasts |
| `model.py` | Entry-rate model: covariates, mechanistic and linearised fits, leave-one-participant-out CV, sweet-spot table |
| `pointing.py` | Theoretical WPM vs pointing error σ per K and decoder |
| `offline.py` | Readers for `offline_sim.csv` and `ambiguity.csv` |
| `plots.py`, `markdown.py`, `report.py` | Figures, Markdown tables, report assembly |
| `synth.py`, `synth_trial.py` | The synthetic-participant generator |
| `R/art.R` | ART ANOVA and ART-C contrasts (R is not installed on the study laptop; run it elsewhere) |

## Input format and loading rules

The server stores every upload as
`data/logs/<participantId>/S<session>/<YYYYmmdd-HHMMSS-ffffff>[.n]_<kind>[_<name>].json` holding
`{participantId, session, kind, name, savedAt, payload}`; kind `trial` carries a `TrialLogPayload`, kind
`session` a `SessionLogPayload` (`web/src/core/types.ts`; events in ARCHITECTURE §10).

- File and directory names are ignored; the payload's `participantId`, `session` and `trial.index` are
  authoritative. Participant ids are grouped case-insensitively (the most common spelling is shown).
- A trial uploaded more than once is kept once: the upload with the latest `savedAt` (on a tie, the
  highest `.n` collision suffix, which the server wrote last). Session uploads are de-duplicated by
  `sessionId`.
- A trial whose upload is missing is rebuilt from the session log (`trial_start` … `trial_end`).
  A session without a session upload keeps its trials; layout and geometry then come from the
  condition, and σ from the participant's validations in other sessions.
- A bare `SessionLogPayload` (the app's "Export JSON" fallback) is read like a session upload.
- Unreadable or foreign JSON files are listed in `tables/files.csv` and skipped.
- **Test mode**: a session whose `settings.testMode` (or `settings.autopilot`) is set, or a trial payload
  with `testMode: true`, is flagged and excluded. The study runner (`web/src/study/runner/session.ts`)
  writes both in test mode, so test trials are excluded even without their session log.

## Metric cross-check

`metrics.compute_trial_metrics` mirrors `web/src/study/trialAnalysis.ts` exactly, including its window
(events strictly between the first `trial_start` and the next `trial_end`), its typed field access, NaN
for undefined rates (`keyErrorRate` without letter selections; `top1Rate`, `meanRankCorrect` and the
latency percentiles without observations), and sample-and-hold tracking loss that ends at the last
event before `trial_end`. The report recomputes every field and lists any disagreement with the logged
value (NaN equals null). The analysis uses the recomputed values, which exist for every trial.

The twins are pinned to the TypeScript by `tests/golden/ts_golden.json`, produced by running the app's
own modules. The trial cases include hand-written edge cases, 200 randomised event streams with
malformed fields, and synthetic trials. Regenerate it after changing `trialAnalysis.ts`, `protocol.ts`, `rng.ts` or `geometry.ts`:

```
uv run python tests/golden/make_cases.py               # trial event cases -> trial_cases.json
cd ../web && npx tsx ../analysis/tests/golden/ts_golden.ts
```

Two derived measures are added: `repeatSelections` (repeat-on-stay selections) and `reentries`
(re-entries into a target before it is selected; ARCHITECTURE §12).

## Exclusions (STUDY_PROTOCOL §7)

Nothing is dropped silently. The rules are one structure, `load.EXCLUSION_RULES` (reason, what it
tests, whether it can be waived), applied in order by `load.mark_exclusions`. Every trial keeps a row
in `trials.csv` with `exclusionReason` (the first rule that applies), `included`, and
`exclusionFlags` (every rule that applies, `; `-separated). The rules, in order:

1. `test mode`: the session ran in test or autopilot mode;
2. `practice`: practice and warm-up phrases;
3. `skipped`: the experimenter skipped the phrase (`skip_trial` in the trial);
4. `recalibrated`: the attempt was interrupted by a recalibration (a `recalibrate`, or `calibration` /
   `validation`, inside the trial). The runner aborts that attempt without `trial_end` and re-runs
   the same phrase as `trial_start.attempt` 2 (3, …). The interrupted attempt is kept as a row of its
   own (`source` = `aborted attempt`, `trial_id` suffix `|a<attempt>`); the re-run is an ordinary
   trial and **counts** (`attempt` ≥ 2 in `trials.csv`). Without a logged `attempt` (older logs) the
   number comes from the order of the trial's starts in the session log;
5. `incomplete`: no `done` event (the trial was never finished);
6. `paused`: the trial's window (`trial_start` … `trial_end`) contains a `pause` event, whatever its
   reason (experimenter, fullscreen exit, tracking lost, source error, blocked navigation). Paused
   time is not removed from the metrics, so it inflates S in WPM. A pause at the Start target comes
   before `trial_start` and does not count. `pauses`, `pauseReasons` and `pausedMs` (the summed
   intervals from each `pause` to its `resume`, `recalibrate`, `skip_trial`, `skip_block` or
   `session_end`; NaN when a pause has no end inside the window) are in `trials.csv`;
7. `decoder_fallback`: an LLM-condition trial with `fallbacks` > 0 (a decode fell back to n-gram
   ranking, so the condition effectively became n-gram). N-gram trials are unaffected;
8. `tracking loss > 30%`: `trackingLostMs / (1000 · durationS) > 0.3`;
9. `no entry`: WPM is 0 (fewer than two selections or one character).

**Robustness analysis.** `paused` and `decoder_fallback` are waivable: `report --include paused
decoder_fallback` (either or both) analyses the trials they would exclude, flags the run as a
robustness analysis in the report, and lists the waived rules in `tables/exclusions.csv` (columns
`trials` excluded, `matching`, `waived`, `rule`). The trials stay flagged in `exclusionFlags`. Write
it to its own `--out` (e.g. `out/robust/`); the pre-registered analysis applies every rule.
`load_logs(..., include=...)` does the same in Python; any other reason raises an error.

Participants with included trials in fewer than half of their planned test cells
(channel × keys × decoder × session, 36 for two sessions) are listed and left out of the analysis.
TLX ratings follow the same participant rule and skip test-mode sessions.

## Statistics

- **Descriptives**: each participant's cell mean first, then mean, SD and t-based 95% CI over
  participants. CI bounds are truncated to the measure's range.
- **Entry rate**: `log(WPM) ~ C(channel)*C(keys)*C(decoder) + C(session)` with crossed random intercepts
  for participant and phrase, fitted as variance components in one group (`groups='one'`,
  `vc_formula`). Optimisers are tried in turn (lbfgs, bfgs, Powell); a fit counts only if it converged
  with finite fixed-effect SEs. If all fail, the phrase effect is dropped, and then OLS with
  participant-clustered SEs is used. The model used, its convergence and boundary estimates are reported.
- Factors use sum-to-zero coding, so the Wald χ² test of each term is a Type-III test.
- **Contrasts**: pairwise Keys within each Channel × Decoder cell from marginal means (equal weights
  over the other factors), z-tests from the fixed-effect covariance, Holm-adjusted within each cell.
  The report shows them as WPM ratios (or odds ratios for errors).
- **Errors**: the same model on empirical logits, log((x + 0.5)/(n − x + 0.5)), of key errors per
  letter selection, MSD per max(|P|, |T|) and word errors per presented word.
- **RTLX**: the same fixed effects with a participant random intercept.
- **Learning**: Session × Keys and Session × Channel terms, plus power-law fits WPM = a·X^b over the
  test phrases within each channel.
- **Confirmation with ART**: `Rscript R/art.R out/tables` (needs ARTool).

## Entry-rate model (`model.py`)

The per-trial covariates are:

- the smaller letter-key side in degrees, from the `condition_start` geometry;
- the participant's per-axis pointing σ = sqrt((meanErrDeg² + meanSdDeg²)/2), from the validation
  report in force at the trial. The mouse has no validation, so it uses a nominal 0.3° (see
  `design.MOUSE_SIGMA_DEG`);
- the measured KSPC, and the phrase's words per character (for the per-word term v_c);
- the trial's mean Fitts index of difficulty log2(A/W + 1) over its selections, on the real layout;
- the decoder's contextual ambiguity per layout × decoder (`meanRank`, `hCtxBits`) from `offline_sim.csv`.

Two models are fitted:

- (a) Per channel, WPM = 12 / (KSPC · (a_c + b_c·ID + T_dwell) + v_c / (chars/word + 1)) with
  `scipy.optimize.curve_fit` (ARCHITECTURE §11), where v_c is a per-word verification/commit overhead.
  ID is the nominal index of difficulty: a dwell selection keeps the pointer inside the target, so
  endpoint scatter does not give an effective width.
- (b) `log WPM ~ log(minSideDeg/σ) + meanRank + channel` with a participant random intercept.

Both are cross-validated leave-one-participant-out against a cell-means baseline. Predictions for a
held-out participant use fixed effects only. The sweet-spot table gives observed and predicted WPM for
K ∈ {3, 5, 8} × channel × decoder. Within a channel, K changes size, distance and ambiguity together, so
those effects are separable only through σ and the decoder (methodology-data.md §7.4).

## Theoretical sweet spot (`pointing.py`)

The model uses the real hit rects at 1920×1080 (55.6 px/cm, viewed from 60 cm). For a per-axis Gaussian
error σ, a selection lands on a target with P(hit) = erf(w/(2√2σ))·erf(h/(2√2σ)). Letter keys are
weighted by how often the phrase set uses them.

A word of mean length L̄ needs L̄ letter selections, one Accept and E[Next] Next presses. E[Next] comes
from `offline_sim.csv` meanRank for the n-gram and LLM decoders, and from `ambiguity.csv` eNext for a
context-free unigram decoder.

Each miss costs a Delete and a new attempt. Selection times are lock-on + Fitts movement + dwell, or
refractory + dwell for a repeat on the same key. The repeat rate is measured on the phrases. The output
is predicted WPM for σ from 0.5° to 6°, and the σ ranges where each K is best. The default Fitts
constants (a = 0.25 s, b = 0.10 s/bit) are generic.

## Synthetic data (`synth`)

Synthetic sessions follow the real plan and event order, and are stored through a twin of the server's
`LogStore.save`. The logged metrics are computed before `trial_end`, as the runner does. Across all
synthetic trial files, the app's own `analyzeTrial` reproduces the logged metrics exactly.

The built-in effects are:

- **Speed**: mouse is faster than head, which is faster than gaze.
- **Pointing**: the hit probability of each key's hit rect falls with the participant's σ (mouse ≈ 0.25°,
  head ≈ 0.9°, gaze ≈ 2.4°). As a result, gaze favours K = 3 and the mouse favours K = 8.
- **Decoder**: decoder ranks come from the offline top-1 rate and mean rank. The LLM therefore saves the
  most Next presses at K = 3.
- **Learning**: times shrink within each channel and by 12% in session 2.
- **Workload**: RTLX follows errors and speed.
- **Imperfections**: the logs include skips, recalibrations (the attempt aborted, then re-run as
  attempt 2), pauses (`pause_p`, 1% of attempts: the experimenter, a fullscreen exit or a blocked
  navigation, a quarter of them at the Start target outside the trial), long tracking losses that trip
  the watchdog's automatic `tracking_lost` pause after 2 s, LLM server outages (`fallback_trial_p`, 2%
  of LLM attempts: 1–8 consecutive decodes fall back after the 2 s timeout), short tracking-loss
  episodes (blinks), duplicate uploads, and a final session that crashed after two blocks. No `p`
  samples are logged while paused, as in the app.

Candidate lists other than the intended word are pseudo-words with the right key code. Pointer samples
are logged at 5 Hz by default (`--pointer-hz`; the app logs about 30 Hz). The 12-participant set
takes about 110 MB.

`synth_truth.csv` in the output directory holds every participant's true parameters. The generator
refuses to write into a non-empty directory it did not create; `--overwrite` replaces an earlier
synthetic set. The output is deterministic for a given `--seed`.
