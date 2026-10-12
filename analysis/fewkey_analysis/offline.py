"""Offline decoder results written by the web tools (ARCHITECTURE §11).

* `offline_sim.csv` (`npm run simulate`): oracle-key replay of the eligible phrases per layout ×
  decoder. `top1` is the fraction of words ranked first, `meanRank` the mean 0-based rank (=
  expected Next presses per word), `hCtxBits` the mean surprisal of the intended word among its
  candidates (contextual ambiguity), WER with oracle and with decoded history.
* `ambiguity.csv` (`npm run ambiguity`): context-free ambiguity of each layout under unigram
  frequencies, on the lexicon and on the phrase words: DA@k, E[rank] (1-based), H(W|T) and KSPC
  under the Next model (keyboard-design.md §4.1).

Both files live in analysis/out/ (generated, not committed), so every reader tolerates their absence.
"""

from pathlib import Path

import pandas as pd

from .design import DEFAULT_LAYOUT

# offline_sim.csv of 2026-10-05 (SmolLM2-1.7B; docs/PROGRESS.md), used by the synthetic generator
# when the CSV is absent: (top1, meanRank) per (layout, decoder).
FALLBACK_DECODER_ACCURACY: dict[tuple[str, str], tuple[float, float]] = {
    ("acd-3", "ngram"): (0.7288, 1.1387),
    ("acd-3", "llm"): (0.8814, 0.3263),
    ("acd-5", "ngram"): (0.8979, 0.1857),
    ("acd-5", "llm"): (0.9534, 0.0736),
    ("acd-8", "ngram"): (0.9553, 0.0674),
    ("acd-8", "llm"): (0.9804, 0.0254),
}


def read_offline_sim(path: Path) -> pd.DataFrame | None:
    """offline_sim.csv, or None when it does not exist."""
    return pd.read_csv(path) if Path(path).is_file() else None


def read_ambiguity(path: Path) -> pd.DataFrame | None:
    """ambiguity.csv, or None when it does not exist."""
    return pd.read_csv(path) if Path(path).is_file() else None


def decoder_accuracy(offline: pd.DataFrame | None) -> dict[tuple[str, str], tuple[float, float]]:
    """(top1, meanRank) per (layout, decoder): from offline_sim.csv where present, else the fallback."""
    acc = dict(FALLBACK_DECODER_ACCURACY)
    if offline is not None:
        for r in offline.itertuples(index=False):
            acc[(r.layout, r.decoder)] = (float(r.top1), float(r.meanRank))
    return acc


def summary_table(offline: pd.DataFrame) -> pd.DataFrame:
    """The study layouts' offline decoder results, one row per layout × decoder."""
    cols = [
        "layout", "k", "decoder", "top1", "top3", "mrr", "meanRank", "hCtxBits",
        "werOraclePct", "werDecodedPct", "phraseAcc", "meanLatencyMs",
    ]  # fmt: skip
    study = offline[offline["layout"].isin(DEFAULT_LAYOUT.values())]
    return study[cols].sort_values(["k", "decoder"], ascending=[True, False]).reset_index(drop=True)


def ambiguity_table(ambiguity: pd.DataFrame) -> pd.DataFrame:
    """Context-free ambiguity of every layout, lexicon and phrase-word corpora side by side."""
    cols = ["layout", "k", "corpus", "da1", "da3", "eRank", "eNext", "hBits", "kspc", "sameKeyRate"]
    return ambiguity[cols].sort_values(["k", "layout", "corpus"]).reset_index(drop=True)
