from __future__ import annotations

import math

import pytest
import torch

from fewkey_server.config import DEFAULT_FORMAT
from fewkey_server.formatting import get_format
from fewkey_server.scorer import LMScorer, boundary_token_ids, is_boundary_text

CONTINUATIONS = [
    " water",
    " a",
    " antidisestablishmentarianism",
    " don't",
    " water",  # duplicate inside one request
    " hello world",
    " x",
    " understanding",
]


def reference_logprob(scorer: LMScorer, context: str, continuation: str, boundary: bool) -> float:
    """Unbatched, unpadded, full-sequence log-prob: an independent re-derivation of the score."""
    tok = scorer.tokenizer
    ctx = [scorer.doc_token_id] + (tok(context, add_special_tokens=False).input_ids if context else [])
    cont = tok(continuation, add_special_tokens=False).input_ids
    with torch.inference_mode():
        ids = torch.tensor([ctx + cont], device=scorer.model.device)
        logits = scorer.model(input_ids=ids).logits[0].float()
    lp = logits.log_softmax(-1)
    p = len(ctx)
    total = sum(lp[p - 1 + j, t].item() for j, t in enumerate(cont))
    if boundary:
        b = boundary_token_ids(tok, scorer.vocab_size)
        total += lp[p - 1 + len(cont), b].logsumexp(-1).item()
    return total


@pytest.mark.parametrize("which", ["qwen_scorer", "llama_scorer"])
@pytest.mark.parametrize("boundary", [True, False])
@pytest.mark.parametrize("context", ["", "The cat sat on the mat and looked at the"])
def test_batched_matches_unbatched(request, which, boundary, context):
    scorer: LMScorer = request.getfixturevalue(which)
    scorer.clear_cache()
    conts = CONTINUATIONS if context else [c.lstrip() for c in CONTINUATIONS]
    got = scorer.score_raw(context, conts, boundary=boundary).logprobs
    want = [reference_logprob(scorer, context, c, boundary) for c in conts]
    assert got == pytest.approx(want, abs=1e-3)
    assert got[0] == got[4]  # the duplicate is scored once and copied


@pytest.mark.parametrize("which", ["qwen_scorer", "llama_scorer"])
def test_boundary_term_is_a_finite_log_probability(request, which):
    scorer: LMScorer = request.getfixturevalue(which)
    with_b = scorer.score_raw("It was a", CONTINUATIONS, boundary=True).logprobs
    without = scorer.score_raw("It was a", CONTINUATIONS, boundary=False).logprobs
    for a, b in zip(with_b, without):
        term = a - b
        assert math.isfinite(term)
        assert term <= 1e-6


def test_cache_hits_and_lru_eviction(qwen_scorer: LMScorer):
    scorer = qwen_scorer
    scorer.clear_cache()
    first = scorer.score_raw("Hello", [" there", " world"])
    assert first.cache_hits == 0
    again = scorer.score_raw("Hello", [" world", " there", " friend"])
    assert again.cache_hits == 2
    assert again.logprobs[:2] == [first.logprobs[1], first.logprobs[0]]
    # The cache key includes the context and the boundary flag.
    assert scorer.score_raw("Goodbye", [" world"]).cache_hits == 0
    assert scorer.score_raw("Hello", [" world"], boundary=False).cache_hits == 0

    old_size = scorer.cache_size
    try:
        scorer.cache_size = 2
        scorer.clear_cache()
        scorer.score_raw("Hi", [" a", " b", " c"])
        assert scorer.cache_len == 2
        assert scorer.score_raw("Hi", [" a"]).cache_hits == 0  # oldest entry was evicted
        assert scorer.score_raw("Hi", [" c"]).cache_hits == 1
    finally:
        scorer.cache_size = old_size
        scorer.clear_cache()


def test_score_words_applies_the_configured_format(qwen_scorer: LMScorer):
    assert qwen_scorer.format_name == DEFAULT_FORMAT
    prime = get_format(DEFAULT_FORMAT).prime
    initial = qwen_scorer.score_words([], ["water"]).logprobs
    assert initial == qwen_scorer.score_raw(prime, ["Water"]).logprobs
    later = qwen_scorer.score_words(["i", "drink"], ["water", "i"]).logprobs
    assert later == qwen_scorer.score_raw(prime + "I drink", [" water", " I"]).logprobs


def test_empty_continuation_is_rejected(qwen_scorer: LMScorer):
    with pytest.raises(ValueError):
        qwen_scorer.score_raw("Hello", [" world", ""])


def test_document_token_falls_back_to_eos_without_bos(qwen_scorer, llama_scorer):
    assert qwen_scorer.tokenizer.bos_token_id is None
    assert qwen_scorer.doc_token_id == qwen_scorer.tokenizer.eos_token_id
    assert llama_scorer.doc_token_id == llama_scorer.tokenizer.bos_token_id


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        (" the", True),
        (".", True),
        ("\n", True),
        (",", True),
        ("7", True),
        ("<|endoftext|>", True),
        ("the", False),
        ("'t", False),
        ("’s", False),
        ("�", False),
        ("é", False),
        ("", False),
    ],
)
def test_is_boundary_text(text, expected):
    assert is_boundary_text(text) is expected


@pytest.mark.parametrize("which", ["qwen_scorer", "llama_scorer"])
def test_boundary_set_membership(request, which):
    scorer: LMScorer = request.getfixturevalue(which)
    tok = scorer.tokenizer
    b = set(boundary_token_ids(tok, scorer.vocab_size))
    assert tok.eos_token_id in b

    def single(text: str) -> int:
        ids = tok(text, add_special_tokens=False).input_ids
        assert len(ids) == 1, (text, ids)
        return ids[0]

    assert single(" the") in b  # word-initial (leading-space) tokens end the previous word
    assert single(".") in b
    if which == "qwen_scorer":  # byte-level BPE: a bare letter piece and an apostrophe piece
        assert single("s") not in b
        assert single("'t") not in b
    else:  # SentencePiece without a prefix space: "▁" pieces are boundaries, continuations not
        assert tok.convert_tokens_to_ids("s") not in b
        assert tok.convert_tokens_to_ids("'") not in b
