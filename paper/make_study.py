"""User-study table, statistics and figure for the report.

Participants U01, U02, ... each ran one session of the reduced protocol with head pointing only:
one test phrase in each of the 6 key-count x decoder conditions, Raw NASA-TLX after each.
Reads the trials.csv and tlx.csv that `python -m fewkey_analysis report --include "reduced protocol"`
writes. Run from analysis/:

    uv run python ../paper/make_study.py <out>/tables
"""

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from matplotlib.lines import Line2D
from scipy import stats
from statsmodels.stats.anova import AnovaRM

from fewkey_analysis import plots
from fewkey_analysis.design import KEY_COUNTS

HERE = Path(__file__).resolve().parent
DECODERS = ["ngram", "llm"]


def ci95(x: pd.Series) -> float:
    x = x.dropna()
    return float(stats.t.ppf(0.975, len(x) - 1) * x.std(ddof=1) / np.sqrt(len(x))) if len(x) > 1 else float("nan")


@plots._styled
def figure(cells: pd.DataFrame, out: Path) -> None:
    fig, axes = plots._figure(1, 1, 4.6, 3.0)
    ax = axes[0][0]
    x_of = {k: i for i, k in enumerate(KEY_COUNTS)}
    for j, decoder in enumerate(DECODERS):
        c = cells[cells["decoder"] == decoder]
        dx = (j - 0.5) * 0.14
        ax.scatter([x_of[k] + dx for k in c["keys"]], c["wpm"], s=14, color=plots.DECODER_COLORS[decoder],
                   alpha=0.35, linewidths=0, zorder=2)  # fmt: skip
        g = c.groupby("keys")["wpm"]
        m, e = g.mean().reindex(KEY_COUNTS), g.agg(ci95).reindex(KEY_COUNTS)
        ax.errorbar(np.arange(len(KEY_COUNTS)) + dx, m.to_numpy(), yerr=np.nan_to_num(e.to_numpy()),
                    color=plots.DECODER_COLORS[decoder], lw=2, elinewidth=1.2, capsize=0, marker="o", ms=7,
                    mec=plots.SURFACE, mew=1.5, zorder=3)  # fmt: skip
    ax.set_xticks(range(len(KEY_COUNTS)), [f"K = {k}" for k in KEY_COUNTS])
    ax.set_xlim(-0.4, len(KEY_COUNTS) - 0.6)
    ax.set_ylim(0, None)
    ax.set_ylabel("Entry rate (WPM)")
    handles = [Line2D([], [], color=plots.DECODER_COLORS[d], marker="o", lw=2, ms=6, mec=plots.SURFACE, mew=1.5,
                      label=plots.DECODER_NAMES[d] + " decoder") for d in DECODERS]  # fmt: skip
    handles.append(Line2D([], [], color=plots.MUTED, marker="o", lw=0, ms=4, alpha=0.6, label="one participant"))
    fig.legend(handles=handles, loc="upper center", ncol=3, bbox_to_anchor=(0.5, 1.08))
    fig.savefig(out, dpi=200, bbox_inches="tight", facecolor=plots.SURFACE)


def rm_anova(cells: pd.DataFrame, dv: str) -> dict:
    d = cells.dropna(subset=[dv])
    complete = d.groupby("participant").size()
    d = d[d["participant"].isin(complete[complete == 6].index)]
    if d["participant"].nunique() < 3:
        return {}
    res = AnovaRM(d, dv, "participant", within=["keys", "decoder"]).fit().anova_table
    return {idx: {"F": round(float(r["F Value"]), 2), "df1": int(r["Num DF"]), "df2": int(r["Den DF"]),
                  "p": float(r["Pr > F"])} for idx, r in res.iterrows()}  # fmt: skip


def main(tables: str) -> None:
    tables = Path(tables)
    t = pd.read_csv(tables / "trials.csv")
    t = t[t["participant"].astype(str).str.startswith("U") & t["included"] & ~t["practice"] & (t["channel"] == "head")]
    tlx = pd.read_csv(tables / "tlx.csv")
    tlx = tlx[tlx["participant"].astype(str).str.startswith("U") & (tlx["channel"] == "head")]
    cells = t[["participant", "keys", "decoder", "wpm", "msdErrorRate", "keyErrorRate", "top1Rate", "nextsPerWord",
               "deletes", "durationS"]].merge(tlx[["participant", "keys", "decoder", "rtlx"]],
                                              on=["participant", "keys", "decoder"], how="left")  # fmt: skip
    cells["keyErr"] = 100 * cells["keyErrorRate"]
    cells["top1"] = 100 * cells["top1Rate"]
    n = cells["participant"].nunique()
    print(f"participants: {n} ({', '.join(sorted(cells['participant'].unique()))}); test phrases: {len(cells)}; "
          f"typing time {cells['durationS'].sum() / 60:.1f} min")  # fmt: skip

    measures = ["wpm", "msdErrorRate", "keyErr", "top1", "nextsPerWord", "rtlx"]
    rows = []
    for (k, d), g in cells.groupby(["keys", "decoder"]):
        row = {"keys": k, "decoder": d, "n": len(g)}
        for m in measures:
            row[m] = g[m].mean()
            row[m + "_sd"] = g[m].std(ddof=1)
        row["wpm_ci"] = ci95(g["wpm"])
        rows.append(row)
    table = pd.DataFrame(rows)
    table["decoder"] = pd.Categorical(table["decoder"], DECODERS, ordered=True)
    table = table.sort_values(["keys", "decoder"])
    pd.set_option("display.width", 220)
    print(table.round(2).to_string(index=False))

    pk = cells.groupby(["participant", "keys"])[["wpm", "keyErr", "nextsPerWord", "rtlx"]].mean().reset_index()
    pdec = cells.groupby(["participant", "decoder"])[["wpm", "top1", "nextsPerWord", "rtlx"]].mean().reset_index()
    print("\nby keys (participant means):\n", pk.groupby("keys")[["wpm", "keyErr", "nextsPerWord", "rtlx"]].agg(["mean", "std"]).round(2))
    print("\nby decoder (participant means):\n", pdec.groupby("decoder")[["wpm", "top1", "nextsPerWord", "rtlx"]].agg(["mean", "std"]).round(2))
    overall = cells.groupby("participant")[["wpm", "msdErrorRate", "keyErr", "rtlx"]].mean()
    print("\noverall per participant:\n", overall.round(2).to_string())

    summary = {"n": n, "phrases": int(len(cells)),
               "overall": {c: [round(float(overall[c].mean()), 2), round(float(overall[c].std(ddof=1)), 2)] for c in overall},
               "errorFreePhrases": int((cells["msdErrorRate"] == 0).sum())}  # fmt: skip
    if n >= 3:
        wide = pdec.pivot(index="participant", columns="decoder")
        for m in ["wpm", "nextsPerWord", "top1", "rtlx"]:
            a, b = wide[(m, "llm")], wide[(m, "ngram")]
            ok = a.notna() & b.notna()
            tt = stats.ttest_rel(a[ok], b[ok])
            summary[f"decoder_{m}"] = {"llm": round(float(a.mean()), 2), "ngram": round(float(b.mean()), 2),
                                       "t": round(float(tt.statistic), 2), "df": int(ok.sum() - 1), "p": float(tt.pvalue)}  # fmt: skip
        wk = pk.pivot(index="participant", columns="keys")
        for m in ["wpm", "keyErr", "nextsPerWord", "rtlx"]:
            cols = [wk[(m, k)] for k in KEY_COUNTS]
            ok = np.all([c.notna() for c in cols], axis=0)
            fr = stats.friedmanchisquare(*[c[ok] for c in cols])
            summary[f"keys_{m}"] = {str(k): round(float(wk[(m, k)].mean()), 2) for k in KEY_COUNTS} | {
                "chi2": round(float(fr.statistic), 2), "p": float(fr.pvalue)}
        for m in ["wpm", "nextsPerWord", "rtlx"]:
            summary[f"anova_{m}"] = rm_anova(cells, m)
    print("\n" + json.dumps(summary, indent=1))
    (HERE / "study_summary.json").write_text(json.dumps(summary, indent=1))
    figure(cells, HERE / "figures" / "study_wpm.png")


if __name__ == "__main__":
    main(sys.argv[1])
