"""Mixed models, contrasts and the entry-rate model."""

import math

import numpy as np
import pandas as pd
import pytest

from fewkey_analysis.design import screen_geometry
from fewkey_analysis.load import analysis_trials
from fewkey_analysis.model import fit_mechanistic, run_model, trial_fitts_id
from fewkey_analysis.offline import read_offline_sim
from fewkey_analysis.paths import OFFLINE_SIM_CSV
from fewkey_analysis.stats import describe, emmeans, fit_mixed, fixed_formula, keys_contrasts, logit_rate, mean_ci


@pytest.fixture(scope="module")
def six(synth_six):
    return analysis_trials(synth_six)


@pytest.fixture(scope="module")
def wpm_fit(six):
    return fit_mixed(six, "logWpm", "wpm")


def test_mean_ci_matches_t_interval():
    n, m, sd, lo, hi = mean_ci([1.0, 2.0, 3.0, 4.0])
    assert (n, m) == (4, 2.5)
    assert sd == pytest.approx(1.2909944)
    assert hi - m == pytest.approx(3.182446 * 1.2909944 / 2, rel=1e-5)
    assert math.isnan(mean_ci([1.0])[3])


def test_descriptives_average_participant_means_and_respect_bounds(six):
    d = describe(six, ["wpm", "keyErrorRate"])
    cell = d[(d.channel == "gaze") & (d["keys"] == 3) & (d.decoder == "llm") & (d.measure == "wpm")].iloc[0]
    by_participant = six.query("channel == 'gaze' and keys == 3 and decoder == 'llm'").groupby("participant")["wpm"].mean()
    assert cell["n"] == 6 and cell["mean"] == pytest.approx(by_participant.mean())
    assert (d["ciLow"].dropna() >= 0).all()


def test_formula_drops_single_level_factors(six):
    formula, factors = fixed_formula(six[six["decoder"] == "llm"], "logWpm")
    assert "decoder" not in formula and factors == ["channel", "keys", "session"]


def test_lmm_recovers_the_keys_by_channel_interaction(wpm_fit):
    assert wpm_fit.converged and wpm_fit.structure == "(1|participant) + (1|phrase)"
    means = emmeans(wpm_fit, ["channel", "keys"]).set_index(["channel", "keys"])["estimate"]
    # Synthetic truth: gaze is fastest with the large K=3 keys, the mouse with the K=8 keyboard.
    assert means[("gaze", 3)] > means[("gaze", 8)]
    assert means[("mouse", 8)] > means[("mouse", 3)]
    assert means["mouse"].mean() > means["head"].mean() > means["gaze"].mean()


def test_keys_contrasts_are_holm_adjusted_per_cell(wpm_fit):
    c = keys_contrasts(wpm_fit)
    assert len(c) == 3 * 2 * 3
    assert (c["pHolm"] >= c["p"] - 1e-12).all()
    for _, family in c.groupby(["channel", "decoder"]):
        smallest = family["p"].min()
        assert family.loc[family["p"].idxmin(), "pHolm"] == pytest.approx(min(1.0, 3 * smallest))


def test_logit_rate_is_the_empirical_logit():
    out = logit_rate(pd.Series([0, 5, 12]), pd.Series([10, 10, 10]))
    assert out.iloc[0] == pytest.approx(math.log(0.5 / 10.5))
    assert out.iloc[1] == pytest.approx(0.0)
    assert out.iloc[2] == pytest.approx(math.log(10.5 / 0.5))  # counts above n are clipped
    assert math.isnan(logit_rate(pd.Series([0]), pd.Series([0])).iloc[0])


def test_mechanistic_fit_recovers_known_parameters():
    rng = np.random.default_rng(1)
    rows = []
    truth = {"mouse": (0.3, 0.1, 0.4), "gaze": (0.6, 0.02, 1.2)}
    for channel, (a, b, v) in truth.items():
        kspc, fid, wpc = rng.uniform(1.0, 1.5, 300), rng.uniform(0.5, 2.0, 300), 1 / rng.uniform(4.0, 7.0, 300)
        wpm = 12 / (kspc * (a + b * fid + 0.95) + v * wpc) * rng.lognormal(0, 0.01, 300)
        rows.append(pd.DataFrame({"channel": channel, "kspc": kspc, "fittsId": fid, "tDwell": 0.95, "wordsPerChar": wpc,
                                  "wpm": wpm}))  # fmt: skip
    params = fit_mechanistic(pd.concat(rows)).set_index("channel")
    for channel, expected in truth.items():
        est = params.loc[channel, ["a", "b", "v"]].to_numpy(float)
        se = params.loc[channel, ["seA", "seB", "seV"]].to_numpy(float)
        assert (np.abs(est - expected) < 3 * se).all(), (channel, est, se)


def test_fitts_id_of_a_trial():
    geo = screen_geometry(1920, 1080, 3)
    start = (960.0, 540.0)
    events = [
        {"t": 0, "type": "trial_start"},
        {"t": 1, "type": "dwell", "ev": "select", "role": "letter", "index": 0},
        {"t": 2, "type": "dwell", "ev": "select", "role": "letter", "index": 0, "repeat": True},
        {"t": 3, "type": "dwell", "ev": "select", "role": "accept"},
    ]
    k0, acc = geo.letters[0], geo.controls["accept"]
    expected = [
        math.log2(math.hypot(k0.cx - 960, k0.cy - 540) / k0.min_side + 1),
        0.0,
        math.log2(math.hypot(acc.cx - k0.cx, acc.cy - k0.cy) / acc.min_side + 1),
    ]
    assert trial_fitts_id(events, geo, start) == pytest.approx(np.mean(expected))


def test_entry_rate_model_runs_and_beats_the_baseline(synth_six, six):
    m = run_model(six, synth_six.events, read_offline_sim(OFFLINE_SIM_CSV))
    assert m.mechanistic["ok"].all() and (m.mechanistic["b"] > -0.5).all()
    cv = m.cv.set_index("model")
    assert cv["folds"].eq(6).all() and np.isfinite(cv["rmseWpm"]).all()
    assert cv.at["mechanistic", "r2"] > cv.at["cell means (baseline)", "r2"]
    spot = m.sweet_spot
    assert len(spot) == 18 and spot.groupby(["channel", "decoder"])["best_observedWpm"].sum().eq(1).all()
    coef = m.linear.set_index("term")["estimate"]
    assert coef["logSizeRatio"] > 0  # bigger keys relative to the pointing error are faster
