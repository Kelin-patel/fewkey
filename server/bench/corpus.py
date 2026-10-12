"""Benchmark data: lexicon, bigrams, phrases, layouts and the n-gram baselines.

Built from ``data/raw`` with the same rules as ``web/tools/build-data.ts`` (ARCHITECTURE.md
section 2), so benchmark candidates match what the web decoders will see:

* lexicon: Norvig ``count_1w.txt``, ``[a-z]+`` only, one-letter words other than "a"/"i" dropped,
  top 50,000 by count, with ``count(cannot) = max(count_1w(cannot), count_2w(can not))``;
* bigrams: Norvig ``count_2w.txt`` case-folded and summed, ``<S> w`` mapped to the start token
  ``<s>``, kept only when both words are in the lexicon (or ``<s>``);
* phrases: MacKenzie and Soukoreff ``phrases2.txt``, ``strip().lower()``; a phrase is *eligible*
  when every word is in the lexicon (the study pool).
"""

from __future__ import annotations

import math
import re
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
RAW_DIR = REPO_ROOT / "data" / "raw"
LEXICON_SIZE = 50_000
#: Candidates per key code, most frequent first (docs/research/llm-decoding.md section 2: raising
#: the cap from 64 to 200 recovered only 0.2 pp of coverage and no top-1).
CANDIDATE_CAP = 64
START = "<s>"

#: Alphabetically constrained designs of Gong and Tarasewich (2005); ARCHITECTURE.md section 3.
LAYOUTS: dict[str, list[str]] = {
    "acd-3": ["abcdefg", "hijklmno", "pqrstuvwxyz"],
    "acd-5": ["abcd", "efghij", "klmno", "pqrs", "tuvwxyz"],
    "acd-8": ["abcd", "efg", "hijkl", "mn", "o", "pqrs", "tuv", "wxyz"],
}

_WORD = re.compile(r"[a-z]+")


@dataclass
class Corpus:
    #: Lexicon words, most frequent first.
    words: list[str]
    count: dict[str, int]
    #: Case-folded bigram counts, ``(prev, word)``; ``prev`` may be ``<s>``.
    bigram: dict[tuple[str, str], int]
    #: Sum of bigram counts per ``prev`` (``c(<s>)`` is the total of start bigrams).
    row_sum: dict[str, int]
    #: ``N``: total unigram count over the lexicon.
    total: int


def load_corpus(raw_dir: Path = RAW_DIR, size: int = LEXICON_SIZE) -> Corpus:
    unigrams: list[tuple[str, int]] = []
    with open(raw_dir / "count_1w.txt", encoding="utf-8") as f:
        for line in f:
            word, c = line.rstrip("\n").split("\t")
            if _WORD.fullmatch(word) and (len(word) > 1 or word in ("a", "i")):
                unigrams.append((word, int(c)))

    pairs: dict[tuple[str, str], int] = defaultdict(int)
    with open(raw_dir / "count_2w.txt", encoding="utf-8") as f:
        for line in f:
            key, c = line.rstrip("\n").split("\t")
            parts = key.lower().split(" ")
            if len(parts) == 2:
                pairs[(parts[0], parts[1])] += int(c)

    counts = dict(unigrams)
    if "cannot" in counts:
        counts["cannot"] = max(counts["cannot"], pairs.get(("can", "not"), 0))
    words = sorted(counts, key=lambda w: -counts[w])[:size]
    count = {w: counts[w] for w in words}

    bigram = {
        (p, w): c for (p, w), c in pairs.items() if w in count and (p == START or p in count)
    }
    row_sum: dict[str, int] = defaultdict(int)
    for (p, _), c in bigram.items():
        row_sum[p] += c
    return Corpus(words, count, bigram, dict(row_sum), sum(count.values()))


def load_phrases(lexicon: dict[str, int], path: Path = RAW_DIR / "phrases2.txt") -> tuple[list[str], list[str]]:
    """Return ``(all, eligible)`` phrases."""
    with open(path, encoding="utf-8") as f:
        phrases = [line.strip().lower() for line in f if line.strip()]
    eligible = [p for p in phrases if all(w in lexicon for w in p.split())]
    return phrases, eligible


class Keymap:
    def __init__(self, groups: Sequence[str]) -> None:
        self.group_of = {ch: str(i) for i, g in enumerate(groups) for ch in g}
        if sorted(self.group_of) != [chr(c) for c in range(ord("a"), ord("z") + 1)]:
            raise ValueError(f"groups must cover a-z exactly once: {groups}")

    def code(self, word: str) -> str:
        return "".join(self.group_of[ch] for ch in word)


def code_buckets(words: Sequence[str], keymap: Keymap) -> dict[str, list[str]]:
    """Key code -> words with that code, in the (frequency) order of ``words``."""
    buckets: dict[str, list[str]] = defaultdict(list)
    for w in words:
        buckets[keymap.code(w)].append(w)
    return buckets


class StupidBackoff:
    """Bigram stupid backoff (Brants et al. 2007), as in ARCHITECTURE.md section 8:
    ``S(w|p) = c(p,w)/c(p)`` if ``c(p,w) > 0`` else ``alpha * c(w)/N``, with alpha = 0.4.

    ``denominator`` picks ``c(p)``: ``"unigram"`` uses the count_1w count of ``p`` (Brants'
    definition), ``"rowsum"`` the sum of the stored bigram counts of ``p``. Norvig's count_2w is a
    truncated list, so the row sum is much smaller than the unigram count and the two choices trade
    seen bigrams against the unigram backoff differently. ``c(<s>)`` is the start-bigram total in
    both cases.
    """

    ALPHA = 0.4

    def __init__(self, corpus: Corpus, denominator: str = "unigram") -> None:
        if denominator not in ("unigram", "rowsum"):
            raise ValueError(denominator)
        self.corpus = corpus
        self.denominator = denominator

    def _context_count(self, prev: str) -> int:
        if prev == START or self.denominator == "rowsum":
            return self.corpus.row_sum.get(prev, 0)
        return self.corpus.count.get(prev, 0)

    def log_score(self, prev: str, word: str) -> float:
        c = self.corpus.bigram.get((prev, word), 0)
        denom = self._context_count(prev)
        if c > 0 and denom > 0:
            return math.log(c / denom)
        return math.log(self.ALPHA * self.corpus.count[word] / self.corpus.total)
