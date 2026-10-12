"""Theoretical sweet spot: predicted entry rate vs pointing error σ for each K and decoder
(keyboard-design.md §2.1 and §4.3; ARCHITECTURE §11 "Pointing simulation").

Geometry is the app's real layout at 1920×1080 (design.screen_geometry, the twin of
geometry.ts) on a 15.6" panel (55.6 px/cm) viewed from 60 cm. For a per-axis Gaussian pointing
error σ aimed at a target's centre, a selection lands on its hit rect (w × h) with probability

    P(hit) = erf(w / (2√2σ)) · erf(h / (2√2σ)),

averaged over the letter keys with weights equal to how often each key is needed in the phrase
set, and taken for the Accept/Next controls. Each word of mean length L̄ needs L̄ letter
selections, one Accept and E[Next] Next presses (E[Next] = mean 0-based rank of the intended word:
`offline_sim.csv` meanRank for the n-gram and LLM decoders, `ambiguity.csv` eNext of the phrase
words for a context-free unigram decoder). A miss is a wrong selection that costs a Delete plus a
new attempt, so an intended selection with hit probability p costs 1/p attempts and (1 − p)/p
Deletes. Times per selection (s):

    new key      lock-on + a + b·ID + dwell      (ID = Fitts log2(A/W + 1) on the real layout)
    repeat key   refractory + dwell              (consecutive letters on the same key)

and WPM = 12 · (L̄ + 1) / (time per word). The defaults a = 0.25 s and b = 0.10 s/bit are generic
pointing constants; `report` refits them per channel (model.py) and can pass them in.
"""

import json
import math
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd

from .design import (
    DEFAULT_DISPLAY,
    DEFAULT_LAYOUT,
    DWELL_DEFAULTS,
    KEY_COUNTS,
    LAYOUTS,
    Display,
    Keymap,
    ScreenGeometry,
    hit_probability,
    px_to_deg,
    screen_geometry,
)
from .offline import decoder_accuracy

SIGMA_GRID = np.round(np.arange(0.5, 6.0 + 1e-9, 0.05), 3)
FALLBACK_WORD_LENGTH = 4.4  # mean word length of the eligible phrases (2596 words)


@dataclass(frozen=True)
class Timing:
    lock_on_s: float = DWELL_DEFAULTS["lockOnMs"] / 1000
    dwell_s: float = DWELL_DEFAULTS["dwellMs"] / 1000
    refractory_s: float = DWELL_DEFAULTS["refractoryMs"] / 1000
    move_a_s: float = 0.25
    move_b_s: float = 0.10


@dataclass(frozen=True)
class LayoutStats:
    """Phrase-set statistics of one layout: key weights, same-key rate and mean word length."""

    key_weights: np.ndarray
    same_key_rate: float
    mean_word_length: float


def layout_stats(layout_id: str, phrases: list[str] | None) -> LayoutStats:
    groups = LAYOUTS[layout_id]
    if not phrases:
        k = len(groups)
        return LayoutStats(np.full(k, 1 / k), 1 / k, FALLBACK_WORD_LENGTH)
    keymap = Keymap(groups)
    words = [w for p in phrases for w in p.split()]
    codes = [keymap.code(w) for w in words]
    counts = np.bincount([g for c in codes for g in c], minlength=len(groups)).astype(float)
    pairs = [(a, b) for c in codes for a, b in zip(c, c[1:])]
    return LayoutStats(
        key_weights=counts / counts.sum(),
        same_key_rate=sum(a == b for a, b in pairs) / len(pairs),
        mean_word_length=float(np.mean([len(w) for w in words])),
    )


def _deg(px: float, display: Display) -> float:
    return float(px_to_deg(px, display))


def fitts_ids(geometry: ScreenGeometry, weights: np.ndarray) -> tuple[float, float]:
    """(mean ID of a move between different letter keys, mean ID of a move letter -> Accept)."""
    letters, accept = geometry.letters, geometry.controls["accept"]

    def fid(a, b) -> float:
        return math.log2(math.hypot(a.cx - b.cx, a.cy - b.cy) / b.min_side + 1)

    pair_w = np.outer(weights, weights)
    np.fill_diagonal(pair_w, 0.0)
    ids = np.array([[fid(a, b) if i != j else 0.0 for j, b in enumerate(letters)] for i, a in enumerate(letters)])
    letter_id = float((ids * pair_w).sum() / pair_w.sum())
    control_id = float(sum(w * fid(a, accept) for w, a in zip(weights, letters)))
    return letter_id, control_id


def hit_probabilities(geometry: ScreenGeometry, weights: np.ndarray, sigma: np.ndarray, display: Display):
    """(P(hit) of the letter keys, weighted by use; P(hit) of Accept/Next) for every σ."""
    letter = sum(
        w * hit_probability(_deg(r.w, display), _deg(r.h, display), sigma) for w, r in zip(weights, geometry.letter_hits)
    )
    acc = geometry.control_hits["accept"]
    control = hit_probability(_deg(acc.w, display), _deg(acc.h, display), sigma)
    return np.asarray(letter), np.asarray(control)


def predict_curves(
    next_per_word: dict[tuple[str, int], float],
    phrases: list[str] | None,
    *,
    sigma: np.ndarray = SIGMA_GRID,
    timing: Timing = Timing(),
    viewport: tuple[int, int] = (1920, 1080),
    display: Display = DEFAULT_DISPLAY,
) -> pd.DataFrame:
    """Predicted WPM for every (decoder, K) in `next_per_word` (E[Next] per word) and σ."""
    rows = []
    for (decoder, keys), n_next in next_per_word.items():
        geometry = screen_geometry(*viewport, keys)
        stats = layout_stats(DEFAULT_LAYOUT[keys], phrases)
        letter_id, control_id = fitts_ids(geometry, stats.key_weights)
        p_l, p_c = hit_probabilities(geometry, stats.key_weights, sigma, display)
        t_new = timing.lock_on_s + timing.move_a_s + timing.move_b_s * letter_id + timing.dwell_s
        t_repeat = timing.refractory_s + timing.dwell_s
        r = stats.same_key_rate
        letters_per_word = stats.mean_word_length
        t_letter = (1 - r) * t_new + r * t_repeat
        t_control = timing.lock_on_s + timing.move_a_s + timing.move_b_s * control_id + timing.dwell_s
        controls_per_word = 1 + n_next
        time_word = letters_per_word * (t_letter + (1 - p_l) * t_control) / p_l + controls_per_word * t_control * (
            2 - p_c
        ) / p_c
        selections_word = letters_per_word * (2 - p_l) / p_l + controls_per_word * (2 - p_c) / p_c
        chars_word = letters_per_word + 1
        for i, s in enumerate(sigma):
            rows.append(
                {
                    "decoder": decoder,
                    "keys": keys,
                    "sigmaDeg": float(s),
                    "pHitLetter": float(p_l[i]),
                    "pHitControl": float(p_c[i]),
                    "nextPerWord": n_next,
                    "kspcEff": float(selections_word[i] / chars_word),
                    "secPerWord": float(time_word[i]),
                    "wpm": float(12 * chars_word / time_word[i]),
                }
            )
    return pd.DataFrame(rows)


def next_per_word_table(offline: pd.DataFrame | None, ambiguity: pd.DataFrame | None) -> dict[tuple[str, int], float]:
    """E[Next] per word for each decoder × K: n-gram and LLM from the offline simulation (or its
    recorded fallback values), context-free unigram from ambiguity.csv when present."""
    table = {}
    accuracy = decoder_accuracy(offline)
    if ambiguity is not None:
        phr = ambiguity[ambiguity["corpus"] == "phrases"].set_index("layout")
        for keys, layout in DEFAULT_LAYOUT.items():
            if layout in phr.index:
                table[("unigram", keys)] = float(phr.at[layout, "eNext"])
    for decoder in ("ngram", "llm"):
        for keys, layout in DEFAULT_LAYOUT.items():
            table[(decoder, keys)] = accuracy[(layout, decoder)][1]
    return table


def sweet_spots(curves: pd.DataFrame) -> pd.DataFrame:
    """The σ ranges over which each K gives the highest predicted WPM, per decoder."""
    rows = []
    for decoder, d in curves.groupby("decoder", sort=False):
        wide = d.pivot(index="sigmaDeg", columns="keys", values="wpm")
        best = wide.idxmax(axis=1)
        start = None
        for i, (s, k) in enumerate(best.items()):
            if start is None:
                start, current = s, k
            if k != current:
                rows.append({"decoder": decoder, "keys": current, "sigmaFrom": start, "sigmaTo": best.index[i - 1]})
                start, current = s, k
        rows.append({"decoder": decoder, "keys": current, "sigmaFrom": start, "sigmaTo": best.index[-1]})
    out = pd.DataFrame(rows)
    out["keys"] = out["keys"].astype(int)
    return out


def hit_table(phrases: list[str] | None, sigmas=(0.5, 1.0, 2.0, 3.0, 4.0), display: Display = DEFAULT_DISPLAY) -> pd.DataFrame:
    """P(hit) of the letter keys and the controls at a few σ (cf. keyboard-design.md §2.1)."""
    rows = []
    for keys in KEY_COUNTS:
        geometry = screen_geometry(1920, 1080, keys)
        weights = layout_stats(DEFAULT_LAYOUT[keys], phrases).key_weights
        p_l, p_c = hit_probabilities(geometry, weights, np.array(sigmas, dtype=float), display)
        hit = geometry.letter_hits[0]
        rows.append(
            {
                "target": f"K={keys} letter key",
                "hitRectDeg": f"{_deg(hit.w, display):.1f} x {_deg(hit.h, display):.1f}",
                **{f"sigma={s:g}deg": float(p) for s, p in zip(sigmas, p_l)},
            }
        )
    acc = screen_geometry(1920, 1080, 3).control_hits["accept"]
    rows.append(
        {"target": "Accept / Next", "hitRectDeg": f"{_deg(acc.w, display):.1f} x {_deg(acc.h, display):.1f}",
         **{f"sigma={s:g}deg": float(p) for s, p in zip(sigmas, p_c)}}  # fmt: skip
    )
    return pd.DataFrame(rows)


def load_phrases(path: Path) -> list[str] | None:
    return json.loads(Path(path).read_text(encoding="utf-8"))["eligible"] if Path(path).is_file() else None
