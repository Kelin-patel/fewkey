"""The three report commands: `report` (study logs), `pointing` (theory) and `offline` (decoders).

Each writes a Markdown file into the output directory, CSV tables into `<out>/tables/` and
figures (PNG + SVG) into `<out>/figures/`.

`report` runs: load → cross-check → exclusions → descriptives and mixed models → entry-rate model
→ theoretical sweet spot → figures → report.md.
"""

from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd

from . import markdown as md
from . import plots
from .design import CHANNELS, DECODERS, KEY_COUNTS
from .load import (
    EXCLUSION_RULES,
    EXPORT_COLUMNS,
    analysis_tlx,
    analysis_trials,
    exclusion_matches,
    load_logs,
    participant_completeness,
)
from .metrics import cross_check
from .model import run_model
from .offline import ambiguity_table, read_ambiguity, read_offline_sim, summary_table
from .pointing import hit_table, load_phrases, next_per_word_table, predict_curves, sweet_spots
from .stats import CELL, participant_means, run_stats

DECODER_NAMES = {"unigram": "unigram", "ngram": "n-gram", "llm": "LLM"}


class _Writer:
    """Collects Markdown sections and output files."""

    def __init__(self, out_dir: Path):
        self.out = Path(out_dir)
        self.tables = self.out / "tables"
        self.figures = self.out / "figures"
        self.tables.mkdir(parents=True, exist_ok=True)
        self.figures.mkdir(parents=True, exist_ok=True)
        self.parts: list[str] = []
        self.files: list[Path] = []

    def add(self, *text: str) -> None:
        self.parts += [t for t in text if t]

    def csv(self, df: pd.DataFrame, name: str, index: bool = False) -> None:
        path = self.tables / f"{name}.csv"
        df.to_csv(path, index=index)
        self.files.append(path)

    def figure(self, paths: list[Path], caption: str) -> None:
        self.files += paths
        self.add(md.figure(paths[0].relative_to(self.out).as_posix(), caption))

    def write(self, name: str) -> Path:
        self.add("## Output files", "\n".join(f"- `{p.relative_to(self.out).as_posix()}`" for p in self.files))
        path = self.out / name
        path.write_text("\n\n".join(self.parts) + "\n", encoding="utf-8")
        return path


# ---------------------------------------------------------------------------
# Shared pieces
# ---------------------------------------------------------------------------


def _wide_cells(desc: pd.DataFrame, measure: str, digits: int = 2, scale: float = 1.0) -> pd.DataFrame:
    """Rows channel × K, one column per decoder: 'mean [CI]'."""
    d = desc[desc["measure"] == measure]
    rows = []
    for channel in CHANNELS:
        for keys in KEY_COUNTS:
            row = {"channel": channel, "K": keys}
            for decoder in DECODERS:
                r = d[(d["channel"] == channel) & (d["keys"] == keys) & (d["decoder"] == decoder)]
                row[DECODER_NAMES[decoder]] = (
                    md.fmt_ci(r["mean"].iloc[0], r["ciLow"].iloc[0], r["ciHigh"].iloc[0], digits, scale) if len(r) else "–"
                )
            rows.append(row)
    return pd.DataFrame(rows)


def _terms_wide(terms: pd.DataFrame, models: list[str]) -> pd.DataFrame:
    """Term × model table of 'χ²(df) p'."""
    t = terms[terms["model"].isin(models)]
    rows = []
    for term in dict.fromkeys(t["term"]):
        row = {"term": term}
        for m in models:
            r = t[(t["term"] == term) & (t["model"] == m)]
            row[m] = f"χ²({int(r['df'].iloc[0])}) = {r['chi2'].iloc[0]:.1f}, p {md.fmt_p(r['p'].iloc[0])}" if len(r) else "–"
        rows.append(row)
    return pd.DataFrame(rows)


def _contrast_table(contrasts: pd.DataFrame, model: str, ratio_label: str) -> pd.DataFrame:
    c = contrasts[contrasts["model"] == model] if len(contrasts) else contrasts
    if c.empty:
        return pd.DataFrame()
    return pd.DataFrame(
        {
            "channel": c.get("channel", "–"),
            "decoder": c["decoder"].map(DECODER_NAMES) if "decoder" in c else "–",
            "contrast": c["contrast"],
            ratio_label: [md.fmt_ci(np.exp(e), np.exp(lo), np.exp(hi)) for e, lo, hi in zip(c["estimate"], c["ciLow"], c["ciHigh"])],
            "z": c["z"].round(2),
            "p (Holm)": c["pHolm"].map(md.fmt_p),
        }
    )


def _model_line(fit) -> str:
    var = ", ".join(f"{k} {v:.4f}" for k, v in fit.variance.items())
    notes = f" Notes: {'; '.join(fit.notes)}." if fit.notes else ""
    fitting = f"REML ({fit.method}), converged" if fit.converged else "OLS fallback"
    return (
        f"`{fit.formula}` with {fit.structure}; {fit.n_obs} observations, {fit.n_participants} participants"
        + (f", {fit.n_phrases} phrases" if fit.n_phrases else "")
        + f"; {fitting}. Variances: {var}.{notes}"
    )


# ---------------------------------------------------------------------------
# offline
# ---------------------------------------------------------------------------


def offline_section(w: _Writer, offline: pd.DataFrame | None, ambiguity: pd.DataFrame | None, level: str = "##") -> None:
    w.add(f"{level} Offline decoder comparison")
    if offline is None:
        w.add("_`offline_sim.csv` not found: run `npm run simulate` in `web/`._")
    else:
        s = summary_table(offline)
        w.csv(s, "offline_summary")
        shown = s.assign(
            decoder=s["decoder"].map(DECODER_NAMES),
            top1=100 * s["top1"], top3=100 * s["top3"], phraseAcc=100 * s["phraseAcc"],
        ).rename(columns={"top1": "top-1 %", "top3": "top-3 %", "mrr": "MRR", "meanRank": "E[Next]/word",
                          "hCtxBits": "H_ctx (bits)", "werOraclePct": "WER oracle %", "werDecodedPct": "WER decoded %",
                          "phraseAcc": "phrase acc. %", "meanLatencyMs": "latency ms"})  # fmt: skip
        w.add(
            "Oracle-key replay of the eligible phrases (`web/tools/simulate.ts`): top-1 is the share of words ranked "
            "first given the correct keys and the correct history; E[Next]/word is the mean 0-based rank (the "
            "expected Next presses); WER decoded commits the top-1 word and keeps the decoded history.",
            md.table(shown, digits={"MRR": 3, "E[Next]/word": 3, "H_ctx (bits)": 3, "latency ms": 1}),
        )
        w.figure(plots.plot_offline_top1(offline, w.figures), "Offline top-1 accuracy by layout and decoder.")
    if ambiguity is not None:
        a = ambiguity_table(ambiguity)
        w.csv(a, "ambiguity_summary")
        w.add(
            "Context-free ambiguity (`web/tools/ambiguity.ts`, unigram frequencies; keyboard-design.md §4.1): DA@1 "
            "is the frequency-weighted share of words ranked first among words with the same key code, E[rank] is "
            "1-based, H is H(W|T) in bits per word, KSPC uses the Next model.",
            md.table(a.rename(columns={"da1": "DA@1", "da3": "DA@3", "eRank": "E[rank]", "eNext": "E[Next]",
                                       "hBits": "H (bits)", "kspc": "KSPC", "sameKeyRate": "same-key rate"}),
                     digits=3),  # fmt: skip
        )


def write_offline(out_dir: Path, offline_csv: Path, ambiguity_csv: Path) -> Path:
    w = _Writer(out_dir)
    w.add("# FewKey offline decoder results", f"_Generated {datetime.now():%Y-%m-%d %H:%M}._")
    offline_section(w, read_offline_sim(offline_csv), read_ambiguity(ambiguity_csv))
    return w.write("offline.md")


# ---------------------------------------------------------------------------
# pointing
# ---------------------------------------------------------------------------


def pointing_section(
    w: _Writer, offline, ambiguity, phrases, channel_sigmas: dict[str, float] | None = None, level: str = "##"
) -> pd.DataFrame:
    curves = predict_curves(next_per_word_table(offline, ambiguity), phrases)
    spots = sweet_spots(curves)
    hits = hit_table(phrases)
    w.csv(curves, "pointing_curves")
    w.csv(spots, "pointing_sweet_spot")
    w.csv(hits, "pointing_hit_table")
    w.add(
        f"{level} Theoretical sweet spot (pointing model)",
        "Hit probability erf(w/(2√2σ))·erf(h/(2√2σ)) of the real hit rects at 1920×1080, 55.6 px/cm, 60 cm; "
        "each miss costs a Delete and a new attempt; E[Next] per word from the decoders (see `pointing.py`). "
        "σ is the per-axis pointing SD in degrees.",
        md.table(hits, digits=3),
        "Best K over σ (0.5°–6°):",
        md.table(spots.assign(decoder=spots["decoder"].map(DECODER_NAMES)).rename(
            columns={"sigmaFrom": "σ from (°)", "sigmaTo": "σ to (°)"}), digits=2),  # fmt: skip
    )
    sel = curves[curves["sigmaDeg"].isin([0.5, 1.0, 2.0, 3.0, 4.0])]
    wide = sel.pivot_table(index=["decoder", "sigmaDeg"], columns="keys", values="wpm").reset_index()
    wide.columns = ["decoder", "σ (°)", *[f"K={k}" for k in wide.columns[2:]]]
    w.add("Predicted WPM at selected σ:", md.table(wide.assign(decoder=wide["decoder"].map(DECODER_NAMES)), digits=2))
    caption = "Predicted WPM vs pointing error σ; the strip on top marks the best K."
    if channel_sigmas:
        caption += " Vertical lines: median σ per channel in this study."
    w.figure(plots.plot_pointing(curves, spots, w.figures, channel_sigmas), caption)
    return spots


def write_pointing(out_dir: Path, offline_csv: Path, ambiguity_csv: Path, phrases_json: Path) -> Path:
    w = _Writer(out_dir)
    w.add("# FewKey pointing model", f"_Generated {datetime.now():%Y-%m-%d %H:%M}._")
    pointing_section(w, read_offline_sim(offline_csv), read_ambiguity(ambiguity_csv), load_phrases(phrases_json))
    return w.write("pointing.md")


# ---------------------------------------------------------------------------
# report
# ---------------------------------------------------------------------------


def exclusion_table(trials: pd.DataFrame, waived: tuple[str, ...] = ()) -> pd.DataFrame:
    """One row per EXCLUSION_RULES entry: the trials it excludes (its first-applicable count), the
    trials it matches at all, whether it was waived, and what it tests."""
    matches = exclusion_matches(trials)
    excluded = trials["exclusionReason"].value_counts()
    return pd.DataFrame(
        {
            "reason": [r.reason for r in EXCLUSION_RULES],
            "trials": [int(excluded.get(r.reason, 0)) for r in EXCLUSION_RULES],
            "matching": [int(matches[r.reason].sum()) for r in EXCLUSION_RULES],
            "waived": [r.reason in waived for r in EXCLUSION_RULES],
            "rule": [r.description for r in EXCLUSION_RULES],
        }
    )


def _pause_and_fallback_lines(t: pd.DataFrame) -> list[str]:
    """Details behind the "paused" and "decoder_fallback" rules, over all trial rows."""
    paused = t[t["paused"]]
    lines = []
    if len(paused):
        reasons = paused["pauseReasons"].str.split("; ").explode().value_counts()
        ms = paused["pausedMs"].dropna()
        timing = (
            f"; paused time per trial median {ms.median() / 1000:.1f} s, max {ms.max() / 1000:.1f} s"
            + (f" ({len(paused) - len(ms)} not computable)" if len(ms) < len(paused) else "")
            if len(ms) else "; paused time not computable"
        )  # fmt: skip
        lines.append(
            f"Trials with a `pause` in their window: {len(paused)} (pause reasons: "
            + ", ".join(f"{k} {v}" for k, v in reasons.items()) + f"){timing}. Paused time is part of S in WPM "
            "(`pausedMs` in `trials.csv`)."
        )  # fmt: skip
    else:
        lines.append("No trial contains a `pause` event.")
    has_fallback = t["fallbacks"].fillna(0) > 0
    is_llm = t["decoder"] == "llm"
    fell_back = t[is_llm & has_fallback]
    lines.append(
        f"LLM-condition trials with decoder fallbacks: {len(fell_back)} of {int(is_llm.sum())} "
        f"({int(fell_back['fallbacks'].sum())} fallback decodes in {fell_back['sessionId'].nunique()} sessions); "
        f"n-gram trials with fallbacks (not excluded): {int((~is_llm & has_fallback).sum())}."
    )
    return lines


def write_report(
    logs_dir: Path,
    out_dir: Path,
    offline_csv: Path,
    ambiguity_csv: Path,
    phrases_json: Path,
    include: tuple[str, ...] | list[str] = (),
) -> Path:
    """`include` waives exclusion rules (load.WAIVABLE_REASONS) for a robustness analysis."""
    data = load_logs(logs_dir, include=include)
    if data.trials.empty:
        raise SystemExit(f"no trial logs found under {logs_dir}")
    w = _Writer(out_dir)
    offline, ambiguity = read_offline_sim(offline_csv), read_ambiguity(ambiguity_csv)

    w.add("# FewKey study report", f"_Generated {datetime.now():%Y-%m-%d %H:%M} from `{Path(logs_dir).as_posix()}`._")
    if data.synthetic:
        w.add("> **SYNTHETIC DATA.** These logs were written by `fewkey_analysis synth`; the numbers test the "
              "pipeline and show what it reports. They are not study results.")  # fmt: skip
    if data.waived:
        w.add(f"> **ROBUSTNESS ANALYSIS.** Exclusion rules waived (`--include`): {', '.join(data.waived)}. The "
              "trials they would exclude are analysed; the pre-registered analysis applies every rule.")  # fmt: skip

    # 1. Data --------------------------------------------------------------
    t, files, sessions = data.trials, data.files, data.sessions
    status = files["status"].value_counts()
    w.csv(t.reset_index()[["trial_id", *EXPORT_COLUMNS]], "trials")
    w.csv(sessions, "sessions")
    w.csv(files, "files")
    w.csv(data.tlx, "tlx")
    w.csv(data.validations, "validations")
    w.add(
        "## 1. Data",
        f"{len(files)} JSON files: {', '.join(f'{v} {k}' for k, v in status.items())}. "
        f"{t['participant'].nunique()} participants, {len(sessions)} sessions "
        f"({int(sessions['completed'].fillna(False).astype(bool).sum())} complete), {len(t)} trial rows: "
        f"{(t['source'] == 'trial upload').sum()} from trial uploads, {(t['source'] == 'session log').sum()} rebuilt "
        f"from session logs and {(t['source'] == 'aborted attempt').sum()} aborted attempts. Duplicate uploads keep "
        "the latest `savedAt`.",
        "Trials planned, started (distinct trial numbers with a `trial_start`) and attempts aborted by a "
        "recalibration, per session:",
        md.table(
            sessions.reindex(columns=["participant", "session", "sessionId", "completed", "source", "plannedTrials",
                                      "startedTrials", "abortedAttempts"]).astype(object).fillna("–")
        ),  # fmt: skip
    )

    # 2. Cross-check -------------------------------------------------------
    summary, detail = cross_check(data.logged, t)
    w.csv(summary, "crosscheck")
    w.csv(detail, "crosscheck_mismatches")
    n_bad = int(summary["mismatches"].sum())
    compared = int(summary["compared"].max()) if len(summary) else 0
    w.add(
        "## 2. Metric cross-check",
        f"Every `TrialMetrics` field was recomputed from the events (`metrics.py`, the twin of "
        f"`trialAnalysis.ts`) and compared with the value the app logged for {compared} trials: "
        + ("**all fields agree** (NaN = null)." if n_bad == 0 else f"**{n_bad} mismatching values** (see `tables/crosscheck_mismatches.csv`)."),
    )
    if n_bad:
        w.add(md.table(summary[summary["mismatches"] > 0]))

    # 3. Exclusions --------------------------------------------------------
    completeness = participant_completeness(t)
    trials, tlx = analysis_trials(data), analysis_tlx(data)
    keep = set(trials["participant"])
    excl = exclusion_table(t, data.waived)
    w.csv(excl, "exclusions")
    w.csv(completeness, "participants")
    dropped = completeness[completeness["excluded"]]
    waived_kept = t["included"] & (t["exclusionFlags"] != "")
    w.add(
        "## 3. Exclusions (STUDY_PROTOCOL §7)",
        "Each trial gets the first reason that applies (`trials`); `matching` counts every trial the rule "
        "applies to, including those excluded by an earlier rule. Nothing else is removed. An attempt "
        "interrupted by a recalibration is excluded as `recalibrated`; the runner re-runs the phrase, and the "
        f"re-run (`attempt` ≥ 2) counts as a normal trial ({int(((t['attempt'] > 1) & t['included']).sum())} "
        "included re-runs).",
        md.table(excl.assign(waived=excl["waived"].map({True: "waived", False: ""}))),
        *_pause_and_fallback_lines(t),
        (f"Trials analysed only because a rule was waived: {int(waived_kept.sum())}." if data.waived else ""),
        (f"Participants with fewer than half of their test cells, reported separately and not analysed: "
         f"{', '.join(dropped['participant'])}." if len(dropped) else "No participant fell below half of the test cells."),  # fmt: skip
        f"**Analysis set: {len(trials)} test trials from {len(keep)} participants.**",
    )
    if trials.empty:
        w.add("_No trials are left after the exclusions; nothing further to analyse._")
        return w.write("report.md")

    # 4. Statistics --------------------------------------------------------
    st = run_stats(trials, tlx)
    w.csv(st.descriptives, "descriptives")
    w.csv(st.descriptives_by_session, "descriptives_by_session")
    w.csv(st.tlx_descriptives, "tlx_descriptives")
    w.csv(st.models_table(), "models")
    w.csv(st.terms, "model_terms")
    w.csv(st.contrasts, "keys_contrasts")
    w.csv(st.emmeans, "emmeans")
    fits = st.fits

    w.add(
        "## 4. Entry rate",
        "Mean [95% CI] over participants of each participant's cell mean.",
        md.table(_wide_cells(st.descriptives, "wpm")),
    )
    w.figure(plots.plot_by_cell(st.descriptives, "wpm", "WPM", w.figures, "wpm"), "WPM by key count, channel and decoder (mean ± 95% CI).")
    w.add(
        "**LMM.** " + _model_line(fits["wpm"]),
        md.table(_terms_wide(st.terms, ["wpm"])),
        "Pairwise key-count contrasts within each channel × decoder (WPM ratio, Holm-corrected within cell):",
        md.table(_contrast_table(st.contrasts, "wpm", "WPM ratio [95% CI]")),
    )

    w.add(
        "## 5. Errors",
        "Key error rate (%):",
        md.table(_wide_cells(st.descriptives, "keyErrorRate", 2, 100)),
        "MSD error rate (%):",
        md.table(_wide_cells(st.descriptives, "msdErrorRate")),
    )
    w.figure(plots.plot_errors(st.descriptives, w.figures), "Error rates by key count, channel and decoder (mean ± 95% CI).")
    w.add(
        "**LMMs on empirical logits** (key errors / letter selections, MSD / max length, word errors / words). "
        + " ".join(f"{name}: {_model_line(fits[name])}" for name in ("keyErrors", "msd", "wer")),
        md.table(_terms_wide(st.terms, ["keyErrors", "msd", "wer"])),
        "Key error contrasts (odds ratio, Holm within cell):",
        md.table(_contrast_table(st.contrasts, "keyErrors", "odds ratio [95% CI]")),
    )

    sel = st.descriptives
    w.add(
        "## 6. Selections and decoder",
        "KSPC (all selections per character):",
        md.table(_wide_cells(sel, "kspc")),
        "Next presses per word:",
        md.table(_wide_cells(sel, "nextsPerWord")),
        "Online top-1 (intended word ranked first when its full code was typed):",
        md.table(_wide_cells(sel, "top1Rate", 1, 100)),
        "Aborted dwells per character and re-entries per selection:",
        md.table(_wide_cells(sel, "abortedPerChar", 3).merge(
            _wide_cells(sel, "reentriesPerSelection", 3), on=["channel", "K"], suffixes=(" aborted", " re-entries"))),  # fmt: skip
    )
    lat = trials.groupby("decoder").agg(
        p50=("decodeLatencyP50", "median"), p95=("decodeLatencyP95", "median"), fallbacks=("fallbacks", "sum")
    ).reset_index()
    w.add("Decode latency in ms (median over trials of each trial's p50 and p95) and fallbacks to n-gram ranking:",
          md.table(lat.assign(decoder=lat["decoder"].map(DECODER_NAMES)), digits=1))  # fmt: skip

    w.add("## 7. Workload (RTLX)")
    if "rtlx" in fits:
        w.add(md.table(_wide_cells(st.tlx_descriptives, "rtlx", 1)))
        w.figure(plots.plot_by_cell(st.tlx_descriptives, "rtlx", "RTLX (0–100)", w.figures, "rtlx"),
                 "Raw TLX by key count, channel and decoder (mean ± 95% CI).")  # fmt: skip
        w.add("**LMM.** " + _model_line(fits["rtlx"]), md.table(_terms_wide(st.terms, ["rtlx"])))
    else:
        w.add("_No TLX ratings in the analysis set._")

    pm = participant_means(trials, ["wpm", "keyErrorRate"], CELL)
    w.add("## 8. Speed–accuracy and learning")
    w.figure(plots.plot_speed_accuracy(pm, w.figures), "Speed–accuracy: participant × cell means (small) and cell means (large).")
    w.csv(st.learning_fits, "learning_power_law")
    w.figure(plots.plot_learning(st.wpm_by_session, st.learning_points, st.learning_fits, w.figures),
             "Learning: WPM by session and by test phrase within each channel.")  # fmt: skip
    w.add(
        "**Learning LMM.** " + _model_line(fits["wpm_learning"]),
        md.table(_terms_wide(st.terms[st.terms["term"].str.contains("session")], ["wpm_learning"])),
        "Power-law fits WPM = a·X^b (X = test phrase number within the channel):",
        md.table(st.learning_fits, digits=3),
    )

    # 5. Entry-rate model -------------------------------------------------
    em = run_model(trials, data.events, offline)
    w.csv(em.mechanistic, "entry_model_mechanistic")
    w.csv(em.linear, "entry_model_linear")
    w.csv(em.cv, "entry_model_cv")
    w.csv(em.sweet_spot, "sweet_spot")
    spot = em.sweet_spot
    best = spot.assign(
        decoder=spot["decoder"].map(DECODER_NAMES),
        observed=[f"{v:.2f}{' ★' if b else ''}" for v, b in zip(spot["observedWpm"], spot["best_observedWpm"])],
        mechanistic=[f"{v:.2f}{' ★' if b else ''}" for v, b in zip(spot["mechanisticWpm"], spot["best_mechanisticWpm"])],
        linear=[f"{v:.2f}{' ★' if b else ''}" for v, b in zip(spot["linearWpm"], spot["best_linearWpm"])],
    )[["channel", "decoder", "keys", "observed", "mechanistic", "linear"]]
    w.add(
        "## 9. Entry-rate model",
        "(a) Mechanistic, per channel: WPM = 12 / (KSPC · (a_c + b_c·ID + T_dwell) + v_c / (chars/word + 1)), with "
        "measured KSPC, the trial's mean Fitts ID log2(A/W + 1), T_dwell = lock-on + dwell and a per-word overhead "
        "v_c (seconds; e.g. checking the candidate before Accept).",
        md.table(em.mechanistic.drop(columns=[c for c in ("ok", "error") if c in em.mechanistic]), digits=3),
        f"(b) Linearised LMM (participant random intercept): `{em.linear_formula}`, σ from the validation report "
        "before each trial (mouse: nominal 0.3°).",
        md.table(em.linear, digits=3),
        "Leave-one-participant-out cross-validation (trial level):",
        md.table(em.cv, digits=3),
        "Sweet spot: observed and predicted WPM per K (★ = best K for the channel × decoder):",
        md.table(best),
    )
    w.figure(plots.plot_model_fit(spot, w.figures), "Observed cell means against the two entry-rate models.")

    # 6. Theory -------------------------------------------------------------
    sigmas = trials.groupby("channel")["sigmaDeg"].median().reindex(CHANNELS).dropna().to_dict()
    pointing_section(w, offline, ambiguity, load_phrases(phrases_json), sigmas, level="## 10.")
    w.add("Median per-axis σ in this study (validation reports; mouse nominal): "
          + ", ".join(f"{c} {s:.2f}°" for c, s in sigmas.items()) + ".")  # fmt: skip
    offline_section(w, offline, ambiguity, level="## 11.")
    return w.write("report.md")
