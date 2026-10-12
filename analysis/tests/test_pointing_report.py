"""Theoretical pointing model, and the report / CLI end to end."""

import shutil

import numpy as np
import pandas as pd
import pytest

from fewkey_analysis.__main__ import main
from fewkey_analysis.design import DEFAULT_DISPLAY, DEFAULT_LAYOUT, screen_geometry
from fewkey_analysis.offline import FALLBACK_DECODER_ACCURACY, read_ambiguity
from fewkey_analysis.paths import AMBIGUITY_CSV, PHRASES_JSON
from fewkey_analysis.pointing import (
    SIGMA_GRID,
    hit_probabilities,
    layout_stats,
    load_phrases,
    next_per_word_table,
    predict_curves,
    sweet_spots,
)
from fewkey_analysis.report import write_report


@pytest.fixture(scope="module")
def curves():
    return predict_curves(next_per_word_table(None, None), load_phrases(PHRASES_JSON))


def test_hit_probability_and_wpm_fall_with_sigma(curves):
    for _, c in curves.groupby(["decoder", "keys"]):
        c = c.sort_values("sigmaDeg")
        assert (np.diff(c["pHitLetter"]) <= 1e-12).all()
        assert (np.diff(c["pHitControl"]) <= 1e-12).all()
        assert (np.diff(c["wpm"]) <= 1e-9).all()
        assert (c["kspcEff"].diff().dropna() >= -1e-12).all()


def test_bigger_keys_are_hit_more_often():
    sigma = np.array([2.0])
    p = {k: hit_probabilities(screen_geometry(1920, 1080, k), np.ones(k) / k, sigma, DEFAULT_DISPLAY)[0][0] for k in (3, 5, 8)}
    assert p[3] > p[5] > p[8]


def test_sweet_spot_moves_to_fewer_keys_as_sigma_grows(curves):
    spots = sweet_spots(curves)
    for decoder, s in spots.groupby("decoder"):
        assert s["sigmaFrom"].iloc[0] == SIGMA_GRID[0] and s["sigmaTo"].iloc[-1] == SIGMA_GRID[-1]
        assert s["keys"].iloc[-1] == 3, decoder  # large error: the biggest keys win
        assert list(s["keys"]) == sorted(s["keys"], reverse=True)  # K only decreases with σ
    first = spots.groupby("decoder")["keys"].first()
    assert first["ngram"] > 3  # small error: the n-gram's Next cost at K=3 dominates


def test_phrase_statistics_match_ambiguity_csv():
    amb = read_ambiguity(AMBIGUITY_CSV)
    if amb is None:
        pytest.skip("ambiguity.csv not generated")
    phrases = load_phrases(PHRASES_JSON)
    rows = amb[amb["corpus"] == "phrases"].set_index("layout")
    for keys, layout in DEFAULT_LAYOUT.items():
        assert layout_stats(layout, phrases).same_key_rate == pytest.approx(rows.at[layout, "sameKeyRate"], rel=1e-6)


def test_next_table_falls_back_without_csvs():
    table = next_per_word_table(None, None)
    assert table[("llm", 3)] == FALLBACK_DECODER_ACCURACY[("acd-3", "llm")][1]
    assert not any(d == "unigram" for d, _ in table)


def test_report_end_to_end(synth_dir, tmp_path):
    out = tmp_path / "report"
    path = write_report(synth_dir, out, tmp_path / "missing_sim.csv", AMBIGUITY_CSV, PHRASES_JSON)
    text = path.read_text(encoding="utf-8")
    for heading in ("## 1. Data", "## 2. Metric cross-check", "## 3. Exclusions", "## 4. Entry rate", "## 5. Errors",
                    "## 7. Workload", "## 9. Entry-rate model", "## 10. Theoretical sweet spot", "## 11. Offline"):  # fmt: skip
        assert heading in text
    assert "SYNTHETIC DATA" in text and "**all fields agree**" in text
    assert "`offline_sim.csv` not found" in text
    for name in ("wpm", "errors", "rtlx", "speed_accuracy", "learning", "model_fit", "pointing_sweet_spot_study"):
        assert (out / "figures" / f"{name}.png").is_file() and (out / "figures" / f"{name}.svg").is_file()
    trials = pd.read_csv(out / "tables" / "trials.csv")
    assert {"included", "exclusionReason", "wpm", "sigmaDeg"} <= set(trials.columns)
    assert (trials["source"] != "aborted attempt").sum() == 5 * 57 + 2 * 19


def test_cli_pointing_and_offline(tmp_path):
    assert main(["pointing", "--out", str(tmp_path)]) == 0
    assert main(["offline", "--out", str(tmp_path)]) == 0
    assert (tmp_path / "pointing.md").is_file() and (tmp_path / "offline.md").is_file()
    assert (tmp_path / "tables" / "pointing_sweet_spot.csv").is_file()


def test_report_runs_on_pilot_sized_data(synth_dir, tmp_path):
    """STUDY_PROTOCOL §9: the report must run on pilot data (one participant, one session)."""
    pilot = tmp_path / "pilot"
    shutil.copytree(synth_dir / "P01" / "S1", pilot / "P01" / "S1")
    path = write_report(pilot, tmp_path / "out", tmp_path / "missing.csv", tmp_path / "missing.csv", PHRASES_JSON)
    text = path.read_text(encoding="utf-8")
    assert "## 4. Entry rate" in text and "## 9. Entry-rate model" in text
