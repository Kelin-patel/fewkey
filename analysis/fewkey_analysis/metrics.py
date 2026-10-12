"""Text-entry metrics recomputed from logged events, and a cross-check against the TS values.

`compute_trial_metrics` is a line-for-line twin of `analyzeTrial` (web/src/study/trialAnalysis.ts),
which is the reference definition of every `TrialMetrics` field (web/src/core/types.ts;
ARCHITECTURE §10 and §12). The text primitives twin web/src/study/metrics.ts, including the
order of floating-point operations, so both sides agree to the last bit on well-formed logs
(pinned by tests/test_metrics.py against TS output in tests/golden/ts_golden.json):

* WPM = (|T| − 1) / S × 60 × 1/5, S from the first to the last `dwell select` (Wobbrock 2007).
* MSD error rate = MSD(P, T) / max(|P|, |T|) × 100 (Soukoreff & MacKenzie 2001).
* WER = word-level Levenshtein(P, T) / |P words| × 100.
* KSPC = all dwell selections / |T|.

Window: the events strictly between the first `trial_start` and the next `trial_end`, so a trial
gives the same metrics whether or not `trial_end` was logged. Undefined rates are NaN (JSON null).
Field accessors are typed like the TS (`typeof x === 'number'`), so malformed events are skipped
exactly as the app skips them (tests/golden includes randomised malformed event streams). Text is
compared as the app writes it (a-z words, ASCII whitespace): JS and Python disagree on a few exotic
Unicode whitespace characters and count characters outside the BMP differently.
"""

import math
import re
from collections.abc import Sequence

import pandas as pd

from .design import Keymap

# Field order of `TrialMetrics` in types.ts.
TRIAL_METRIC_FIELDS: tuple[str, ...] = (
    "presented", "transcribed", "durationS", "chars", "wpm", "msdErrorRate", "wer",
    "selections", "letterSelections", "accepts", "nexts", "deletes", "noops", "kspc",
    "keyErrors", "keyErrorRate", "abortedDwells", "wordsCommitted", "wordsCorrect",
    "top1Rate", "meanRankCorrect", "decodeLatencyP50", "decodeLatencyP95", "fallbacks",
    "trackingLostMs",
)  # fmt: skip
TEXT_FIELDS = ("presented", "transcribed")
NUMERIC_FIELDS = tuple(f for f in TRIAL_METRIC_FIELDS if f not in TEXT_FIELDS)
# Derived in the analysis only (not part of TrialMetrics; ARCHITECTURE §12 "re-entries"):
#  repeatSelections  selections made by staying on a key (repeat-on-stay);
#  reentries         re-entries into a target before it was selected (RFE, Majaranta et al. 2006):
#                    for each non-repeat select, the number of `enter` events on that target since
#                    the previous select, minus the final one.
EXTRA_FIELDS = ("repeatSelections", "reentries")

ABORTED_DWELL_PROGRESS = 0.5  # trialAnalysis.ts ABORTED_DWELL_PROGRESS

# ---------------------------------------------------------------------------
# Primitives (twins of web/src/study/metrics.ts)
# ---------------------------------------------------------------------------

_WS = re.compile(r"\s+")


def normalize_text(s: str) -> str:
    """Lowercase, collapse whitespace, trim."""
    return _WS.sub(" ", s.lower()).strip()


def split_words(s: str) -> list[str]:
    n = normalize_text(s)
    return n.split(" ") if n else []


def edit_distance(a: Sequence, b: Sequence) -> int:
    """Levenshtein distance between two sequences (characters or words)."""
    if not a:
        return len(b)
    if not b:
        return len(a)
    prev = list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        cur = [i] + [0] * len(b)
        for j in range(1, len(b) + 1):
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] != b[j - 1]))
        prev = cur
    return prev[-1]


def words_per_minute(transcribed: str, seconds: float) -> float:
    n = len(normalize_text(transcribed))
    if seconds <= 0 or n <= 1:
        return 0.0
    return (n - 1) / seconds * 60 * (1 / 5)


def msd_error_rate(presented: str, transcribed: str) -> float:
    """Percent."""
    p, t = normalize_text(presented), normalize_text(transcribed)
    denom = max(len(p), len(t))
    return 0.0 if denom == 0 else edit_distance(p, t) / denom * 100


def word_error_rate(presented: str, transcribed: str) -> float:
    """Percent; can exceed 100."""
    p, t = split_words(presented), split_words(transcribed)
    if not p:
        return 0.0 if not t else 100.0
    return edit_distance(p, t) / len(p) * 100


def kspc(selections: int, transcribed: str) -> float:
    n = len(normalize_text(transcribed))
    return 0.0 if n == 0 else selections / n


def mean(xs: list[float]) -> float:
    """Sequential sum / n like the TS reduce (not numpy's pairwise sum); NaN if empty."""
    if not xs:
        return math.nan
    total = 0.0
    for x in xs:
        total += x
    return total / len(xs)


def percentile(xs: list[float], q: float) -> float:
    """Type-7 quantile (numpy default), computed exactly as metrics.ts `percentile`; NaN if empty."""
    if not xs:
        return math.nan
    s = sorted(xs)
    pos = (len(s) - 1) * min(1.0, max(0.0, q))
    lo, hi = math.floor(pos), math.ceil(pos)
    return s[lo] + (s[hi] - s[lo]) * (pos - lo)


# ---------------------------------------------------------------------------
# Typed field access (events come from JSON; mirror the TS `typeof` checks)
# ---------------------------------------------------------------------------


def _num(e: dict, key: str) -> float | None:
    v = e.get(key)
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def _str(e: dict, key: str) -> str | None:
    v = e.get(key)
    return v if isinstance(v, str) else None


def _arr(e: dict, key: str) -> list | None:
    v = e.get(key)
    return v if isinstance(v, list) else None


def _index(v: float | None, n: int) -> int | None:
    """`v` as a list index when JS `array[v]` would hit an element, else None."""
    if v is None or not float(v).is_integer() or not 0 <= v < n:
        return None
    return int(v)


def _same_keys(a: list, b: list[int]) -> bool:
    """JS `a.length === b.length && a.every((v, i) => v === b[i])` (no bool/number coercion)."""
    return len(a) == len(b) and all(
        isinstance(v, (int, float)) and not isinstance(v, bool) and v == w for v, w in zip(a, b)
    )


# ---------------------------------------------------------------------------
# Per-trial recomputation
# ---------------------------------------------------------------------------


def trial_window(events: Sequence[dict]) -> list[dict]:
    """The events strictly between the first `trial_start` and the following `trial_end`."""
    start = next((i for i, e in enumerate(events) if e.get("type") == "trial_start"), -1) + 1
    end = next((i for i in range(start, len(events)) if events[i].get("type") == "trial_end"), len(events))
    return list(events[start:end])


def compute_trial_metrics(presented: str, events: Sequence[dict], groups: Sequence[str]) -> dict:
    """`TrialMetrics` (plus EXTRA_FIELDS) of one trial; see trialAnalysis.ts for the definitions."""
    window = trial_window(events)
    keymap = Keymap(groups)
    target = split_words(presented)
    # Words with characters outside a-z cannot be typed; every key aimed at them is an error.
    target_codes = [keymap.code(w) if re.fullmatch(r"[a-z]+", w) else None for w in target]

    selections = letter_selections = accepts = nexts = deletes = noops = 0
    key_errors = aborted = fallbacks = repeats = reentries = 0
    first_select_t = last_select_t = None
    committed: list[str] = []
    done_text: str | None = None
    top1_by_word: dict[float, bool] = {}
    correct_ranks: list[float] = []
    latencies: list[float] = []
    lost_since = None
    tracking_lost = 0.0
    enters_since_select: dict[str, int] = {}

    for e in window:
        kind = e.get("type")
        if kind == "dwell":
            ev = _str(e, "ev")
            if ev == "select":
                selections += 1
                if _str(e, "role") == "letter":
                    letter_selections += 1
                if first_select_t is None:
                    first_select_t = e["t"]
                last_select_t = e["t"]
                if e.get("repeat") is True:
                    repeats += 1
                else:
                    reentries += max(0, enters_since_select.get(str(e.get("id")), 0) - 1)
                enters_since_select.clear()
            elif ev == "enter":
                tid = str(e.get("id"))
                enters_since_select[tid] = enters_since_select.get(tid, 0) + 1
            elif ev == "exit" and (_num(e, "progress") or 0) >= ABORTED_DWELL_PROGRESS:
                aborted += 1
        elif kind == "key":
            group, key_index = _num(e, "group"), _num(e, "keyIndex")
            wi = _index(_num(e, "wordIndex"), len(target_codes))
            code = target_codes[wi] if wi is not None else None
            # JS `code[keyIndex]` is undefined (None) for a negative or fractional index, and
            # `undefined !== group` is false when `group` is missing too: not counted as an error.
            ki = _index(key_index, len(code)) if code else None
            intended = code[ki] if ki is not None else None
            if not code or key_index is None or key_index >= len(code) or intended != group:
                key_errors += 1
        elif kind == "next":
            nexts += 1
        elif kind == "accept":
            accepts += 1
            word = _str(e, "word") or ""
            rank = _num(e, "rank")
            position = len(committed)
            if position < len(target) and word == target[position] and rank is not None:
                correct_ranks.append(rank)
            committed.append(word)
        elif kind == "delete":
            deletes += 1
            if _str(e, "mode") == "uncommit" and committed:
                committed.pop()
        elif kind == "noop":
            noops += 1
        elif kind == "decode":
            latency = _num(e, "latencyMs")
            if latency is not None:
                latencies.append(latency)
            if e.get("fallback") is True:
                fallbacks += 1
            word_index, keys = _num(e, "wordIndex"), _arr(e, "keys")
            if word_index is None or keys is None or word_index in top1_by_word:
                continue
            wi = _index(word_index, len(target_codes))
            code = target_codes[wi] if wi is not None else None
            if code and _same_keys(keys, code):
                top = _arr(e, "top")
                top1_by_word[word_index] = bool(top) and top[0] == target[wi]
        elif kind == "done":
            text = _str(e, "text")
            if text is not None:
                done_text = text
        elif kind == "p":
            if lost_since is not None:
                tracking_lost += e["t"] - lost_since
            v = e.get("v")
            lost_since = e["t"] if (_num(e, "v") is not None and v == 0) else None
    # The last sample holds until the last event of the window (trial_end is outside it).
    if lost_since is not None and window:
        tracking_lost += max(0, window[-1]["t"] - lost_since)

    presented_norm = normalize_text(presented)
    transcribed = normalize_text(done_text if done_text is not None else " ".join(committed))
    typed = split_words(transcribed)
    duration_s = (
        (last_select_t - first_select_t) / 1000 if first_select_t is not None and last_select_t is not None else 0
    )
    top1_hits = sum(1 for hit in top1_by_word.values() if hit)

    return {
        "presented": presented_norm,
        "transcribed": transcribed,
        "durationS": duration_s,
        "chars": len(transcribed),
        "wpm": words_per_minute(transcribed, duration_s),
        "msdErrorRate": msd_error_rate(presented_norm, transcribed),
        "wer": word_error_rate(presented_norm, transcribed),
        "selections": selections,
        "letterSelections": letter_selections,
        "accepts": accepts,
        "nexts": nexts,
        "deletes": deletes,
        "noops": noops,
        "kspc": kspc(selections, transcribed),
        "keyErrors": key_errors,
        "keyErrorRate": key_errors / letter_selections if letter_selections > 0 else math.nan,
        "abortedDwells": aborted,
        "wordsCommitted": len(typed),
        "wordsCorrect": sum(1 for i, w in enumerate(typed) if i < len(target) and w == target[i]),
        "top1Rate": top1_hits / len(top1_by_word) if top1_by_word else math.nan,
        "meanRankCorrect": mean(correct_ranks),
        "decodeLatencyP50": percentile(latencies, 0.5),
        "decodeLatencyP95": percentile(latencies, 0.95),
        "fallbacks": fallbacks,
        "trackingLostMs": tracking_lost,
        "repeatSelections": repeats,
        "reentries": reentries,
    }


# ---------------------------------------------------------------------------
# Cross-check against the TS-logged metrics
# ---------------------------------------------------------------------------


def _is_missing(v) -> bool:
    return v is None or (isinstance(v, float) and math.isnan(v))


def same_value(a, b, atol: float = 1e-9, rtol: float = 1e-9) -> bool:
    """Numeric equality with tolerance; NaN/None equal only to NaN/None."""
    if _is_missing(a) or _is_missing(b):
        return _is_missing(a) and _is_missing(b)
    return abs(float(a) - float(b)) <= atol + rtol * abs(float(b))


def cross_check(
    logged: pd.DataFrame, recomputed: pd.DataFrame, *, atol: float = 1e-9, rtol: float = 1e-9
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Compare logged (TS) and recomputed metrics, both indexed by trial_id.

    Only trials present in both frames are compared (a trial reconstructed from a session log
    without `trial_end` has no logged metrics). Returns (one summary row per TrialMetrics field,
    one row per mismatching value). NaN and null compare equal; text is compared after
    normalisation.
    """
    common = logged.index.intersection(recomputed.index)
    summary, detail = [], []
    for field in TRIAL_METRIC_FIELDS:
        if field not in logged.columns:
            summary.append({"field": field, "compared": 0, "mismatches": 0, "maxAbsDiff": math.nan})
            continue
        n_bad, max_diff = 0, 0.0
        for tid in common:
            a, b = logged.at[tid, field], recomputed.at[tid, field]
            if field in TEXT_FIELDS:
                ok = normalize_text(str(a)) == normalize_text(str(b))
            else:
                ok = same_value(a, b, atol, rtol)
                if not ok and not (_is_missing(a) or _is_missing(b)):
                    max_diff = max(max_diff, abs(float(a) - float(b)))
            if not ok:
                n_bad += 1
                detail.append({"trial_id": tid, "field": field, "logged": a, "recomputed": b})
        summary.append({"field": field, "compared": len(common), "mismatches": n_bad, "maxAbsDiff": max_diff})
    return pd.DataFrame(summary), pd.DataFrame(detail, columns=["trial_id", "field", "logged", "recomputed"])
