"""Batched log-probability scoring of word continuations with a causal language model.

Algorithm: docs/research/llm-decoding.md section 3. For a context ``c`` and a continuation ``w``
(e.g. ``" water"``)::

    S(w | c) = sum_j log P(t_j | <doc> c, t_<j)                      # tokens of w
             + log sum_{b in B} P(b | <doc> c, t_1..t_n)             # end-of-word ("boundary") term

``B`` is the set of vocabulary tokens that cannot continue a word: tokens whose decoded text starts
with a non-letter (space, punctuation, newline, digit...) plus EOS. Apostrophes are *not*
boundaries, so ``"don"`` is not counted as complete when the model continues with ``"'t"``. The
boundary term turns ``S`` into the probability that the word is exactly ``w``, which penalises
prefixes of longer words (``"the"`` vs ``"the|re"``).

Implementation: one packed sequence per forward pass ("tree attention")
------------------------------------------------------------------------
The context is tokenised once and every continuation separately (both without special tokens). With
byte-level BPE tokenizers (SmolLM2, Qwen, GPT-2) a leading-space word never merges across that seam,
so this equals tokenising the joined string. A chunk of candidates is then scored in a single row::

    tokens     <doc> c1 c2 c3 | a1 a2 | b1 | d1 d2 d3 ...
    positions    0   1  2  3  |  4  5 |  4 |  4  5  6
    attends to   causal       | ctx + own earlier tokens

The 4-D boolean attention mask lets every candidate token see the context and its own earlier
tokens only, and explicit ``position_ids`` restart at ``len(context)`` for every candidate, so each
candidate's log-probabilities are exactly those of the separate sequence ``context + candidate``.
Compared with one right-padded row per candidate (the sketch in the research report), this computes
the shared context once and wastes nothing on padding. That matters on this hardware: a 1.7B model
spends ~250 ms on 200 rows x 16 tokens but ~30 ms on the ~450 packed tokens of the same request.
It also minimises the number of forward passes, each of which costs ~16-20 ms of Python/op-dispatch
overhead on the RTX 5070 Ti Laptop regardless of size (server/BENCHMARK.md).

``logits_to_keep`` projects only the last context position (which predicts every candidate's first
token) and the candidate positions (which predict the following token or the boundary). Chunks hold
at most ``chunk_tokens`` candidate tokens (default 1024, i.e. a few hundred words), further limited
so that the fp32 logits stay within ``MAX_LOGIT_ELEMENTS``.

Results are memoised in an LRU cache keyed by ``(context, continuation, boundary)``; one lock
serialises model access and cache updates (one model, one request at a time).
"""

from __future__ import annotations

import logging
import threading
import time
from collections import OrderedDict
from collections.abc import Sequence

import torch
from transformers import AutoModelForCausalLM, AutoTokenizer, PreTrainedTokenizerBase

from .config import DEFAULT_FORMAT, resolve_device, resolve_dtype
from .formatting import FormatSpec, format_words, get_format
from .interface import ScoreResult

log = logging.getLogger(__name__)

#: Characters that continue a word even though they are not letters (ASCII and typographic
#: apostrophes for contractions; U+FFFD is what a partial UTF-8 byte token decodes to, i.e. the
#: first byte of a multi-byte character, which is usually a letter in some script).
WORD_CONTINUING_NON_LETTERS = frozenset("'’�")

DEFAULT_CHUNK_TOKENS = 1024
DEFAULT_CACHE_SIZE = 200_000
#: Cap on (kept positions x vocabulary) per forward pass: 2**27 fp32 logits = 512 MiB, plus the
#: same again for the log-sum-exp temporaries. Binds for Qwen's 152k vocabulary (~880 tokens).
MAX_LOGIT_ELEMENTS = 2**27


def is_boundary_text(text: str) -> bool:
    """True when a token whose decoded text is ``text`` cannot continue the current word."""
    if not text:
        return False
    first = text[0]
    return not first.isalpha() and first not in WORD_CONTINUING_NON_LETTERS


def boundary_token_ids(tokenizer: PreTrainedTokenizerBase, vocab_size: int) -> list[int]:
    """Ids (``< vocab_size``) of tokens that end a word, plus EOS.

    Each token is decoded after an anchor token ("a"): decoding a token on its own would hide its
    leading space with SentencePiece-style decoders, which strip the space of the first token.
    """
    anchor = tokenizer("a", add_special_tokens=False).input_ids
    anchor_text = tokenizer.decode(anchor, clean_up_tokenization_spaces=False)
    n = min(len(tokenizer), vocab_size)
    texts = tokenizer.batch_decode(
        [anchor + [i] for i in range(n)],
        skip_special_tokens=False,
        clean_up_tokenization_spaces=False,
    )
    ids = {
        i
        for i, text in enumerate(texts)
        if text.startswith(anchor_text) and is_boundary_text(text[len(anchor_text) :])
    }
    if tokenizer.eos_token_id is not None:
        ids.add(int(tokenizer.eos_token_id))
    return sorted(ids)


class LMScorer:
    """Scores word continuations with a Hugging Face causal LM. Thread-safe."""

    def __init__(
        self,
        model_id: str,
        device: str | None = None,
        dtype: str | None = None,
        format_name: str = DEFAULT_FORMAT,
        chunk_tokens: int = DEFAULT_CHUNK_TOKENS,
        cache_size: int = DEFAULT_CACHE_SIZE,
    ) -> None:
        if chunk_tokens < 1:
            raise ValueError("chunk_tokens must be >= 1")
        self._device = resolve_device(device)
        self._dtype = resolve_dtype(dtype, self._device)
        self._format: FormatSpec = get_format(format_name)
        self._model_name = model_id
        self.cache_size = cache_size

        t0 = time.perf_counter()
        self.tokenizer = AutoTokenizer.from_pretrained(model_id)
        self.model = AutoModelForCausalLM.from_pretrained(
            model_id,
            dtype=getattr(torch, self._dtype),
            attn_implementation="sdpa",  # the packed mask needs SDPA (no flash-attn wheels for cp314)
            device_map=self._device,
        ).eval()
        self.load_seconds = time.perf_counter() - t0

        tok = self.tokenizer
        # Document-start token: BOS, or EOS for models trained without BOS (Qwen uses
        # <|endoftext|> as the document separator); see llm-decoding.md section 3.
        doc = tok.bos_token_id if tok.bos_token_id is not None else tok.eos_token_id
        if doc is None:
            raise ValueError(f"{model_id}: tokenizer has neither a BOS nor an EOS token")
        self.doc_token_id = int(doc)
        self.vocab_size = int(self.model.get_output_embeddings().weight.shape[0])
        self.chunk_tokens = max(1, min(chunk_tokens, MAX_LOGIT_ELEMENTS // self.vocab_size - 1))
        self._boundary_ids = torch.tensor(
            boundary_token_ids(tok, self.vocab_size), dtype=torch.long, device=self._device
        )

        self._lock = threading.Lock()
        self._cache: OrderedDict[tuple[str, str, bool], float] = OrderedDict()

    # -- Scorer protocol ---------------------------------------------------------------------

    @property
    def model_name(self) -> str:
        return self._model_name

    @property
    def device(self) -> str:
        return self._device

    @property
    def dtype(self) -> str:
        return self._dtype

    @property
    def format_name(self) -> str:
        return self._format.name

    @property
    def boundary_size(self) -> int:
        return int(self._boundary_ids.numel())

    def score_words(self, context_words: Sequence[str], candidates: Sequence[str]) -> ScoreResult:
        """``log P(word, then end-of-word | committed words)`` under the configured format."""
        context, continuations = format_words(self._format, context_words, candidates)
        return self.score_raw(context, continuations, boundary=True)

    def score_raw(
        self, context: str, continuations: Sequence[str], boundary: bool = True
    ) -> ScoreResult:
        """Score each continuation string after ``<doc> + context`` (no formatting applied)."""
        if any(not c for c in continuations):
            raise ValueError("continuations must be non-empty strings")
        t0 = time.perf_counter()
        with self._lock:
            results: list[float | None] = []
            missing: dict[str, None] = {}  # insertion-ordered set of uncached continuations
            for cont in continuations:
                cached = self._cache.get((context, cont, boundary))
                if cached is None:
                    missing[cont] = None
                else:
                    self._cache.move_to_end((context, cont, boundary))
                results.append(cached)
            cache_hits = sum(r is not None for r in results)
            if missing:
                todo = list(missing)
                fresh = dict(zip(todo, self._score_uncached(context, todo, boundary), strict=True))
                for cont, value in fresh.items():
                    self._cache[(context, cont, boundary)] = value
                while len(self._cache) > self.cache_size:
                    self._cache.popitem(last=False)
                results = [fresh[c] if r is None else r for c, r in zip(continuations, results)]
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return ScoreResult([float(r) for r in results], cache_hits, elapsed_ms)

    # -- maintenance -------------------------------------------------------------------------

    def clear_cache(self) -> None:
        with self._lock:
            self._cache.clear()

    @property
    def cache_len(self) -> int:
        return len(self._cache)

    def warm_up(self) -> float:
        """Run representative requests once (CUDA context, cuBLAS handles, allocator), then clear
        the cache. Returns the seconds spent."""
        t0 = time.perf_counter()
        context = ["the", "quick", "brown", "fox", "jumped", "over", "the", "lazy", "dog", "and"]
        stems = ["ran", "sat", "slept", "went", "barked", "stayed", "looked", "waited"]
        self.score_words([], stems)
        for n in (16, 64, 200, 600):  # one decode up to a K=3 prefetch (ARCHITECTURE.md section 8)
            self.score_words(context, [f"{stems[i % len(stems)]}{i}" for i in range(n)])
        if self._device.startswith("cuda"):
            torch.cuda.synchronize()
        self.clear_cache()
        return time.perf_counter() - t0

    # -- core --------------------------------------------------------------------------------

    @torch.inference_mode()
    def _score_uncached(self, context: str, continuations: list[str], boundary: bool) -> list[float]:
        tok = self.tokenizer
        ctx_ids = [self.doc_token_id] + (
            tok(context, add_special_tokens=False).input_ids if context else []
        )
        cont_ids: list[list[int]] = tok(list(continuations), add_special_tokens=False).input_ids
        out: list[float] = []
        chunk: list[list[int]] = []
        n_tokens = 0
        for ids in cont_ids:
            if chunk and n_tokens + len(ids) > self.chunk_tokens:
                out += self._score_packed(ctx_ids, chunk, boundary)
                chunk, n_tokens = [], 0
            chunk.append(ids)
            n_tokens += len(ids)
        out += self._score_packed(ctx_ids, chunk, boundary)
        return out

    def _score_packed(self, ctx_ids: list[int], conts: list[list[int]], boundary: bool) -> list[float]:
        dev = self._device
        p = len(ctx_ids)
        n = len(conts)
        lengths = torch.tensor([len(c) for c in conts], device=dev)
        t = int(sum(len(c) for c in conts))
        ids = torch.tensor(ctx_ids + [x for c in conts for x in c], dtype=torch.long, device=dev)

        owner = torch.repeat_interleave(torch.arange(n, device=dev), lengths)  # candidate of each token
        starts = torch.cumsum(lengths, 0) - lengths  # offset of each candidate among the t tokens
        within = torch.arange(t, device=dev) - starts[owner]  # index j of each token in its word
        positions = torch.cat([torch.arange(p, device=dev), p + within])
        segment = torch.cat([torch.full((p,), -1, device=dev), owner])  # -1 marks the context
        idx = torch.arange(p + t, device=dev)
        causal = idx.unsqueeze(0) <= idx.unsqueeze(1)  # [query, key]
        visible = (segment.unsqueeze(0) == -1) | (segment.unsqueeze(0) == segment.unsqueeze(1))
        mask = (causal & visible)[None, None]  # (1, 1, p+t, p+t), True = may attend

        # Kept row r is packed position p-1+r: row 0 (the last context token) predicts every first
        # token, row starts[k]+j predicts token j of candidate k for j >= 1, and row
        # starts[k]+len(k) (its last token) predicts the boundary.
        logits = self.model(
            input_ids=ids.unsqueeze(0),
            attention_mask=mask,
            position_ids=positions.unsqueeze(0),
            logits_to_keep=t + 1,
            use_cache=False,
        ).logits[0].float()  # (t+1, vocab)
        log_norm = logits.logsumexp(-1)
        predictor = torch.where(within == 0, 0, starts[owner] + within)
        token_lp = logits[predictor, ids[p:]] - log_norm[predictor]
        total = torch.zeros(n, device=dev, dtype=token_lp.dtype).index_add_(0, owner, token_lp)
        if boundary:
            last = starts + lengths
            total += logits[last][:, self._boundary_ids].logsumexp(-1) - log_norm[last]
        return total.tolist()
