"""Figures for the report (PNG for reading, SVG for the paper).

Colour roles are fixed across every figure: channel = categorical slots 1–3 (validated as a set
for colour-vision deficiency, all pairs), decoder = yellow / violet, key count = one blue ordinal
ramp. Every chart with two or more series has a legend, and the report carries the numbers as
tables, so colour never carries meaning alone.
"""

import functools
from pathlib import Path

import matplotlib
import numpy as np
import pandas as pd
from matplotlib.figure import Figure
from matplotlib.lines import Line2D

from .design import CHANNELS, DECODERS, KEY_COUNTS

SURFACE, INK, INK2, MUTED, GRID, AXIS = "#fcfcfb", "#0b0b0b", "#52514e", "#898781", "#e1e0d9", "#c3c2b7"
CHANNEL_COLORS = {"mouse": "#2a78d6", "head": "#eb6834", "gaze": "#1baf7a"}
DECODER_COLORS = {"ngram": "#eda100", "llm": "#4a3aa7"}
K_COLORS = {3: "#86b6ef", 5: "#2a78d6", 8: "#104281"}
K_MARKERS = {3: "o", 5: "s", 8: "^"}
DECODER_NAMES = {"unigram": "Unigram (no context)", "ngram": "n-gram", "llm": "LLM"}

STYLE = {
    "font.family": "sans-serif",
    "font.sans-serif": ["Segoe UI", "Helvetica", "Arial", "DejaVu Sans"],
    "font.size": 9,
    "axes.titlesize": 10,
    "axes.labelcolor": INK2,
    "axes.edgecolor": AXIS,
    "xtick.color": MUTED,
    "ytick.color": MUTED,
    "text.color": INK,
    "svg.fonttype": "none",
    "legend.frameon": False,
}


def _styled(plot):
    """Run a plotting function under STYLE (without touching the global rcParams)."""

    @functools.wraps(plot)
    def wrapper(*args, **kwargs):
        with matplotlib.rc_context(STYLE):
            return plot(*args, **kwargs)

    return wrapper


def _figure(nrows: int, ncols: int, width: float, height: float, **kw):
    fig = Figure(figsize=(width, height), facecolor=SURFACE)
    axes = fig.subplots(nrows, ncols, squeeze=False, **kw)
    for ax in axes.flat:
        ax.set_facecolor(SURFACE)
        for side in ("top", "right"):
            ax.spines[side].set_visible(False)
        for side in ("left", "bottom"):
            ax.spines[side].set_linewidth(0.8)
        ax.grid(axis="y", color=GRID, linewidth=0.8)
        ax.set_axisbelow(True)
        ax.tick_params(length=0)
    return fig, axes


def save(fig, out_dir: Path, name: str) -> list[Path]:
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    paths = [out_dir / f"{name}.png", out_dir / f"{name}.svg"]
    fig.savefig(paths[0], dpi=160, bbox_inches="tight", facecolor=SURFACE)
    fig.savefig(paths[1], bbox_inches="tight", facecolor=SURFACE)
    return paths


def _channel_legend(fig) -> None:
    handles = [
        Line2D([], [], color=CHANNEL_COLORS[c], marker="o", lw=2, ms=6, mec=SURFACE, mew=1.5, label=c) for c in CHANNELS
    ]
    fig.legend(handles=handles, loc="upper center", ncol=3, bbox_to_anchor=(0.5, 1.04))


def _cell_lines(ax, desc: pd.DataFrame, measure: str, decoder: str, scale: float = 1.0) -> None:
    """Mean ± 95% CI over participants, x = K, one line per channel (dodged so CIs do not overlap)."""
    d = desc[(desc["measure"] == measure) & (desc["decoder"] == decoder)]
    x_of = {k: i for i, k in enumerate(KEY_COUNTS)}
    for j, channel in enumerate(CHANNELS):
        c = d[d["channel"] == channel].sort_values("keys")
        if c.empty:
            continue
        x = np.array([x_of[k] for k in c["keys"]]) + (j - 1) * 0.1
        y = c["mean"].to_numpy() * scale
        err = np.vstack([y - c["ciLow"].to_numpy() * scale, c["ciHigh"].to_numpy() * scale - y])
        ax.errorbar(x, y, yerr=np.nan_to_num(err), color=CHANNEL_COLORS[channel], lw=2, elinewidth=1.2, capsize=0,
                    marker="o", ms=7, mec=SURFACE, mew=1.5)  # fmt: skip
    ax.set_xticks(range(len(KEY_COUNTS)), [f"K = {k}" for k in KEY_COUNTS])
    ax.set_xlim(-0.4, len(KEY_COUNTS) - 0.6)


@_styled
def plot_by_cell(desc: pd.DataFrame, measure: str, ylabel: str, out_dir: Path, name: str, scale: float = 1.0) -> list[Path]:
    """One panel per decoder: `measure` by K and channel (mean ± 95% CI over participants)."""
    decoders = [d for d in DECODERS if d in set(desc["decoder"])]
    fig, axes = _figure(1, len(decoders), 3.3 * len(decoders), 3.0, sharey=True)
    for ax, decoder in zip(axes[0], decoders):
        _cell_lines(ax, desc, measure, decoder, scale)
        ax.set_title(f"{DECODER_NAMES[decoder]} decoder", color=INK)
    axes[0][0].set_ylabel(ylabel)
    _channel_legend(fig)
    return save(fig, out_dir, name)


@_styled
def plot_errors(desc: pd.DataFrame, out_dir: Path) -> list[Path]:
    """Key error rate, MSD error rate and WER (%), by K and channel; one row per decoder."""
    panels = [("keyErrorRate", "Key error rate (%)", 100.0), ("msdErrorRate", "MSD error rate (%)", 1.0), ("wer", "WER (%)", 1.0)]
    decoders = [d for d in DECODERS if d in set(desc["decoder"])]
    fig, axes = _figure(len(decoders), 3, 9.6, 2.7 * len(decoders), sharex=True)
    for r, decoder in enumerate(decoders):
        for c, (measure, label, scale) in enumerate(panels):
            _cell_lines(axes[r][c], desc, measure, decoder, scale)
            axes[r][c].set_title(f"{label}, {DECODER_NAMES[decoder]}", color=INK)
            axes[r][c].set_ylim(bottom=0)
    _channel_legend(fig)
    fig.tight_layout()
    return save(fig, out_dir, "errors")


@_styled
def plot_speed_accuracy(pm: pd.DataFrame, out_dir: Path) -> list[Path]:
    """Participant × cell means: WPM against key error rate; colour = channel, marker = K."""
    decoders = [d for d in DECODERS if d in set(pm["decoder"])]
    fig, axes = _figure(1, len(decoders), 3.6 * len(decoders), 3.2, sharey=True, sharex=True)
    for ax, decoder in zip(axes[0], decoders):
        d = pm[pm["decoder"] == decoder]
        for (channel, keys), g in d.groupby(["channel", "keys"]):
            ax.scatter(100 * g["keyErrorRate"], g["wpm"], s=22, marker=K_MARKERS[keys], color=CHANNEL_COLORS[channel],
                       alpha=0.55, linewidths=0)  # fmt: skip
            ax.scatter(100 * g["keyErrorRate"].mean(), g["wpm"].mean(), s=80, marker=K_MARKERS[keys],
                       color=CHANNEL_COLORS[channel], edgecolors=SURFACE, linewidths=1.5, zorder=3)  # fmt: skip
        ax.set_title(f"{DECODER_NAMES[decoder]} decoder", color=INK)
        ax.set_xlabel("Key error rate (%)")
        ax.grid(axis="x", color=GRID, linewidth=0.8)
    axes[0][0].set_ylabel("WPM")
    handles = [Line2D([], [], color=CHANNEL_COLORS[c], marker="o", lw=0, ms=7, label=c) for c in CHANNELS]
    handles += [Line2D([], [], color=INK2, marker=K_MARKERS[k], lw=0, ms=7, label=f"K = {k}") for k in KEY_COUNTS]
    fig.legend(handles=handles, loc="upper center", ncol=6, bbox_to_anchor=(0.5, 1.05))
    return save(fig, out_dir, "speed_accuracy")


@_styled
def plot_learning(by_session: pd.DataFrame, points: pd.DataFrame, fits: pd.DataFrame, out_dir: Path) -> list[Path]:
    """Left: WPM by session per channel (mean ± 95% CI over participants). Right: mean WPM per test
    phrase within the channel, with the power-law fits (stats.learning_curves)."""
    fig, axes = _figure(1, 2, 8.6, 3.0)
    left, right = axes[0]
    wpm = by_session[by_session["measure"] == "wpm"]
    sessions = sorted(wpm["session"].unique())
    for j, channel in enumerate(CHANNELS):
        s = wpm[wpm["channel"] == channel].sort_values("session")
        if s.empty:
            continue
        err = np.vstack([s["mean"] - s["ciLow"], s["ciHigh"] - s["mean"]])
        left.errorbar(s["session"] + (j - 1) * 0.04, s["mean"], yerr=np.nan_to_num(err), color=CHANNEL_COLORS[channel],
                      lw=2, marker="o", ms=7, mec=SURFACE, mew=1.5, capsize=0)  # fmt: skip
    left.set_xticks(sessions, [f"Session {s}" for s in sessions])
    left.set_xlim(min(sessions) - 0.3, max(sessions) + 0.3)
    left.set_ylabel("WPM")
    left.set_title("By session (mean ± 95% CI)", color=INK)
    for channel in CHANNELS:
        c = points[points["channel"] == channel]
        if c.empty:
            continue
        right.scatter(c["ordinal"], c["wpm"], s=14, color=CHANNEL_COLORS[channel], alpha=0.6, linewidths=0)
        fit = fits[fits["channel"] == channel]
        if len(fit):
            xs = np.linspace(1, c["ordinal"].max(), 100)
            right.plot(xs, fit["a"].iloc[0] * xs ** fit["b"].iloc[0], color=CHANNEL_COLORS[channel], lw=2)
    right.set_xlabel("Test phrase number within the channel")
    right.set_title("Learning curve, WPM = a·X^b", color=INK)
    _channel_legend(fig)
    fig.tight_layout()
    return save(fig, out_dir, "learning")


@_styled
def plot_offline_top1(offline: pd.DataFrame, out_dir: Path) -> list[Path]:
    """Offline (oracle-key) top-1 word accuracy by layout and decoder, labelled at the bar tips."""
    layouts = list(dict.fromkeys(offline.sort_values(["k", "layout"])["layout"]))
    decoders = [d for d in DECODERS if d in set(offline["decoder"])]
    fig, axes = _figure(1, 1, 1.1 * len(layouts) + 1.5, 3.0)
    ax = axes[0][0]
    width = 0.2
    for j, decoder in enumerate(decoders):
        d = offline[offline["decoder"] == decoder].set_index("layout").reindex(layouts)
        x = np.arange(len(layouts)) + (j - (len(decoders) - 1) / 2) * (width + 0.03)
        bars = ax.bar(x, 100 * d["top1"], width=width, color=DECODER_COLORS[decoder], label=DECODER_NAMES[decoder])
        for bar, v in zip(bars, 100 * d["top1"]):
            if np.isfinite(v):
                ax.text(bar.get_x() + width / 2, v + 1, f"{v:.0f}", ha="center", va="bottom", color=INK2, fontsize=8)
    ax.set_xticks(range(len(layouts)), layouts)
    ax.set_ylim(0, 105)
    ax.set_ylabel("Top-1 word accuracy (%)")
    ax.set_title("Offline decoder accuracy (oracle keys, eligible phrases)", color=INK)
    ax.legend(loc="upper center", bbox_to_anchor=(0.5, -0.1), ncol=len(decoders))
    return save(fig, out_dir, "offline_top1")


@_styled
def plot_pointing(curves: pd.DataFrame, spots: pd.DataFrame, out_dir: Path, channel_sigmas: dict[str, float] | None = None) -> list[Path]:
    """Predicted WPM vs σ per K, one panel per decoder; the strip on top marks the best K."""
    decoders = [d for d in ("unigram", "ngram", "llm") if d in set(curves["decoder"])]
    fig, axes = _figure(1, len(decoders), 3.4 * len(decoders), 3.2, sharey=True)
    top = curves["wpm"].max() * 1.12
    for ax, decoder in zip(axes[0], decoders):
        d = curves[curves["decoder"] == decoder]
        for keys in KEY_COUNTS:
            c = d[d["keys"] == keys]
            ax.plot(c["sigmaDeg"], c["wpm"], color=K_COLORS[keys], lw=2, label=f"K = {keys}")
        for s in spots[spots["decoder"] == decoder].itertuples():
            ax.axvspan(s.sigmaFrom, s.sigmaTo + 0.05, ymin=0.95, ymax=1.0, color=K_COLORS[s.keys], lw=0)
        for channel, sigma in (channel_sigmas or {}).items():
            if sigma < curves["sigmaDeg"].min():
                continue  # e.g. the nominal mouse σ, left of the modelled range
            ax.axvline(sigma, color=MUTED, lw=0.8)
            ax.text(sigma + 0.06, top * 0.03, channel, color=INK2, fontsize=8, rotation=90, va="bottom")
        ax.set_ylim(0, top)
        ax.set_xlim(curves["sigmaDeg"].min(), curves["sigmaDeg"].max() + 0.05)
        ax.set_title(f"{DECODER_NAMES[decoder]} decoder", color=INK)
        ax.set_xlabel("Pointing error σ per axis (°)")
    axes[0][0].set_ylabel("Predicted WPM")
    axes[0][-1].legend(loc="center right")
    # The study report's version (with the study's σ marked) must not overwrite the plain one.
    return save(fig, out_dir, "pointing_sweet_spot_study" if channel_sigmas else "pointing_sweet_spot")


@_styled
def plot_model_fit(sweet: pd.DataFrame, out_dir: Path) -> list[Path]:
    """Observed cell means against the entry-rate models' predictions (identity line for reference)."""
    fig, axes = _figure(1, 2, 7.2, 3.3, sharex=True, sharey=True)
    lo = min(sweet[["observedWpm", "mechanisticWpm", "linearWpm"]].min()) * 0.9
    hi = max(sweet[["observedWpm", "mechanisticWpm", "linearWpm"]].max()) * 1.05
    for ax, (col, title) in zip(axes[0], [("mechanisticWpm", "Mechanistic"), ("linearWpm", "Linearised mixed")]):
        ax.plot([lo, hi], [lo, hi], color=AXIS, lw=0.8)
        for row in sweet.itertuples():
            ax.scatter(getattr(row, col), row.observedWpm, marker=K_MARKERS[row.keys], s=50,
                       color=CHANNEL_COLORS[row.channel], edgecolors=SURFACE, linewidths=1.2,
                       alpha=1.0 if row.decoder == "llm" else 0.6)  # fmt: skip
        ax.set_title(f"{title} model", color=INK)
        ax.set_xlabel("Predicted WPM (cell)")
        ax.grid(axis="x", color=GRID, linewidth=0.8)
    axes[0][0].set_ylabel("Observed WPM (cell mean)")
    handles = [Line2D([], [], color=CHANNEL_COLORS[c], marker="o", lw=0, ms=7, label=c) for c in CHANNELS]
    handles += [Line2D([], [], color=INK2, marker=K_MARKERS[k], lw=0, ms=7, label=f"K = {k}") for k in KEY_COUNTS]
    handles += [Line2D([], [], color=INK2, marker="o", lw=0, ms=7, alpha=a, label=n) for n, a in (("n-gram", 0.6), ("LLM", 1.0))]
    fig.legend(handles=handles, loc="upper center", ncol=8, bbox_to_anchor=(0.5, 1.05))
    return save(fig, out_dir, "model_fit")
