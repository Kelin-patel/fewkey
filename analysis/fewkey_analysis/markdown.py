"""Minimal Markdown rendering for the report (no tabulate dependency)."""

import math

import pandas as pd


def fmt_num(value, digits: int = 2) -> str:
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return "–"
    if isinstance(value, (bool,)):
        return "yes" if value else "no"
    if isinstance(value, int) or (isinstance(value, float) and value.is_integer() and abs(value) >= 1000):
        return f"{int(value):,}"
    if isinstance(value, float):
        return f"{value:.{digits}f}"
    return str(value)


def fmt_p(p) -> str:
    if p is None or (isinstance(p, float) and math.isnan(p)):
        return "–"
    return "< .001" if p < 0.001 else f"{p:.3f}".lstrip("0")


def fmt_ci(mean, low, high, digits: int = 2, scale: float = 1.0) -> str:
    if mean is None or (isinstance(mean, float) and math.isnan(mean)):
        return "–"
    if low is None or (isinstance(low, float) and math.isnan(low)):
        return fmt_num(mean * scale, digits)
    return f"{mean * scale:.{digits}f} [{low * scale:.{digits}f}, {high * scale:.{digits}f}]"


def table(df: pd.DataFrame, digits: int | dict[str, int] = 2, formatters: dict | None = None) -> str:
    """A GitHub-flavoured Markdown table; numbers right-aligned."""
    if df.empty:
        return "_(no rows)_"
    formatters = formatters or {}

    def cell(col: str, v) -> str:
        if col in formatters:
            return formatters[col](v)
        d = digits.get(col, 2) if isinstance(digits, dict) else digits
        return fmt_num(v.item() if hasattr(v, "item") else v, d)

    cols = list(df.columns)
    numeric = [pd.api.types.is_numeric_dtype(df[c]) and not pd.api.types.is_bool_dtype(df[c]) for c in cols]
    lines = [
        "| " + " | ".join(str(c) for c in cols) + " |",
        "| " + " | ".join("---:" if n else "---" for n in numeric) + " |",
    ]
    for row in df.itertuples(index=False):
        lines.append("| " + " | ".join(cell(c, v).replace("|", "\\|") for c, v in zip(cols, row)) + " |")
    return "\n".join(lines)


def figure(path: str, caption: str) -> str:
    return f"![{caption}]({path})\n\n*{caption}*"
