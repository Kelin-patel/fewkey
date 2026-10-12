"""Shared fixtures. Model tests use tiny random-weight checkpoints on CPU in fp32.

* ``trl-internal-testing/tiny-Qwen3ForCausalLM``: the real Qwen byte-level BPE tokenizer (152k
  vocab, no BOS, so the EOS token is the document token), ~5 MB of weights.
* ``hf-internal-testing/tiny-random-LlamaForCausalLM``: SentencePiece tokenizer with a BOS token.

They are downloaded to the Hugging Face cache on first use; without network access and an empty
cache the model tests are skipped (with the reason shown by ``pytest -rs``).
"""

from __future__ import annotations

import os

import pytest

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

TINY_QWEN = "trl-internal-testing/tiny-Qwen3ForCausalLM"
TINY_LLAMA = "hf-internal-testing/tiny-random-LlamaForCausalLM"


def load_tiny(model_id: str, **kwargs):
    from fewkey_server.scorer import LMScorer

    try:
        return LMScorer(model_id, device="cpu", dtype="float32", **kwargs)
    except OSError as exc:  # not cached and no network
        pytest.skip(f"cannot load {model_id}: {exc}")


@pytest.fixture(scope="session")
def qwen_scorer():
    # A small chunk_tokens forces several forward passes per request, exercising chunking.
    return load_tiny(TINY_QWEN, chunk_tokens=7)


@pytest.fixture(scope="session")
def llama_scorer():
    return load_tiny(TINY_LLAMA, chunk_tokens=5)
