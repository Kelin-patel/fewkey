"""compute_trial_metrics vs the app's analyzeTrial (tests/golden/ts_golden.json)."""

import math

import pandas as pd
import pytest

from fewkey_analysis.design import LAYOUTS
from fewkey_analysis.metrics import (
    NUMERIC_FIELDS,
    TRIAL_METRIC_FIELDS,
    compute_trial_metrics,
    cross_check,
    edit_distance,
    msd_error_rate,
    percentile,
    same_value,
    words_per_minute,
)

ACD3 = LAYOUTS["acd-3"]


def _equal(a, b) -> bool:
    if a is None or (isinstance(a, float) and math.isnan(a)):
        return b is None or (isinstance(b, float) and math.isnan(b))
    if isinstance(a, str):
        return a == b
    return b is not None and a == pytest.approx(b, rel=1e-12, abs=1e-12)


def test_every_trial_case_matches_typescript(trial_cases, ts_golden):
    golden = {t["name"]: t["metrics"] for t in ts_golden["trials"]}
    assert len(golden) == len(trial_cases)
    for case in trial_cases:
        ours = compute_trial_metrics(case["phrase"], case["events"], case["groups"])
        ref = golden[case["name"]]
        bad = {f: (ours[f], ref[f]) for f in TRIAL_METRIC_FIELDS if not _equal(ours[f], ref[f])}
        assert not bad, f"{case['name']}: {bad}"


def test_synthetic_logged_metrics_are_what_the_app_computes(trial_cases, ts_golden):
    # The synthetic generator logs metrics computed before trial_end, as the runner does.
    golden = {t["name"]: t["metrics"] for t in ts_golden["trials"]}
    synthetic = [c for c in trial_cases if "logged" in c]
    assert len(synthetic) >= 9
    for case in synthetic:
        assert all(_equal(case["logged"][f], golden[case["name"]][f]) for f in TRIAL_METRIC_FIELDS)


def test_fix_a_key_error_rate_is_nan_without_letter_selections():
    events = [
        {"t": 0, "type": "trial_start"},
        {"t": 10, "type": "dwell", "ev": "select", "id": "ctl-next", "role": "next", "repeat": False},
        {"t": 11, "type": "noop", "action": "next", "reason": "no-keys"},
    ]
    m = compute_trial_metrics("no", events, ACD3)
    assert m["letterSelections"] == 0 and m["keyErrors"] == 0
    assert math.isnan(m["keyErrorRate"])


def test_fix_b_tracking_tail_stops_before_trial_end():
    events = [
        {"t": 0, "type": "trial_start"},
        {"t": 100, "type": "p", "v": 1},
        {"t": 200, "type": "p", "v": 0},
        {"t": 300, "type": "p", "v": 1},
        {"t": 400, "type": "p", "v": 0},
        {"t": 450, "type": "dwell", "ev": "enter", "id": "ctl-next", "role": "next"},
        {"t": 900, "type": "trial_end", "metrics": {}},
    ]
    # 200->300 and 400->450 (the last p holds until the last event before trial_end).
    assert compute_trial_metrics("no", events, ACD3)["trackingLostMs"] == 150
    assert compute_trial_metrics("no", events[:-1], ACD3)["trackingLostMs"] == 150


def test_wobbrock_reference_values():
    assert edit_distance("quickly", "qucehkly") == 3
    assert msd_error_rate("quickly", "qucehkly") == pytest.approx(37.5)
    assert words_per_minute("x" * 43, 20) == pytest.approx(25.2)


def test_percentile_is_numpy_type7():
    xs = [10, 100, 30, 40, 20]
    assert percentile(xs, 0.5) == 30
    assert percentile(xs, 0.95) == pytest.approx(88)
    assert math.isnan(percentile([], 0.5))


def test_cross_check_reports_mismatches_and_treats_nan_as_equal():
    logged = pd.DataFrame(
        [{"trial_id": "a", **{f: 1.0 for f in NUMERIC_FIELDS}, "presented": "x", "transcribed": "y", "top1Rate": None}]
    ).set_index("trial_id")
    recomputed = logged.copy()
    recomputed["top1Rate"] = math.nan
    recomputed.loc["a", "wpm"] = 2.0
    summary, detail = cross_check(logged, recomputed)
    assert summary.set_index("field").loc["wpm", "mismatches"] == 1
    assert summary["mismatches"].sum() == 1
    assert detail.iloc[0].to_dict() == {"trial_id": "a", "field": "wpm", "logged": 1.0, "recomputed": 2.0}
    assert same_value(None, math.nan) and not same_value(0.0, math.nan)
