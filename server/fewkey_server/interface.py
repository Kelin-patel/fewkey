"""The scorer interface the HTTP layer depends on.

Kept free of torch imports so the API (and its tests, which use a fake scorer) can be loaded
without the model stack.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol


@dataclass(frozen=True)
class ScoreResult:
    #: One natural-log probability per requested continuation, in request order.
    logprobs: list[float]
    #: How many of the requested continuations were answered from the LRU cache.
    cache_hits: int
    #: Wall-clock time spent inside the scorer (waiting for the lock included).
    elapsed_ms: float


class Scorer(Protocol):
    @property
    def model_name(self) -> str: ...

    @property
    def device(self) -> str: ...

    @property
    def dtype(self) -> str: ...

    @property
    def format_name(self) -> str: ...

    def score_words(self, context_words: Sequence[str], candidates: Sequence[str]) -> ScoreResult:
        """Score lowercase candidate words as the next word after lowercase context words."""
        ...

    def score_raw(
        self, context: str, continuations: Sequence[str], boundary: bool = True
    ) -> ScoreResult:
        """Score raw continuation strings after a raw context string (no formatting)."""
        ...
