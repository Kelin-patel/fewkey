"""Study-design constants and pure helpers shared by the generator, loader and models.

Everything here is a Python twin of the web app, so the analysis can regenerate exactly what the
app showed a participant:

* letter layouts (ARCHITECTURE §3, web/src/keyboard/layouts.ts);
* display units (web/src/core/units.ts) and screen geometry with drawn and hit rects
  (ARCHITECTURE §4 and §12, web/src/keyboard/geometry.ts);
* dwell defaults (ARCHITECTURE §6, web/src/dwell/DwellEngine.ts);
* the deterministic RNG and the counterbalanced session plan (ARCHITECTURE §10,
  web/src/study/{rng,latinSquare,phrases,protocol}.ts). The plan is bit-identical to
  `generateSessionPlan` (pinned by tests/test_design.py against tests/golden/ts_golden.json).

web/src/core/types.ts is the authority for field names.
"""

import math
from dataclasses import dataclass

import numpy as np
from scipy.special import erf

CHANNELS: tuple[str, ...] = ("mouse", "head", "gaze")
DECODERS: tuple[str, ...] = ("ngram", "llm")
KEY_COUNTS: tuple[int, ...] = (3, 5, 8)

# ---------------------------------------------------------------------------
# Letter layouts (ARCHITECTURE §3)
# ---------------------------------------------------------------------------

LAYOUTS: dict[str, tuple[str, ...]] = {
    "acd-3": ("abcdefg", "hijklmno", "pqrstuvwxyz"),
    "acd-5": ("abcd", "efghij", "klmno", "pqrs", "tuvwxyz"),
    "acd-8": ("abcd", "efg", "hijkl", "mn", "o", "pqrs", "tuv", "wxyz"),
    "t9-8": ("abc", "def", "ghi", "jkl", "mno", "pqrs", "tuv", "wxyz"),
    "even-3": ("abcdefghi", "jklmnopq", "rstuvwxyz"),
    "even-5": ("abcde", "fghij", "klmnop", "qrstu", "vwxyz"),
}
DEFAULT_LAYOUT: dict[int, str] = {3: "acd-3", 5: "acd-5", 8: "acd-8"}


class Keymap:
    """Letter -> group index for one layout (the Python twin of decoder/keymap.ts)."""

    def __init__(self, groups: tuple[str, ...] | list[str]):
        self.groups = tuple(groups)
        self._group_of = {ch: i for i, g in enumerate(self.groups) for ch in g}
        if sorted(self._group_of) != [chr(c) for c in range(97, 123)] or sum(map(len, self.groups)) != 26:
            raise ValueError(f"groups must cover a-z exactly once: {groups}")

    def code(self, word: str) -> list[int]:
        """Key code of a lowercase a-z word; KeyError for any other character."""
        return [self._group_of[ch] for ch in word]


# ---------------------------------------------------------------------------
# Display units (web/src/core/units.ts)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Display:
    """Physical display description (types.ts `DisplayGeometry`)."""

    px_per_cm: float = 55.6
    viewing_distance_cm: float = 60.0


# 15.6" 1920x1080 panel at 100% scaling viewed from 60 cm (units.ts DEFAULT_DISPLAY).
DEFAULT_DISPLAY = Display()
DEFAULT_VIEWPORT = (1920, 1080)


def px_to_deg(px, display: Display = DEFAULT_DISPLAY):
    """Visual angle subtended by `px` CSS pixels: 2·atan(cm / 2d) (ARCHITECTURE §4)."""
    cm = np.asarray(px, dtype=float) / display.px_per_cm
    return np.degrees(2.0 * np.arctan(cm / (2.0 * display.viewing_distance_cm)))


def deg_to_px(deg, display: Display = DEFAULT_DISPLAY):
    """CSS pixels subtending `deg` degrees (inverse of `px_to_deg`)."""
    cm = 2.0 * display.viewing_distance_cm * np.tan(np.radians(np.asarray(deg, dtype=float)) / 2.0)
    return cm * display.px_per_cm


# ---------------------------------------------------------------------------
# Screen geometry (ARCHITECTURE §4 and §12, web/src/keyboard/geometry.ts)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Rect:
    x: float
    y: float
    w: float
    h: float

    @property
    def cx(self) -> float:
        return self.x + self.w / 2.0

    @property
    def cy(self) -> float:
        return self.y + self.h / 2.0

    @property
    def min_side(self) -> float:
        return min(self.w, self.h)


CONTROL_ORDER: tuple[str, ...] = ("delete", "accept", "next", "done")
# Letter grid (rows, cols) per K: 1x3, 1x5, and 2 rows of 4 for K=8 (geometry.ts LETTER_GRID).
LETTER_GRID: dict[int, tuple[int, int]] = {3: (1, 3), 5: (1, 5), 8: (2, 4)}


@dataclass(frozen=True)
class GeometryConfig:
    """`DEFAULT_GEOMETRY_OPTIONS` of geometry.ts."""

    margin_px: float = 16.0
    gap_px: float = 16.0
    letter_frac: float = 0.52
    text_frac: float = 0.17
    control_frac: float = 0.31
    controls_position: str = "bottom"


@dataclass(frozen=True)
class ScreenGeometry:
    """Drawn rects (`letters`, `controls`) and dwell hit rects (`letter_hits`, `control_hits`).

    Hit rects split each inter-key gap at its midpoint and extend over the outer margins, so they
    tile their band; the text panel and the two gaps around it stay non-reactive (ARCHITECTURE §12).
    """

    keys: int
    grid: tuple[int, int]  # (rows, cols)
    letters: tuple[Rect, ...]
    controls: dict[str, Rect]
    letter_hits: tuple[Rect, ...]
    control_hits: dict[str, Rect]
    text_panel: Rect

    @property
    def min_control_side_px(self) -> float:
        return min(r.min_side for r in self.controls.values())

    def summary(self, display: Display | None = DEFAULT_DISPLAY) -> dict[str, float | None]:
        """The `condition_start.geometry` summary of ARCHITECTURE §10 (`geometryLogSummary`)."""
        letter, control = self.letters[0], self.controls["delete"]
        min_side = min(letter.w, letter.h)
        return {
            "letterW": letter.w,
            "letterH": letter.h,
            "controlW": control.w,
            "controlH": control.h,
            "minLetterSidePx": min_side,
            "minLetterSideDeg": float(px_to_deg(min_side, display)) if display is not None else None,
        }

    def target(self, role: str, index: int | None = None, *, hit: bool = False) -> Rect:
        """The rect of a dwell target: a letter key by group index, or a control by role."""
        if role == "letter":
            return (self.letter_hits if hit else self.letters)[int(index or 0)]
        return (self.control_hits if hit else self.controls)[role]


def _grid_cells(area: Rect, rows: int, cols: int, gap: float) -> list[Rect]:
    """Row-major grid of equal cells inside `area`, separated by `gap` px (geometry.ts gridCells)."""
    cw = max(0.0, (area.w - (cols - 1) * gap) / cols)
    ch = max(0.0, (area.h - (rows - 1) * gap) / rows)
    return [Rect(area.x + c * (cw + gap), area.y + r * (ch + gap), cw, ch) for r in range(rows) for c in range(cols)]


def _hit_cells(
    cells: list[Rect], rows: int, cols: int, gap: float, left: float, right: float, top: float, bottom: float
) -> list[Rect]:
    """Hit rects: inner edges at gap midpoints, outer edges at the band's span (geometry.ts hitCells)."""
    out = []
    for i, c in enumerate(cells):
        col, row = i % cols, i // cols
        x0 = left if col == 0 else c.x - gap / 2
        x1 = right if col == cols - 1 else c.x + c.w + gap / 2
        y0 = top if row == 0 else c.y - gap / 2
        y1 = bottom if row == rows - 1 else c.y + c.h + gap / 2
        out.append(Rect(x0, y0, max(0.0, x1 - x0), max(0.0, y1 - y0)))
    return out


def screen_geometry(width: float, height: float, keys: int, cfg: GeometryConfig = GeometryConfig()) -> ScreenGeometry:
    """Rects of the FewKey screen for a viewport (twin of `computeKeyboardGeometry`).

    The usable height (viewport minus two margins and two inter-band gaps) is split
    letter : text : controls = 0.52 : 0.17 : 0.31 (normalised by their sum). At 1920x1080 this
    gives letter keys of 618.7x528.3 (K=3), 364.8x528.3 (K=5) and 460x256.2 px (K=8) and controls
    of 460x315.0 px.
    """
    m, g = cfg.margin_px, cfg.gap_px
    inner_w = max(0.0, width - 2 * m)
    inner_h = max(0.0, height - 2 * m - 2 * g)
    frac_sum = cfg.letter_frac + cfg.text_frac + cfg.control_frac
    heights = {
        "letters": inner_h * cfg.letter_frac / frac_sum,
        "text": inner_h * cfg.text_frac / frac_sum,
        "controls": inner_h * cfg.control_frac / frac_sum,
    }
    order = ("letters", "text", "controls") if cfg.controls_position == "bottom" else ("controls", "text", "letters")
    bands: dict[str, Rect] = {}
    y = m
    for band in order:
        bands[band] = Rect(m, y, inner_w, heights[band])
        y += heights[band] + g

    rows, cols = LETTER_GRID[keys]
    letters = _grid_cells(bands["letters"], rows, cols, g)
    control_cells = _grid_cells(bands["controls"], 1, len(CONTROL_ORDER), g)

    # Hit areas widen over the margins to the viewport's left/right edges and, on the side away
    # from the text panel, to its top/bottom edge.
    def span(band: Rect, at_top: bool) -> tuple[float, float]:
        return (0.0, band.y + band.h) if at_top else (band.y, float(height))

    controls_on_top = cfg.controls_position == "top"
    lt, lb = span(bands["letters"], not controls_on_top)
    ct, cb = span(bands["controls"], controls_on_top)
    letter_hits = _hit_cells(letters, rows, cols, g, 0.0, float(width), lt, lb)
    control_hits = _hit_cells(control_cells, 1, len(CONTROL_ORDER), g, 0.0, float(width), ct, cb)
    return ScreenGeometry(
        keys=keys,
        grid=(rows, cols),
        letters=tuple(letters),
        controls=dict(zip(CONTROL_ORDER, control_cells)),
        letter_hits=tuple(letter_hits),
        control_hits=dict(zip(CONTROL_ORDER, control_hits)),
        text_panel=bands["text"],
    )


def letter_target_id(index: int) -> str:
    """Dwell target id of letter key `index` (geometry.ts letterTargetId)."""
    return f"letter-{index}"


def control_target_id(name: str) -> str:
    """Dwell target id of a control (geometry.ts controlTargetId)."""
    return f"ctl-{name}"


# ---------------------------------------------------------------------------
# Dwell defaults (ARCHITECTURE §6)
# ---------------------------------------------------------------------------

DWELL_DEFAULTS: dict[str, float] = {
    "lockOnMs": 150.0,
    "dwellMs": 800.0,
    "resumeTtlMs": 600.0,
    "refractoryMs": 300.0,
}
DONE_DWELL_SCALE = 2.0
HYSTERESIS_DEG = 0.75


def dwell_config(display: Display = DEFAULT_DISPLAY) -> dict[str, float]:
    """`DwellConfig` (types.ts) with hysteresis = round(0.75° in px) (`hysteresisPxFor`)."""
    return {**DWELL_DEFAULTS, "hysteresisPx": float(round(float(deg_to_px(HYSTERESIS_DEG, display))))}


# ---------------------------------------------------------------------------
# Deterministic RNG (web/src/study/rng.ts), bit-identical to the TS
# ---------------------------------------------------------------------------

_U32 = 0xFFFFFFFF


def _imul(a: int, b: int) -> int:
    """Math.imul on uint32 bit patterns: the low 32 bits of the product."""
    return (a * b) & _U32


def mulberry32(seed: int):
    """mulberry32 PRNG (rng.ts): returns a generator of floats in [0, 1)."""
    state = seed & _U32

    def rand() -> float:
        nonlocal state
        state = (state + 0x6D2B79F5) & _U32
        t = _imul(state ^ (state >> 15), state | 1)
        t ^= (t + _imul(t ^ (t >> 7), t | 61)) & _U32
        return ((t ^ (t >> 14)) & _U32) / 4294967296

    return rand


def seeded_shuffle(items, seed: int) -> list:
    """Fisher-Yates shuffle driven by mulberry32(seed) (rng.ts seededShuffle)."""
    out = list(items)
    rand = mulberry32(seed)
    for i in range(len(out) - 1, 0, -1):
        j = math.floor(rand() * (i + 1))
        out[i], out[j] = out[j], out[i]
    return out


def derive_seed(seed: int, salt: str) -> int:
    """FNV-1a of `salt`, xor `seed`, murmur3 finaliser (rng.ts deriveSeed)."""
    h = 0x811C9DC5
    for ch in salt:
        h = _imul(h ^ ord(ch), 0x01000193)
    h = (h ^ (seed & _U32)) & _U32
    h = _imul(h ^ (h >> 16), 0x85EBCA6B)
    h = _imul(h ^ (h >> 13), 0xC2B2AE35)
    return (h ^ (h >> 16)) & _U32


# ---------------------------------------------------------------------------
# Counterbalanced session plan (ARCHITECTURE §10 and §12, protocol.ts)
# ---------------------------------------------------------------------------


def balanced_latin_square(n: int) -> list[list[int]]:
    """Williams square, identical to web/src/study/latinSquare.ts (2n rows for odd n)."""
    base = [0]
    lo, hi = 1, n - 1
    for j in range(1, n):
        if j % 2 == 1:
            base.append(lo)
            lo += 1
        else:
            base.append(hi)
            hi -= 1
    rows = [[(v + r) % n for v in base] for r in range(n)]
    if n % 2 == 1:
        rows += [list(reversed(row)) for row in rows]
    return rows


def latin_order(items, row: int) -> list:
    square = balanced_latin_square(len(items))
    return [items[i] for i in square[row % len(square)]]


def cell_sequence(participant_number: int, session: int) -> list[tuple[str, int, str]]:
    """Ordered (channel, keys, decoder) cells for one session.

    Channel order: Williams-3 row (p-1) mod 6. Key order in channel block b: row (p-1+b) mod 6.
    Decoder order: (ngram, llm) when (p + keyBlockIndex) is even, where keyBlockIndex counts key
    blocks across the whole session (so the order flips on every key block). Even sessions run the
    full mirror of the odd-session sequence, which keeps blocks grouped by channel.
    """
    p = participant_number
    cells: list[tuple[str, int, str]] = []
    key_block = 0
    for b, channel in enumerate(latin_order(CHANNELS, p - 1)):
        for keys in latin_order(KEY_COUNTS, p - 1 + b):
            decoders = DECODERS if (p + key_block) % 2 == 0 else DECODERS[::-1]
            cells += [(channel, keys, d) for d in decoders]
            key_block += 1
    if session % 2 == 0:
        cells.reverse()
    return cells


def decoder_labels(participant_number: int) -> dict[str, str]:
    """Blind labels "A"/"B": a seeded shuffle of the decoders (protocol.ts decoderLabels)."""
    shuffled = seeded_shuffle(DECODERS, derive_seed(participant_number, "decoder-labels"))
    return {d: chr(65 + i) for i, d in enumerate(shuffled)}


def participant_phrase_order(eligible: list[str], participant_number: int) -> list[str]:
    """The participant's phrase order: seeded shuffle with seed = participant number (phrases.ts)."""
    return seeded_shuffle(eligible, participant_number)


def generate_session_plan(
    participant_id: str,
    participant_number: int,
    session: int,
    eligible_phrases: list[str],
    *,
    practice_per_cell: int = 1,
    test_per_cell: int = 2,
    warmup_per_block: int = 1,
    tlx: str = "cell",
) -> dict:
    """A `SessionPlan` (types.ts) as a JSON-ready dict, identical to protocol.ts generateSessionPlan.

    `eligible_phrases` is `PhraseSet.eligible` in file order. Session s takes the s-th consecutive
    slice of the participant's phrase order, so no phrase repeats within a participant. Warm-up
    phrases are extra practice trials at the start of each channel block's first cell.
    """
    cells = cell_sequence(participant_number, session)
    per_session = len(cells) * (practice_per_cell + test_per_cell) + len(CHANNELS) * warmup_per_block
    order = participant_phrase_order(eligible_phrases, participant_number)
    offset = (session - 1) * per_session
    if offset + per_session > len(order):
        raise ValueError(f"session {session} needs {offset + per_session} phrases, have {len(order)}")
    labels = decoder_labels(participant_number)
    blocks: list[dict] = []
    index = 0
    for channel, keys, decoder in cells:
        if not blocks or blocks[-1]["channel"] != channel:
            blocks.append({"channel": channel, "conditions": []})
        conditions = blocks[-1]["conditions"]
        n_practice = practice_per_cell + (warmup_per_block if not conditions else 0)
        trials = []
        for k in range(n_practice + test_per_cell):
            trials.append({"index": index, "phrase": order[offset + index], "practice": k < n_practice})
            index += 1
        conditions.append(
            {
                "condition": {"channel": channel, "keys": keys, "decoder": decoder, "layoutId": DEFAULT_LAYOUT[keys]},
                "decoderLabel": labels[decoder],
                "trials": trials,
                "tlx": tlx == "cell",
            }
        )
    if tlx == "block":  # protocol.ts: TLX after the last cell of each channel block
        for block in blocks:
            block["conditions"][-1]["tlx"] = True
    return {
        "participantId": participant_id,
        "participantNumber": participant_number,
        "session": session,
        "seed": participant_number,
        "blocks": blocks,
    }


def flatten_trials(plan: dict) -> list[dict]:
    """All trials of a plan in run order with their position (protocol.ts flattenTrials)."""
    return [
        {
            "blockIndex": b,
            "conditionIndex": c,
            "condition": cond["condition"],
            "decoderLabel": cond["decoderLabel"],
            "trial": trial,
        }
        for b, block in enumerate(plan["blocks"])
        for c, cond in enumerate(block["conditions"])
        for trial in cond["trials"]
    ]


# NASA-TLX subscales in the order of web/src/study/tlx.ts (`TlxRatings` keys).
TLX_KEYS: tuple[str, ...] = ("mental", "physical", "temporal", "performance", "effort", "frustration")


# ---------------------------------------------------------------------------
# Pointing error
# ---------------------------------------------------------------------------

# Nominal per-axis SD for the mouse, which has no validation report. A held mouse barely moves, so
# this is a conservative stand-in that keeps log(minSide/σ) finite: it is half of the movement-
# endpoint SD implied by the effective width We ≈ 2.5° reported for mouse pointing by Hansen et al.
# (COGAIN 2018; keyboard-design.md §2.1), with We = 4.133·SD (Wobbrock et al. 2011).
MOUSE_SIGMA_DEG = 0.3


def sigma_axis_deg(mean_err_deg, mean_sd_deg):
    """Per-axis pointing spread (deg) from a `ValidationReport`.

    The report's accuracy (`meanErrDeg`, radial offset of the mean) and precision (`meanSdDeg`,
    RMS radial spread) are both radial; an isotropic 2-D Gaussian with per-axis SD σ has RMS
    radius σ·√2, so treating the offset as a random per-target bias gives
    σ_axis = sqrt((meanErr² + meanSd²) / 2). This is the σ of the hit-probability model
    erf(w/(2√2σ))·erf(h/(2√2σ)) (docs/research/keyboard-design.md §2.1).
    """
    return np.sqrt((np.asarray(mean_err_deg, float) ** 2 + np.asarray(mean_sd_deg, float) ** 2) / 2.0)


def hit_probability(w, h, sigma):
    """P(an isotropic Gaussian aimed at the centre lands inside a w×h target), same units."""
    w, h, sigma = (np.asarray(v, dtype=float) for v in (w, h, sigma))
    k = 2.0 * math.sqrt(2.0) * sigma
    return erf(w / k) * erf(h / k)
