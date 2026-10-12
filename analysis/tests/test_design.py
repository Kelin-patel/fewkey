"""design.py twins vs the web app's TypeScript (tests/golden/ts_golden.json)."""

import json

import pytest

from fewkey_analysis.design import (
    DEFAULT_DISPLAY,
    decoder_labels,
    derive_seed,
    flatten_trials,
    generate_session_plan,
    mulberry32,
    screen_geometry,
    seeded_shuffle,
)
from fewkey_analysis.paths import PHRASES_JSON


def test_rng_is_bit_identical(ts_golden):
    for case in ts_golden["rng"]["mulberry32"]:
        rand = mulberry32(case["seed"])
        assert [rand() for _ in range(5)] == case["values"]
    for case in ts_golden["rng"]["deriveSeed"]:
        assert derive_seed(case["seed"], case["salt"]) == case["value"]
    for case in ts_golden["rng"]["seededShuffle"]:
        assert seeded_shuffle(range(10), case["seed"]) == case["values"]


def test_decoder_labels_match_protocol(ts_golden):
    for case in ts_golden["decoderLabels"]:
        assert decoder_labels(case["participant"]) == case["labels"]


def test_session_plans_match_protocol(ts_golden):
    eligible = json.loads(PHRASES_JSON.read_text(encoding="utf-8"))["eligible"]
    for case in ts_golden["plans"]:
        plan = generate_session_plan(f"P{case['participant']}", case["participant"], case["session"], eligible)
        rows = [
            [t["blockIndex"], t["conditionIndex"], t["condition"]["channel"], t["condition"]["keys"],
             t["condition"]["decoder"], t["condition"]["layoutId"], t["decoderLabel"], t["trial"]["index"],
             t["trial"]["phrase"], t["trial"]["practice"]]  # fmt: skip
            for t in flatten_trials(plan)
        ]
        assert rows == case["trials"], (case["participant"], case["session"])
        assert [[c["tlx"] for c in b["conditions"]] for b in plan["blocks"]] == case["tlx"]


def test_tlx_block_schedule():
    plan = generate_session_plan("P1", 1, 1, [f"p{i}" for i in range(60)], tlx="block")
    assert [[c["tlx"] for c in b["conditions"]] for b in plan["blocks"]] == [[False] * 5 + [True]] * 3


@pytest.mark.parametrize("keys", [3, 5, 8])
def test_geometry_matches_geometry_ts(ts_golden, keys):
    ref = next(g for g in ts_golden["geometry"] if g["keys"] == keys)
    geo = screen_geometry(1920, 1080, keys)

    def same(rect, d):
        return rect.x == pytest.approx(d["x"]) and rect.y == pytest.approx(d["y"]) and \
            rect.w == pytest.approx(d["w"]) and rect.h == pytest.approx(d["h"])  # fmt: skip

    assert all(same(r, d) for r, d in zip(geo.letters, ref["letters"], strict=True))
    assert all(same(r, d) for r, d in zip(geo.letter_hits, ref["letterHits"], strict=True))
    assert all(same(geo.controls[k], ref["controls"][k]) for k in ref["controls"])
    assert all(same(geo.control_hits[k], ref["controlHits"][k]) for k in ref["controlHits"])
    assert same(geo.text_panel, ref["textPanel"])
    summary = geo.summary(DEFAULT_DISPLAY)
    for k, v in summary.items():
        assert v == pytest.approx(ref["summary"][k])


def test_hit_rects_tile_their_bands():
    geo = screen_geometry(1920, 1080, 8)
    area = sum(r.w * r.h for r in geo.letter_hits)
    band_bottom = geo.letters[-1].y + geo.letters[-1].h
    assert area == pytest.approx(1920 * band_bottom)
    assert sum(r.w for r in geo.control_hits.values()) == pytest.approx(1920)
