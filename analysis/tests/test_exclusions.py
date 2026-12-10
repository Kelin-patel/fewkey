"""The three agreed exclusion decisions (STUDY_PROTOCOL §7) and their robustness switch:

(a) a recalibration excludes the interrupted attempt; the re-run (`trial_start.attempt` ≥ 2) counts;
(b) a trial with a `pause` event in its window is excluded as "paused" (with `pausedMs`);
(c) an LLM-condition trial with metrics.fallbacks > 0 is excluded as "decoder_fallback";
plus `EXCLUSION_RULES` waivers (`load_logs(include=…)`, `report --include …`).
"""

import json
import math

import pandas as pd
import pytest

from fewkey_analysis.__main__ import main
from fewkey_analysis.design import LAYOUTS
from fewkey_analysis.load import (
    EXCLUSION_REASONS,
    EXCLUSION_RULES,
    EXPORT_COLUMNS,
    WAIVABLE_REASONS,
    load_logs,
    mark_exclusions,
    pause_summary,
    waived_rules,
)
from fewkey_analysis.metrics import trial_window
from fewkey_analysis.paths import PHRASES_JSON

# ---------------------------------------------------------------------------
# A hand-written session log (the app's "Export JSON" format)
# ---------------------------------------------------------------------------

CONDITION = {"channel": "head", "keys": 3, "decoder": "ngram", "layoutId": "acd-3"}
TRIAL = {"index": 5, "phrase": "no", "practice": False}
REPORT = {"meanErrPx": 20.0, "meanSdPx": 10.0, "medianErrPx": 19.0, "meanErrDeg": 0.4, "meanSdDeg": 0.2}
WHERE = {"step": "trial", "blockIndex": 0, "conditionIndex": 0, "trialIndex": 5, "phase": "typing"}


def _ev(t: float, type_: str, **data) -> dict:
    return {"t": t, "type": type_, **data}


def _select(t: float, role: str, index: int | None = None) -> dict:
    data = {"ev": "select", "id": f"letter-{index}" if role == "letter" else f"ctl-{role}", "role": role, "repeat": False}
    return _ev(t, "dwell", **data, **({"index": index} if index is not None else {}))


def _type_no(t0: float) -> list[dict]:
    """Type "no" on acd-3 (both letters on key 1), then Done: 2 s from first to last selection."""
    return [
        _select(t0, "letter", 1), _ev(t0, "key", group=1, wordIndex=0, keyIndex=0),
        _ev(t0 + 1, "decode", wordIndex=0, keys=[1], n=1, top=["i"], stem="n", latencyMs=1.0, cached=False, fallback=False),
        _select(t0 + 1000, "letter", 1), _ev(t0 + 1000, "key", group=1, wordIndex=0, keyIndex=1),
        _ev(t0 + 1001, "decode", wordIndex=0, keys=[1, 1], n=2, top=["no", "in"], stem="no", latencyMs=1.0,
            cached=False, fallback=False),
        _select(t0 + 2000, "done"), _ev(t0 + 2000, "accept", word="no", rank=0, keys=[1, 1], top=["no", "in"]),
        _ev(t0 + 2000, "done", text="no"),
    ]  # fmt: skip


def _session_log(*, with_attempt: bool = True) -> dict:
    """A head block whose trial 5 is interrupted by a recalibration and then re-run."""

    def start(t: float, attempt: int) -> dict:
        extra = {"attempt": attempt} if with_attempt else {}
        return _ev(t, "trial_start", trial=TRIAL, blockIndex=0, conditionIndex=0, condition=CONDITION, **extra)

    events = [
        _ev(0, "session_start", sessionId="P09-S1-x", participantId="P09", participantNumber=9, session=1,
            viewport={"w": 1920, "h": 1080}, display={"pxPerCm": 55.6, "viewingDistanceCm": 60}, settings={}),
        _ev(10, "block_start", blockIndex=0, channel="head"),
        _ev(20, "calibration", channel="head", ok=True, summary={}),
        _ev(30, "validation", channel="head", report=REPORT, accepted=True),
        _ev(40, "condition_start", blockIndex=0, conditionIndex=0, condition=CONDITION, decoderLabel="A",
            layout={"id": "acd-3", "groups": list(LAYOUTS["acd-3"])}),
        _ev(50, "drift", dx=1, dy=1, distDeg=0.1, applied=False),
        start(100, 1),
        _select(1000, "letter", 1), _ev(1000, "key", group=1, wordIndex=0, keyIndex=0),
        _ev(1500, "pause", reason="experimenter", **WHERE),
        _ev(4000, "recalibrate", reason="experimenter", **WHERE),
        _ev(9000, "calibration", channel="head", ok=True, summary={}),
        _ev(9500, "validation", channel="head", report=REPORT, accepted=True),
        _ev(9600, "drift", dx=1, dy=1, distDeg=0.1, applied=False),
        start(10_000, 2),
        *_type_no(11_000),
        _ev(13_010, "trial_end", trial=TRIAL, metrics={}),
        _ev(14_000, "session_end", summary={}),
    ]  # fmt: skip
    return {"sessionId": "P09-S1-x", "participantId": "P09", "participantNumber": 9, "session": 1,
            "settings": {}, "plan": {"blocks": []}, "events": events}  # fmt: skip


# ---------------------------------------------------------------------------
# (a) Recalibration re-runs
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("with_attempt", [True, False])
def test_recalibrated_attempt_is_excluded_and_its_rerun_counts(tmp_path, with_attempt):
    """Without `trial_start.attempt` (an older log) the attempt number comes from the order of the
    trial's starts in the session log."""
    (tmp_path / "export.json").write_text(json.dumps(_session_log(with_attempt=with_attempt)))
    t = load_logs(tmp_path).trials
    assert list(t.index) == ["p09|S1|t005", "p09|S1|t005|a1"]
    rerun, aborted = t.loc["p09|S1|t005"], t.loc["p09|S1|t005|a1"]
    assert (aborted["source"], aborted["attempt"], aborted["exclusionReason"]) == ("aborted attempt", 1, "recalibrated")
    assert not aborted["included"] and aborted["recalibrated"] and aborted["paused"]
    assert aborted["pausedMs"] == 2500.0  # pause → recalibrate
    assert (rerun["source"], rerun["attempt"]) == ("session log", 2)
    assert rerun["included"] and pd.isna(rerun["exclusionReason"]) and rerun["exclusionFlags"] == ""
    assert not rerun["recalibrated"] and not rerun["paused"] and rerun["pausedMs"] == 0.0
    assert rerun["wpm"] == pytest.approx(6.0)  # (2 − 1) chars / 2 s · 60 / 5


def test_attempt_column_is_exported(synth_data):
    assert "attempt" in EXPORT_COLUMNS and synth_data.trials["attempt"].ge(1).all()


# ---------------------------------------------------------------------------
# (b) Paused trials
# ---------------------------------------------------------------------------

START, END = _ev(0, "trial_start", trial=TRIAL), _ev(9000, "trial_end", trial=TRIAL)


def test_pause_summary_sums_pause_intervals_inside_the_window():
    events = [
        _ev(-500, "pause", reason="experimenter", **{**WHERE, "phase": "gate"}),  # before trial_start
        _ev(-100, "resume", **WHERE),
        START,
        _ev(100, "pause", reason="experimenter", **WHERE), _ev(600, "resume", **WHERE),
        _ev(1000, "pause", reason="tracking_lost", detail="Face not detected", **WHERE), _ev(3000, "resume", **WHERE),
        _ev(4000, "pause", reason="experimenter", **WHERE), _ev(4500, "skip_trial", reason="experimenter", **WHERE),
        END,
        _ev(9500, "pause", reason="fullscreen_exit", step="tlx"),  # after trial_end
    ]  # fmt: skip
    assert pause_summary(events) == {
        "paused": True, "pauses": 3, "pausedMs": 3000.0, "pauseReasons": "experimenter; tracking_lost",
    }  # fmt: skip


def test_pause_summary_without_pauses_and_when_not_computable():
    assert pause_summary([START, _ev(10, "resume"), END]) == {"paused": False, "pauses": 0, "pausedMs": 0.0, "pauseReasons": ""}
    gate_only = [_ev(-5, "pause", reason="navigation"), _ev(-1, "resume"), START, END]
    assert not pause_summary(gate_only)["paused"]
    # The session ended (or the tab crashed) while paused: no end inside the window.
    open_pause = pause_summary([START, _ev(100, "pause", reason="fullscreen_exit")])
    assert open_pause["paused"] and open_pause["pauses"] == 1 and math.isnan(open_pause["pausedMs"])
    no_reason = pause_summary([START, _ev(100, "pause"), _ev(200, "resume"), END])
    assert no_reason["pauseReasons"] == "unknown" and no_reason["pausedMs"] == 100.0


def _window_pauses(events: list[dict]) -> tuple[int, float]:
    window = trial_window(events)
    pauses = [e for e in window if e["type"] == "pause"]
    ends = [e for e in window if e["type"] in ("resume", "recalibrate", "skip_trial")]
    return len(pauses), sum(b["t"] - a["t"] for a, b in zip(pauses, ends))


def test_trials_with_a_pause_are_excluded_as_paused(interrupted_data, interrupted_dir):
    t, events = interrupted_data.trials, interrupted_data.events
    for tid, row in t.iterrows():
        n, ms = _window_pauses(events[tid])
        assert row["paused"] == (n > 0) and row["pauses"] == n, tid
        assert row["pausedMs"] == pytest.approx(ms), tid
    paused = t[t["paused"]]
    earlier = EXCLUSION_REASONS[: EXCLUSION_REASONS.index("paused")]
    assert paused["exclusionReason"].isin([*earlier, "paused"]).all()
    assert not paused["included"].any()
    test_paused = paused[~paused["practice"] & paused["completed"] & ~paused["skipped"] & ~paused["recalibrated"]]
    assert len(test_paused) >= 3 and (test_paused["exclusionReason"] == "paused").all()
    assert paused["exclusionFlags"].str.contains("paused").all()
    # Watchdog pauses (long tracking loss) and experimenter-side ones both occur.
    reasons = set(paused["pauseReasons"].str.split("; ").explode())
    assert "tracking_lost" in reasons and reasons & {"experimenter", "fullscreen_exit", "navigation"}
    # Pauses at the Start target precede `trial_start`: they do not touch the trial.
    session = json.loads(next(interrupted_dir.rglob("*_session_*.json")).read_text())["payload"]["events"]
    gate = {e["trialIndex"] for e in session if e["type"] == "pause" and e.get("phase") == "gate"}
    assert gate and not t[t["trialIndex"].isin(gate) & (t["pauses"] == 0)].empty


# ---------------------------------------------------------------------------
# (c) LLM decoder fallbacks
# ---------------------------------------------------------------------------


def test_llm_trials_with_a_fallback_are_excluded(interrupted_data):
    t = interrupted_data.trials
    fell_back = t[(t["decoder"] == "llm") & (t["fallbacks"] > 0)]
    earlier = EXCLUSION_REASONS[: EXCLUSION_REASONS.index("decoder_fallback")]
    assert len(fell_back) >= 3
    assert fell_back["exclusionReason"].isin([*earlier, "decoder_fallback"]).all()
    assert (fell_back.loc[fell_back["exclusionFlags"] == "decoder_fallback", "exclusionReason"] == "decoder_fallback").all()
    assert (fell_back["exclusionFlags"] == "decoder_fallback").any()
    assert (t.loc[t["decoder"] == "ngram", "fallbacks"] == 0).all()
    assert not t["exclusionReason"].eq("decoder_fallback").loc[t["decoder"] != "llm"].any()
    # The rule uses the trial's fallback count, which matches the logged TrialMetrics.fallbacks.
    logged = interrupted_data.logged["fallbacks"]
    assert (t.loc[logged.index, "fallbacks"] == logged).all()


def test_ngram_trials_with_fallbacks_are_not_excluded():
    row = {"testMode": False, "practice": False, "skipped": False, "recalibrated": False, "completed": True,
           "paused": False, "fallbacks": 4, "trackingLostFrac": 0.0, "wpm": 4.0}  # fmt: skip
    marked = mark_exclusions(pd.DataFrame([{**row, "decoder": "ngram"}, {**row, "decoder": "llm"}]))
    assert list(marked["exclusionReason"].fillna("–")) == ["–", "decoder_fallback"]


# ---------------------------------------------------------------------------
# EXCLUSION_RULES and waivers
# ---------------------------------------------------------------------------


def test_exclusion_rules_are_one_documented_structure():
    assert EXCLUSION_REASONS == ("test mode", "reduced protocol", "practice", "skipped", "recalibrated", "incomplete", "paused",
                                 "decoder_fallback", "tracking loss > 30%", "no entry")  # fmt: skip
    assert WAIVABLE_REASONS == ("reduced protocol", "paused", "decoder_fallback")
    assert all(r.description for r in EXCLUSION_RULES)
    assert waived_rules(["decoder_fallback", "paused"]) == ("paused", "decoder_fallback")
    assert waived_rules("paused") == ("paused",)
    for bad in (["practice"], ["pause"], ["paused", "tracking loss > 30%"]):
        with pytest.raises(ValueError):
            waived_rules(bad)


def test_waived_rules_keep_their_flags(interrupted_dir, interrupted_data):
    strict = interrupted_data.trials
    loose_data = load_logs(interrupted_dir, include=["paused", "decoder_fallback"])
    loose = loose_data.trials
    assert loose_data.waived == ("paused", "decoder_fallback") and interrupted_data.waived == ()
    assert not loose["exclusionReason"].isin(WAIVABLE_REASONS).any()
    assert (loose["exclusionFlags"] == strict["exclusionFlags"]).all()  # flags ignore waivers
    newly = strict["exclusionReason"].isin(WAIVABLE_REASONS)
    only_waivable = strict["exclusionFlags"].str.split("; ").map(lambda f: set(f) <= set(WAIVABLE_REASONS))
    assert newly.any() and (loose.loc[newly, "included"] == only_waivable[newly]).all()
    assert (loose.loc[~newly, "exclusionReason"].fillna("–") == strict.loc[~newly, "exclusionReason"].fillna("–")).all()
    with pytest.raises(ValueError):
        load_logs(interrupted_dir, include=["practice"])


def test_report_cli_include_flag(interrupted_dir, tmp_path):
    out = tmp_path / "robust"
    argv = ["report", "--logs", str(interrupted_dir), "--out", str(out), "--offline", str(tmp_path / "missing.csv"),
            "--phrases", str(PHRASES_JSON)]  # fmt: skip
    assert main([*argv, "--include", "paused", "decoder_fallback"]) == 0
    trials = pd.read_csv(out / "tables" / "trials.csv")
    assert {"attempt", "paused", "pauses", "pausedMs", "pauseReasons", "exclusionFlags"} <= set(trials.columns)
    assert not trials["exclusionReason"].isin(WAIVABLE_REASONS).any()
    waived_in = trials["included"] & trials["exclusionFlags"].fillna("").str.contains("paused|decoder_fallback")
    assert waived_in.any()
    table = pd.read_csv(out / "tables" / "exclusions.csv").set_index("reason")
    assert list(table.index) == list(EXCLUSION_REASONS)
    assert table.loc[["paused", "decoder_fallback"], "waived"].all() and not table.loc["practice", "waived"]
    assert (table.loc[["paused", "decoder_fallback"], "trials"] == 0).all()
    assert (table.loc[["paused", "decoder_fallback"], "matching"] > 0).all()
    text = (out / "report.md").read_text(encoding="utf-8")
    assert "ROBUSTNESS ANALYSIS" in text and "paused, decoder_fallback" in text
    assert f"Trials analysed only because a rule was waived: {int(waived_in.sum())}." in text
    with pytest.raises(SystemExit) as exc:  # only the waivable rules can be switched off
        main([*argv, "--include", "practice"])
    assert exc.value.code == 2


def test_report_applies_every_rule_by_default(interrupted_dir, tmp_path):
    out = tmp_path / "strict"
    assert main(["report", "--logs", str(interrupted_dir), "--out", str(out), "--offline", str(tmp_path / "x.csv")]) == 0
    table = pd.read_csv(out / "tables" / "exclusions.csv").set_index("reason")
    assert not table["waived"].any() and table.loc["paused", "trials"] > 0 and table.loc["decoder_fallback", "trials"] > 0
    text = (out / "report.md").read_text(encoding="utf-8")
    assert "ROBUSTNESS ANALYSIS" not in text and "Trials with a `pause` in their window:" in text
    assert "LLM-condition trials with decoder fallbacks:" in text
