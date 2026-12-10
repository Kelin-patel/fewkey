"""Pilot table and figure for the report (N = 1, the author).

Reads the trials.csv that `python -m fewkey_analysis report` writes and keeps the included test
trials. The pilot has one participant, so it reports per-cell means of the test phrases (no
confidence intervals and no tests). Run from analysis/:

    uv run python ../paper/make_pilot.py out/pilot/tables/trials.csv
"""

import sys
from pathlib import Path

import numpy as np
import pandas as pd
from matplotlib.lines import Line2D

from fewkey_analysis import plots
from fewkey_analysis.design import KEY_COUNTS

HERE = Path(__file__).resolve().parent
CHANNELS = ["mouse", "head"]  # the gaze block was skipped (see the report, §5.3)


@plots._styled
def figure(t: pd.DataFrame, out: Path) -> None:
    fig, axes = plots._figure(1, 2, 6.6, 2.8, sharey=True)
    x_of = {k: i for i, k in enumerate(KEY_COUNTS)}
    for ax, decoder in zip(axes[0], ["ngram", "llm"]):
        for j, channel in enumerate(CHANNELS):
            c = t[(t["decoder"] == decoder) & (t["channel"] == channel)]
            dx = (j - 0.5) * 0.12
            ax.scatter([x_of[k] + dx for k in c["keys"]], c["wpm"], s=16, color=plots.CHANNEL_COLORS[channel],
                       alpha=0.45, linewidths=0, zorder=2)  # fmt: skip
            m = c.groupby("keys")["wpm"].mean().reindex(KEY_COUNTS)
            ax.plot(np.arange(len(KEY_COUNTS)) + dx, m.to_numpy(), color=plots.CHANNEL_COLORS[channel], lw=2,
                    marker="o", ms=7, mec=plots.SURFACE, mew=1.5, zorder=3)  # fmt: skip
        ax.set_xticks(range(len(KEY_COUNTS)), [f"K = {k}" for k in KEY_COUNTS])
        ax.set_xlim(-0.4, len(KEY_COUNTS) - 0.6)
        ax.set_title(f"{plots.DECODER_NAMES[decoder]} decoder", color=plots.INK)
    axes[0][0].set_ylabel("Entry rate (WPM)")
    axes[0][0].set_ylim(0, 10)
    handles = [Line2D([], [], color=plots.CHANNEL_COLORS[c], marker="o", lw=2, ms=6, mec=plots.SURFACE, mew=1.5,
                      label=c) for c in CHANNELS]  # fmt: skip
    handles.append(Line2D([], [], color=plots.MUTED, marker="o", lw=0, ms=4, alpha=0.6, label="single phrase"))
    fig.legend(handles=handles, loc="upper center", ncol=3, bbox_to_anchor=(0.5, 1.06))
    fig.savefig(out, dpi=200, bbox_inches="tight", facecolor=plots.SURFACE)


def main(trials_csv: str) -> None:
    t = pd.read_csv(trials_csv)
    t = t[t["included"] & ~t["practice"]].copy()
    t["cer"] = t["msdErrorRate"]  # already in percent
    figure(t, HERE / "figures" / "pilot_wpm.png")

    cell = (t.groupby(["channel", "keys", "decoder"])
             .agg(n=("wpm", "size"), wpm=("wpm", "mean"), cer=("cer", "mean"), keyErr=("keyErrorRate", "mean"),
                  top1=("top1Rate", "mean"), nexts=("nextsPerWord", "mean"), deletes=("deletes", "mean"))
             .reset_index())  # fmt: skip
    cell["channel"] = pd.Categorical(cell["channel"], CHANNELS, ordered=True)
    cell = cell.sort_values(["channel", "keys", "decoder"], ascending=[True, True, False])
    pd.set_option("display.width", 200)
    print(cell.round(3).to_string(index=False))
    print()
    for by in (["channel"], ["channel", "decoder"], ["channel", "keys"]):
        print(t.groupby(by).agg(n=("wpm", "size"), wpm=("wpm", "mean"), sd=("wpm", "std"), cer=("cer", "mean"),
                                keyErr=("keyErrorRate", "mean"), top1=("top1Rate", "mean"),
                                nexts=("nextsPerWord", "mean")).round(3).to_string())  # fmt: skip
        print()
    print("test trials:", len(t), "| total typing time (min):", round(t["durationS"].sum() / 60, 1))


if __name__ == "__main__":
    main(sys.argv[1])
