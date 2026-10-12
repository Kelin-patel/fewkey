"""Descriptive tables and mixed models (STUDY_PROTOCOL §8; methodology-data.md §6.3).

* Descriptives: per participant × cell means first, then the mean, SD and t-based 95% CI over
  participants (the unit of replication in a within-subjects design).
* Entry rate: LMM log(WPM) ~ Channel × Keys × Decoder + Session with crossed random intercepts
  for participant and phrase. statsmodels fits crossed effects as variance components inside a
  single all-encompassing group (`groups='one'`, `vc_formula`), as tested in methodology-data.md.
  If that fit fails, the fallbacks are a participant random intercept only, then OLS with
  participant-clustered SEs; the model actually used and its convergence are recorded.
* Errors: the same model on logit((count + 0.5) / (n + 1)) of key errors / letter selections,
  MSD / max(|P|, |T|) and word errors / words (the empirical logit, Cox 1970).
* RTLX: the same fixed effects with a participant random intercept (one rating per cell).
* Learning: the WPM model plus Session × Keys and Session × Channel.

Factors use sum-to-zero coding, so each term's Wald χ² test is a Type-III test. Estimated
marginal means average the model's predictions over the other factors with equal weights (like
emmeans); pairwise Keys contrasts within each Channel × Decoder cell are z-tests from the
fixed-effect covariance, Holm-corrected within each Channel × Decoder family (emmeans
`pairwise ~ Keys | Channel*Decoder, adjust = "holm"`).
"""

import itertools
import math
import warnings
from dataclasses import dataclass, field

import numpy as np
import pandas as pd
import statsmodels.formula.api as smf
from patsy import build_design_matrices
from scipy import stats as sps
from scipy.optimize import curve_fit
from statsmodels.stats.multitest import multipletests

from .design import CHANNELS, DECODERS, KEY_COUNTS

CELL = ["channel", "keys", "decoder"]
FACTOR_LEVELS = {"channel": list(CHANNELS), "keys": list(KEY_COUNTS), "decoder": list(DECODERS)}
# Per-trial measures summarised in the descriptive tables.
DESCRIPTIVE_MEASURES = (
    "wpm", "msdErrorRate", "wer", "keyErrorRate", "kspc", "nextsPerWord", "abortedPerChar",
    "reentriesPerSelection", "top1Rate", "trackingLostFrac",
)  # fmt: skip
# Measures bounded above (proportions); every measure is non-negative. CI bounds are truncated to
# these ranges, since a t interval on a rate near 0 or 1 can leave it.
UPPER_BOUND = {"keyErrorRate": 1.0, "top1Rate": 1.0, "trackingLostFrac": 1.0, "msdErrorRate": 100.0}
# Error-rate models: name -> (error count column, opportunities column).
ERROR_MODELS = {
    "keyErrors": ("keyErrors", "letterSelections"),
    "msd": ("msdCount", "msdN"),
    "wer": ("werCount", "phraseWords"),
}

# ---------------------------------------------------------------------------
# Descriptives
# ---------------------------------------------------------------------------


def mean_ci(values, level: float = 0.95) -> tuple[int, float, float, float, float]:
    """(n, mean, SD, CI low, CI high) with a t interval; NaN bounds for n < 2."""
    x = pd.Series(values, dtype=float).dropna()
    n = len(x)
    if n == 0:
        return 0, math.nan, math.nan, math.nan, math.nan
    m = float(x.mean())
    if n < 2:
        return n, m, math.nan, math.nan, math.nan
    sd = float(x.std(ddof=1))
    half = float(sps.t.ppf(0.5 + level / 2, n - 1)) * sd / math.sqrt(n)
    return n, m, sd, m - half, m + half


def participant_means(df: pd.DataFrame, measures, by: list[str]) -> pd.DataFrame:
    """Mean of each measure per participant × `by` cell."""
    return df.groupby(["participant", *by], observed=True)[list(measures)].mean().reset_index()


def describe(df: pd.DataFrame, measures=None, by: list[str] = CELL) -> pd.DataFrame:
    """Long table: by…, measure, n (participants), mean, sd, ciLow, ciHigh (truncated to the
    measure's range)."""
    measures = list(measures or [m for m in DESCRIPTIVE_MEASURES if m in df])
    pm = participant_means(df, measures, by)
    rows = []
    for cell, grp in pm.groupby(by, observed=True):
        cell = cell if isinstance(cell, tuple) else (cell,)
        for m in measures:
            n, mu, sd, lo, hi = mean_ci(grp[m])
            lo, hi = max(lo, 0.0), min(hi, UPPER_BOUND.get(m, math.inf))
            rows.append({**dict(zip(by, cell)), "measure": m, "n": n, "mean": mu, "sd": sd, "ciLow": lo, "ciHigh": hi})
    return pd.DataFrame(rows)


# ---------------------------------------------------------------------------
# Model fitting
# ---------------------------------------------------------------------------


@dataclass
class ModelFit:
    """A fitted model and everything the report needs from it."""

    name: str
    response: str
    formula: str
    structure: str  # random-effects structure actually used
    method: str
    converged: bool
    n_obs: int
    n_participants: int
    n_phrases: int
    variance: dict[str, float]
    notes: list[str]
    factors: list[str]
    result: object = field(repr=False)
    data: pd.DataFrame = field(repr=False)

    @property
    def fe_params(self) -> pd.Series:
        return getattr(self.result, "fe_params", self.result.params)

    @property
    def fe_cov(self) -> np.ndarray:
        k = len(self.fe_params)
        return np.asarray(self.result.cov_params())[:k, :k]

    def summary_row(self) -> dict:
        return {
            "model": self.name,
            "response": self.response,
            "formula": self.formula,
            "structure": self.structure,
            "method": self.method,
            "converged": self.converged,
            "nObs": self.n_obs,
            "nParticipants": self.n_participants,
            "nPhrases": self.n_phrases,
            **{f"var_{k}": v for k, v in self.variance.items()},
            "notes": "; ".join(self.notes),
        }


def fixed_formula(
    df: pd.DataFrame, response: str, session_interactions: tuple[str, ...] = ()
) -> tuple[str, list[str]]:
    """`response ~ C(channel, Sum)*C(keys, Sum)*C(decoder, Sum) + C(session, Sum)` (+ optional
    session × factor terms), dropping factors that have a single level in `df`."""
    factors = [f for f in CELL if df[f].nunique() > 1]
    terms = ["*".join(f"C({f}, Sum)" for f in factors)] if factors else []
    if df["session"].nunique() > 1:
        terms.append("C(session, Sum)")
        terms += [f"C(session, Sum):C({f}, Sum)" for f in session_interactions if f in factors]
        factors.append("session")
    return f"{response} ~ {' + '.join(terms) or '1'}", factors


def fit_with_optimizers(model, notes: list[str]):
    """Try optimisers in turn; return (result, method) of the first clean convergence, else
    (None, None). "Clean" means converged with finite fixed effects and fixed-effect SEs: lbfgs
    occasionally reports convergence at a degenerate point (NaN SEs), and then bfgs or Powell
    usually succeeds. Notes on failures and boundary estimates are appended to `notes`."""
    for method in ("lbfgs", "bfgs", "powell"):
        try:
            with warnings.catch_warnings(record=True) as caught:
                warnings.simplefilter("always")
                result = model.fit(reml=True, method=method)
                # SEs of variance parameters on the boundary are NaN (sqrt of a negative); only
                # the fixed-effect SEs matter here.
                finite = np.all(np.isfinite(result.fe_params)) and np.all(np.isfinite(np.asarray(result.bse_fe)))
        except (np.linalg.LinAlgError, ValueError, OverflowError) as exc:
            notes.append(f"{method}: {type(exc).__name__}")
            continue
        if result.converged and finite:
            if any("boundary" in str(w.message).lower() for w in caught):
                notes.append("a variance component is on the boundary (estimated as ~0)")
            return result, method
        notes.append(f"{method}: not converged")
    return None, None


def fit_mixed(
    df: pd.DataFrame, response: str, name: str, *, crossed: bool = True, session_interactions: tuple[str, ...] = ()
) -> ModelFit:
    """Fit `response` with the fallback chain described in the module docstring."""
    data = df.dropna(subset=[response]).copy()
    formula, factors = fixed_formula(data, response, session_interactions)
    notes: list[str] = []
    n_part, n_phr = data["participant"].nunique(), data["phrase"].nunique() if "phrase" in data else 0
    common = dict(response=response, formula=formula, n_obs=len(data), n_participants=n_part, factors=factors, data=data)
    if crossed:
        data["one"] = 1
        model = smf.mixedlm(
            formula, data, groups="one", re_formula="0",
            vc_formula={"participant": "0 + C(participant)", "phrase": "0 + C(phrase)"},
        )  # fmt: skip
        result, method = fit_with_optimizers(model, notes)
        if result is not None:
            variance = {**dict(zip(model.exog_vc.names, map(float, result.vcomp))), "residual": float(result.scale)}
            return ModelFit(name, structure="(1|participant) + (1|phrase)", method=method, converged=True,
                            n_phrases=n_phr, variance=variance, notes=notes, result=result, **common)  # fmt: skip
        notes.append("crossed participant + phrase model failed; phrase random effect dropped")
    model = smf.mixedlm(formula, data, groups="participant")
    result, method = fit_with_optimizers(model, notes)
    if result is not None:
        variance = {"participant": float(np.asarray(result.cov_re)[0, 0]), "residual": float(result.scale)}
        return ModelFit(name, structure="(1|participant)", method=method, converged=True, n_phrases=0,
                        variance=variance, notes=notes, result=result, **common)  # fmt: skip
    notes.append("mixed models failed; OLS with participant-clustered SEs")
    groups = pd.factorize(data["participant"])[0]
    result = smf.ols(formula, data).fit(cov_type="cluster", cov_kwds={"groups": groups})
    return ModelFit(name, structure="none (OLS, clustered SE)", method="ols", converged=False, n_phrases=0,
                    variance={"residual": float(result.scale)}, notes=notes, result=result, **common)  # fmt: skip


# ---------------------------------------------------------------------------
# Inference from a fit
# ---------------------------------------------------------------------------


def _design_rows(fit: ModelFit, grid: pd.DataFrame) -> np.ndarray:
    """Fixed-effect design rows for `grid`, built with the fitted formula's own coding (statsmodels
    keeps the patsy DesignInfo of the formula as `model_spec`)."""
    design_info = fit.result.model.data.model_spec
    return np.asarray(build_design_matrices([design_info], grid, return_type="dataframe")[0], dtype=float)


def wald_terms(fit: ModelFit) -> pd.DataFrame:
    """Wald χ² test of every model term (sum coding: Type-III tests)."""
    params = fit.fe_params
    cov = fit.fe_cov
    term_of = [":".join(part.split("[")[0] for part in name.split(":")) for name in params.index]
    rows = []
    for term in dict.fromkeys(term_of):
        if term == "Intercept":
            continue
        idx = [i for i, t in enumerate(term_of) if t == term]
        b = params.values[idx]
        v = cov[np.ix_(idx, idx)]
        chi2 = float(b @ np.linalg.solve(v, b))
        label = term.replace("C(", "").replace(", Sum)", "")
        rows.append({"model": fit.name, "term": label, "df": len(idx), "chi2": chi2, "p": float(sps.chi2.sf(chi2, len(idx)))})
    return pd.DataFrame(rows)


def _cell_grid(fit: ModelFit, by: list[str]) -> tuple[pd.DataFrame, list[np.ndarray]]:
    """For every combination of `by`, the design rows averaged over all other factor levels."""
    levels = {f: sorted(fit.data[f].unique(), key=_level_order(f)) for f in [*CELL, "session"]}
    by = [f for f in by if f in fit.factors or fit.data[f].nunique() == 1]
    combos = list(itertools.product(*(levels[f] for f in by)))
    rows, design = [], []
    others = [f for f in levels if f not in by]
    for combo in combos:
        grid = pd.DataFrame(
            [{**dict(zip(by, combo)), **dict(zip(others, rest))} for rest in itertools.product(*(levels[f] for f in others))]
        )
        grid[fit.response] = 0.0
        design.append(_design_rows(fit, grid).mean(axis=0))
        rows.append(dict(zip(by, combo)))
    return pd.DataFrame(rows), design


def _level_order(factor: str):
    order = FACTOR_LEVELS.get(factor)
    return (lambda v: order.index(v) if v in order else len(order)) if order else (lambda v: v)


def emmeans(fit: ModelFit, by: list[str]) -> pd.DataFrame:
    """Estimated marginal means on the model scale, with Wald 95% CIs."""
    cells, design = _cell_grid(fit, by)
    beta, cov = fit.fe_params.values, fit.fe_cov
    est = np.array([d @ beta for d in design])
    se = np.sqrt([d @ cov @ d for d in design])
    out = cells.assign(model=fit.name, estimate=est, se=se, ciLow=est - 1.96 * se, ciHigh=est + 1.96 * se)
    return out[["model", *cells.columns, "estimate", "se", "ciLow", "ciHigh"]]


def keys_contrasts(fit: ModelFit) -> pd.DataFrame:
    """Pairwise Keys contrasts within each Channel × Decoder cell, Holm-corrected per cell."""
    if "keys" not in fit.factors:
        return pd.DataFrame()
    by = [f for f in ("channel", "decoder") if f in fit.factors]
    cells, design = _cell_grid(fit, [*by, "keys"])
    beta, cov = fit.fe_params.values, fit.fe_cov
    rows = []
    for family, idx in cells.groupby(by, observed=True).groups.items() if by else [((), cells.index)]:
        family = family if isinstance(family, tuple) else (family,)
        part = []
        for i, j in itertools.combinations(idx, 2):
            d = design[i] - design[j]
            est, se = float(d @ beta), float(math.sqrt(d @ cov @ d))
            z = est / se
            part.append(
                {
                    "model": fit.name,
                    **dict(zip(by, family)),
                    "contrast": f"K{cells.at[i, 'keys']} - K{cells.at[j, 'keys']}",
                    "estimate": est,
                    "se": se,
                    "z": z,
                    "p": float(2 * sps.norm.sf(abs(z))),
                    "ciLow": est - 1.96 * se,
                    "ciHigh": est + 1.96 * se,
                }
            )
        holm = multipletests([r["p"] for r in part], method="holm")[1]
        rows += [{**r, "pHolm": float(h)} for r, h in zip(part, holm)]
    return pd.DataFrame(rows)


# ---------------------------------------------------------------------------
# The whole analysis
# ---------------------------------------------------------------------------


def learning_curves(df: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Learning within each channel: (mean WPM per test-phrase number X = 1, 2, … counted per
    participant and channel across sessions; power-law fit WPM = a·X^b per channel on the trials,
    Wobbrock 2007 Eq. 3.5)."""
    t = df.sort_values(["participant", "session", "trialIndex"]).copy()
    t["ordinal"] = t.groupby(["participant", "channel"]).cumcount() + 1
    points = t.groupby(["channel", "ordinal"])["wpm"].mean().reset_index()
    fits = []
    for channel, c in t.groupby("channel"):
        try:
            (a, b), _ = curve_fit(lambda x, a, b: a * np.power(x, b), c["ordinal"].to_numpy(float),
                                  c["wpm"].to_numpy(float), p0=(5.0, 0.05))  # fmt: skip
        except RuntimeError:
            continue
        fits.append({"channel": channel, "a": a, "b": b, "nTrials": len(c)})
    return points, pd.DataFrame(fits, columns=["channel", "a", "b", "nTrials"])


def logit_rate(count, n) -> pd.Series:
    """Empirical logit of count/n: log((count + 0.5) / (n − count + 0.5))."""
    count, n = pd.to_numeric(count, errors="coerce").astype(float), pd.to_numeric(n, errors="coerce").astype(float)
    count = np.minimum(count, n)
    p = (count + 0.5) / (n + 1)
    return np.log(p / (1 - p)).where(n > 0)


@dataclass
class StatsResults:
    descriptives: pd.DataFrame
    descriptives_by_session: pd.DataFrame
    wpm_by_session: pd.DataFrame
    learning_points: pd.DataFrame
    learning_fits: pd.DataFrame
    tlx_descriptives: pd.DataFrame
    fits: dict[str, ModelFit]
    terms: pd.DataFrame
    contrasts: pd.DataFrame
    emmeans: pd.DataFrame

    def models_table(self) -> pd.DataFrame:
        return pd.DataFrame([f.summary_row() for f in self.fits.values()])


def run_stats(trials: pd.DataFrame, tlx: pd.DataFrame) -> StatsResults:
    """Every table and model of the report, on the analysis trials (exclusions already applied)."""
    df = trials.copy()
    for name, (count, n) in ERROR_MODELS.items():
        df[f"logit_{name}"] = logit_rate(df[count], df[n])
    fits = {"wpm": fit_mixed(df, "logWpm", "wpm")}
    for name in ERROR_MODELS:
        fits[name] = fit_mixed(df, f"logit_{name}", name)
    fits["wpm_learning"] = fit_mixed(df, "logWpm", "wpm_learning", session_interactions=("keys", "channel"))
    tlx_desc = pd.DataFrame()
    if len(tlx) and tlx["participant"].nunique() > 1:
        fits["rtlx"] = fit_mixed(tlx, "rtlx", "rtlx", crossed=False)
        tlx_desc = describe(tlx, ["rtlx"])
    main = [f for k, f in fits.items() if k != "wpm_learning"]
    points, power = learning_curves(df)
    return StatsResults(
        descriptives=describe(df),
        descriptives_by_session=describe(df, ["wpm", "msdErrorRate", "keyErrorRate"], by=["channel", "keys", "session"]),
        wpm_by_session=describe(df, ["wpm"], by=["channel", "session"]),
        learning_points=points,
        learning_fits=power,
        tlx_descriptives=tlx_desc,
        fits=fits,
        terms=pd.concat([wald_terms(f) for f in fits.values()], ignore_index=True),
        contrasts=pd.concat([keys_contrasts(f) for f in main], ignore_index=True),
        emmeans=pd.concat([emmeans(f, CELL) for f in main], ignore_index=True),
    )
