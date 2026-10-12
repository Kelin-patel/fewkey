"""Tests for the benchmark helpers (bench/ is a script directory, not a package)."""

from __future__ import annotations

import math
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bench"))

from benchmark import evaluate, mcnemar_p, percentile, summarize, wilson, word_items  # noqa: E402
from corpus import START, Corpus, Keymap, StupidBackoff, code_buckets  # noqa: E402

GROUPS = ["abcdefghijklm", "nopqrstuvwxyz"]


def tiny_corpus() -> Corpus:
    count = {"the": 100, "tie": 10, "an": 50, "ax": 5, "mix": 20}
    bigram = {(START, "the"): 30, (START, "an"): 10, ("the", "tie"): 4}
    row_sum = {START: 40, "the": 4}
    return Corpus(sorted(count, key=lambda w: -count[w]), count, bigram, row_sum, sum(count.values()))


def test_stupid_backoff_matches_architecture_definition():
    corpus = tiny_corpus()
    unigram = StupidBackoff(corpus, "unigram")
    rowsum = StupidBackoff(corpus, "rowsum")
    # Seen bigram: c(p, w) / c(p), with c(p) = unigram count or bigram row sum.
    assert unigram.log_score("the", "tie") == pytest.approx(math.log(4 / 100))
    assert rowsum.log_score("the", "tie") == pytest.approx(math.log(4 / 4))
    # Sentence start: c(<s>) is the total of start bigrams under both definitions.
    assert unigram.log_score(START, "an") == pytest.approx(math.log(10 / 40))
    assert rowsum.log_score(START, "an") == pytest.approx(math.log(10 / 40))
    # Unseen: alpha * c(w) / N.
    assert unigram.log_score("the", "mix") == pytest.approx(math.log(0.4 * 20 / 185))
    with pytest.raises(ValueError):
        StupidBackoff(corpus, "other")


def test_keymap_and_buckets_keep_frequency_order():
    keymap = Keymap(GROUPS)
    assert keymap.code("the") == "100"
    buckets = code_buckets(tiny_corpus().words, keymap)
    assert buckets["001"] == ["mix"]
    assert buckets["01"] == ["an", "ax"]  # same code, most frequent first
    with pytest.raises(ValueError):
        Keymap(["abc"])


def test_evaluate_ranks_targets_among_same_code_words():
    corpus = tiny_corpus()
    items = word_items(["ax mix", "an"])
    assert items == [([], "ax"), (["ax"], "mix"), ([], "an")]
    prefer_rare = lambda _ctx, cands: [-corpus.count[w] for w in cands]  # noqa: E731
    # "ax" shares its code with the more frequent "an"; "mix" has a unique code (rank 0, unscored).
    assert evaluate(items, corpus, GROUPS, prefer_rare) == [0, 0, 1]
    s = summarize([0, 0, 1, -1])
    assert (s["top1"], s["top5"], s["coverage"]) == (0.5, 0.75, 0.75)


def test_statistics_helpers():
    assert mcnemar_p([0, 1, 0], [0, 1, 0]) == 1.0
    # 5 discordant pairs, all favouring a: two-sided exact p = 2 / 2**5.
    assert mcnemar_p([0] * 5 + [1], [1] * 5 + [1]) == pytest.approx(2 / 32)
    lo, hi = wilson(0.5, 100)
    assert (round(lo, 3), round(hi, 3)) == (0.404, 0.596)
    assert percentile([1, 2, 3, 4, 5], 50) == 3
    assert percentile([1, 2, 3, 4, 5], 95) == pytest.approx(4.8)
