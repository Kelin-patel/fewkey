"""Entry-rate model: why is a key count fast or slow on a channel? (methodology-data.md §7.4,
keyboard-design.md §4.3–4.4, STUDY_PROTOCOL §8.)

Per-trial covariates:
* `minLetterSideDeg`  smaller letter-key side (condition_start geometry);
* `sigmaDeg`          the participant's per-axis pointing SD on the channel, from the validation
                      report before the trial: sqrt((meanErrDeg² + meanSdDeg²) / 2) (mouse:
                      design.MOUSE_SIGMA_DEG);
* `kspc`              measured selections per character;
* `wordsPerChar`      presented words / (characters + 1), i.e. 1 / (characters per word + 1) with
                      the space counted, so a per-word cost v adds v·wordsPerChar seconds per character;
* `fittsId`           mean Fitts index of difficulty of the trial's selections, log2(A/W + 1), with
                      A the distance between consecutive selected targets' centres (the first from
                      the centred Start target) and W the selected target's smaller side;
* `meanRank`, `hCtxBits`  contextual ambiguity of the layout × decoder (offline_sim.csv; without
                      it, meanRank comes from the recorded values in offline.py and hCtxBits is NaN).

Models:
(a) mechanistic, per channel c (scipy curve_fit; ARCHITECTURE §11):
        WPM = 12 / (KSPC · (a_c + b_c·ID + T_dwell) + v_c / (chars/word + 1)),
        T_dwell = (lockOnMs + dwellMs) / 1000,
    i.e. seconds per selection = a constant, a Fitts movement term and the dwell, plus a per-word
    verification / commit overhead v_c. ID is the nominal index of difficulty: with dwell selection
    the pointer must stay inside the target, so endpoint scatter cannot give an effective width;
(b) linearised mixed model (statsmodels MixedLM, participant random intercept):
        log(WPM) ~ log(minLetterSideDeg / σ) + meanRank + channel.
Both are validated leave-one-participant-out (fixed effects only for the held-out participant)
against a cell-means baseline. The sweet-spot table predicts WPM for K ∈ {3, 5, 8} × channel ×
decoder and marks the best K.

Caveat (methodology-data.md §7.4): within a channel, K sets key size, distance and ambiguity at
once, so the covariates are only separable through σ (participants, channels) and the decoder.
"""

import math
from dataclasses import dataclass
from functools import cache

import numpy as np
import pandas as pd
import statsmodels.formula.api as smf
from scipy.optimize import curve_fit

from .design import CHANNELS, DECODERS, DEFAULT_LAYOUT, KEY_COUNTS, ScreenGeometry, screen_geometry
from .metrics import trial_window
from .offline import decoder_accuracy
from .stats import fit_with_optimizers

CELL = ["channel", "keys", "decoder"]
# Leave-one-participant-out needs a few participants to train on.
MIN_CV_PARTICIPANTS = 3

# ---------------------------------------------------------------------------
# Covariates
# ---------------------------------------------------------------------------


def trial_fitts_id(events: list[dict], geometry: ScreenGeometry, start: tuple[float, float]) -> float:
    """Mean log2(A/W + 1) over the trial's dwell selections; a repeat on the same key has ID 0."""
    prev, ids = start, []
    for e in trial_window(events):
        if e.get("type") != "dwell" or e.get("ev") != "select":
            continue
        role, index = e.get("role"), e.get("index")
        if role == "letter" and isinstance(index, int) and 0 <= index < len(geometry.letters):
            rect = geometry.letters[index]
        elif role in geometry.controls:
            rect = geometry.controls[role]
        else:
            continue
        ids.append(math.log2(math.hypot(rect.cx - prev[0], rect.cy - prev[1]) / rect.min_side + 1.0))
        prev = (rect.cx, rect.cy)
    return float(np.mean(ids)) if ids else math.nan


@cache
def _geometry(width: float, height: float, keys: int) -> ScreenGeometry:
    return screen_geometry(width, height, keys)


def add_covariates(trials: pd.DataFrame, events: dict[str, list[dict]], offline: pd.DataFrame | None) -> pd.DataFrame:
    """The model covariates of every trial (see the module docstring)."""
    t = trials.copy()
    t["fittsId"] = [
        trial_fitts_id(events[tid], _geometry(r.viewportW, r.viewportH, r.keys), (r.viewportW / 2, r.viewportH / 2))
        for tid, r in zip(t.index, t.itertuples(index=False))
    ]
    t["tDwell"] = (t["lockOnMs"] + t["dwellMs"]) / 1000.0
    t["wordsPerChar"] = t["phraseWords"] / (t["phraseChars"] + 1)
    t["logSizeRatio"] = np.log(t["minLetterSideDeg"].astype(float) / t["sigmaDeg"].astype(float))
    accuracy = decoder_accuracy(offline)  # falls back to the recorded simulation without the CSV
    t["meanRank"] = [accuracy.get((lay, dec), (np.nan, np.nan))[1] for lay, dec in zip(t["layoutId"], t["decoder"])]
    if offline is not None:
        h_ctx = offline.set_index(["layout", "decoder"])["hCtxBits"]
        t["hCtxBits"] = [h_ctx.get((lay, dec), np.nan) for lay, dec in zip(t["layoutId"], t["decoder"])]
    else:
        t["hCtxBits"] = np.nan
    return t


# ---------------------------------------------------------------------------
# (a) Mechanistic model
# ---------------------------------------------------------------------------


MECHANISTIC_X = ("kspc", "fittsId", "tDwell", "wordsPerChar")


def mechanistic_wpm(x, a: float, b: float, v: float):
    """WPM = 12 / (KSPC · (a + b·ID + T_dwell) + v·wordsPerChar); x = the MECHANISTIC_X columns."""
    kspc, fid, tdwell, words_per_char = x
    return 12.0 / (kspc * (a + b * fid + tdwell) + v * words_per_char)


def _mechanistic_x(df: pd.DataFrame) -> tuple[np.ndarray, ...]:
    return tuple(df[c].to_numpy(float) for c in MECHANISTIC_X)


def _usable(df: pd.DataFrame) -> pd.DataFrame:
    ok = (df["wpm"] > 0) & (df["kspc"] > 0) & np.isfinite(df[["fittsId", "tDwell", "wordsPerChar"]]).all(axis=1)
    return df[ok]


def fit_mechanistic(df: pd.DataFrame) -> pd.DataFrame:
    """(a_c, b_c, v_c) with standard errors per channel."""
    rows = []
    for channel in [c for c in CHANNELS if c in set(df["channel"])]:
        d = _usable(df[df["channel"] == channel])
        x, y = _mechanistic_x(d), d["wpm"].to_numpy(float)
        try:
            popt, pcov = curve_fit(mechanistic_wpm, x, y, p0=(0.5, 0.1, 0.5), maxfev=20000)
        except (RuntimeError, ValueError) as exc:
            failed = dict.fromkeys(("a", "b", "v", "seA", "seB", "seV", "rmse"), np.nan)
            rows.append({"channel": channel, **failed, "n": len(d), "ok": False, "error": str(exc)[:80]})
            continue
        rows.append(
            {
                "channel": channel,
                **dict(zip(("a", "b", "v"), popt)),
                **dict(zip(("seA", "seB", "seV"), np.sqrt(np.diag(pcov)))),
                "rmse": float(np.sqrt(np.mean((y - mechanistic_wpm(x, *popt)) ** 2))),
                "n": len(d),
                "ok": True,
            }
        )
    return pd.DataFrame(rows)


def predict_mechanistic(params: pd.DataFrame, df: pd.DataFrame) -> np.ndarray:
    p = params.set_index("channel")
    a, b, v = (df["channel"].map(p[k]).to_numpy(float) for k in ("a", "b", "v"))
    return mechanistic_wpm(_mechanistic_x(df), a, b, v)


# ---------------------------------------------------------------------------
# (b) Linearised mixed model
# ---------------------------------------------------------------------------


def linear_formula(df: pd.DataFrame) -> str:
    terms = ["logSizeRatio"]
    if df["meanRank"].notna().all():
        terms.append("meanRank")
    if df["channel"].nunique() > 1:
        terms.append("C(channel)")
    return "logWpm ~ " + " + ".join(terms)


def fit_linear(df: pd.DataFrame):
    """MixedLM with a participant random intercept (OLS if it cannot be fitted)."""
    d = df.dropna(subset=["logWpm", "logSizeRatio"])
    formula = linear_formula(d)
    result, _ = fit_with_optimizers(smf.mixedlm(formula, d, groups="participant"), [])
    return result if result is not None else smf.ols(formula, d).fit()


def linear_coefficients(result) -> pd.DataFrame:
    fe = getattr(result, "fe_params", result.params)
    se = getattr(result, "bse_fe", result.bse)
    out = pd.DataFrame({"term": fe.index, "estimate": fe.values, "se": se.values})
    out["z"] = out["estimate"] / out["se"]
    return out


# ---------------------------------------------------------------------------
# Cross-validation and the sweet spot
# ---------------------------------------------------------------------------


def _scores(y: np.ndarray, pred: np.ndarray) -> tuple[float, float]:
    ok = np.isfinite(pred) & np.isfinite(y)
    y, pred = y[ok], pred[ok]
    rmse = float(np.sqrt(np.mean((y - pred) ** 2)))
    r2 = float(1 - np.sum((y - pred) ** 2) / np.sum((y - y.mean()) ** 2))
    return rmse, r2


def lopo_cv(df: pd.DataFrame) -> pd.DataFrame:
    """Leave-one-participant-out RMSE (WPM) and R² for the two models and a cell-means baseline."""
    d = _usable(df.dropna(subset=["logWpm", "logSizeRatio"]))
    preds = {"mechanistic": [], "linear mixed": [], "cell means (baseline)": []}
    truth = []
    for p in sorted(d["participant"].unique()):
        train, test = d[d["participant"] != p], d[d["participant"] == p]
        truth.append(test["wpm"].to_numpy(float))
        preds["mechanistic"].append(predict_mechanistic(fit_mechanistic(train), test))
        preds["linear mixed"].append(np.exp(np.asarray(fit_linear(train).predict(test))))
        means = train.groupby(CELL)["wpm"].mean()
        preds["cell means (baseline)"].append(
            np.array([means.get(tuple(r), np.nan) for r in test[CELL].itertuples(index=False)])
        )
    y = np.concatenate(truth)
    rows = []
    for name, parts in preds.items():
        rmse, r2 = _scores(y, np.concatenate(parts))
        rows.append({"model": name, "rmseWpm": rmse, "r2": r2, "nTrials": len(y), "folds": len(truth)})
    return pd.DataFrame(rows)


def sweet_spot(df: pd.DataFrame, mech: pd.DataFrame, linear_result) -> pd.DataFrame:
    """Observed and predicted WPM for every K × channel × decoder, with the best K marked.

    Mechanistic predictions use the cell's mean KSPC, Fitts ID, dwell and words per character; the
    linear model uses
    the channel's median σ, the key size of K, and the layout × decoder's mean rank.
    """
    d = _usable(df)
    cell = d.groupby(CELL).agg(
        kspc=("kspc", "mean"), fittsId=("fittsId", "mean"), tDwell=("tDwell", "mean"), wordsPerChar=("wordsPerChar", "mean"),
        minLetterSideDeg=("minLetterSideDeg", "mean"), meanRank=("meanRank", "mean"),
    )  # fmt: skip
    observed = d.groupby(["participant", *CELL])["wpm"].mean().groupby(CELL).mean()
    sigma = d.groupby("channel")["sigmaDeg"].median()
    rows = []
    for channel, keys, decoder in [(c, k, dec) for c in CHANNELS for k in KEY_COUNTS for dec in DECODERS]:
        if (channel, keys, decoder) not in cell.index:
            continue
        c = cell.loc[(channel, keys, decoder)]
        mech_pred = predict_mechanistic(mech, pd.DataFrame([{**c.to_dict(), "channel": channel}]))[0]
        grid = pd.DataFrame(
            [{"channel": channel, "logSizeRatio": math.log(c["minLetterSideDeg"] / sigma[channel]),
              "meanRank": c["meanRank"]}]  # fmt: skip
        )
        rows.append(
            {
                "channel": channel,
                "decoder": decoder,
                "keys": keys,
                "layoutId": DEFAULT_LAYOUT[keys],
                "observedWpm": observed.get((channel, keys, decoder), np.nan),
                "mechanisticWpm": float(mech_pred),
                "linearWpm": float(np.exp(np.asarray(linear_result.predict(grid))[0])),
            }
        )
    out = pd.DataFrame(rows)
    for col in ("observedWpm", "mechanisticWpm", "linearWpm"):
        best = out.groupby(["channel", "decoder"])[col].transform("max")
        out[f"best_{col}"] = out[col] == best
    return out


@dataclass
class EntryRateModel:
    covariates: pd.DataFrame
    mechanistic: pd.DataFrame
    linear: pd.DataFrame
    linear_formula: str
    cv: pd.DataFrame
    sweet_spot: pd.DataFrame


def run_model(trials: pd.DataFrame, events: dict[str, list[dict]], offline: pd.DataFrame | None) -> EntryRateModel:
    df = add_covariates(trials, events, offline)
    mech = fit_mechanistic(df)
    linear = fit_linear(df)
    return EntryRateModel(
        covariates=df,
        mechanistic=mech,
        linear=linear_coefficients(linear),
        linear_formula=linear.model.formula,
        cv=lopo_cv(df) if df["participant"].nunique() >= MIN_CV_PARTICIPANTS else pd.DataFrame(),
        sweet_spot=sweet_spot(df, mech, linear),
    )
