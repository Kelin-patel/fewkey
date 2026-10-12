"""Benchmark language models for FewKey's word decoder and write server/BENCHMARK.md.

Quality: word-level top-1 / top-5 with *oracle left context* (every earlier word of the phrase is
already correct, as in word-at-a-time entry with a candidate list) on the eligible MacKenzie
phrases, for the ACD layouts K = 3, 5, 8. A target's candidates are the 64 most frequent lexicon
words sharing its key code; a target outside them is a miss for every decoder. Ties keep frequency
order. Baselines: unigram frequency and bigram stupid backoff (bench/corpus.py).

Latency: warm, end-to-end ``LMScorer.score_words`` calls (tokenisation, forward passes, transfer
of the results) with a 10-word context and the cache cleared before every call, for 64 and 200
candidates (one decode) and 600 / 1600 (a K=3 / K=8 prefetch of 200-word pools,
ARCHITECTURE.md section 8). Candidates are drawn uniformly from the 20k most frequent words.

Every run is stored in bench/results.json (keyed by model, device, dtype, format and phrase count),
and the generated part of BENCHMARK.md is rebuilt from that file, so runs can be added piecemeal.

Usage, from server/:
    uv run python bench/benchmark.py --plan            # the full plan below, then the report
    uv run python bench/benchmark.py --models HuggingFaceTB/SmolLM2-135M --device cpu
    uv run python bench/benchmark.py --report-only     # rebuild BENCHMARK.md from results.json
"""

from __future__ import annotations

import argparse
import gc
import json
import math
import platform
import random
import statistics
import sys
import time
from collections.abc import Callable, Sequence
from datetime import datetime
from pathlib import Path

SERVER_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVER_DIR))

from corpus import (  # noqa: E402  (bench/ is on sys.path when run as a script)
    CANDIDATE_CAP,
    LAYOUTS,
    START,
    Corpus,
    Keymap,
    StupidBackoff,
    code_buckets,
    load_corpus,
    load_phrases,
)

from fewkey_server import config  # noqa: E402
from fewkey_server.formatting import FORMATS  # noqa: E402

GPU_MODELS = [
    "HuggingFaceTB/SmolLM2-1.7B",
    "Qwen/Qwen3-1.7B-Base",
    "HuggingFaceTB/SmolLM2-360M",
    "HuggingFaceTB/SmolLM2-135M",
]
CPU_MODEL = "HuggingFaceTB/SmolLM2-135M"
#: Selection rule (task brief): maximise ACD K=3 top-1 subject to this warm p95 at 200 candidates.
P95_BUDGET_MS = 60.0
SELECTION_LAYOUT = "acd-3"
LATENCY_CONTEXT_WORDS = 10
LATENCY_POOL = 20_000
RESULTS_PATH = SERVER_DIR / "bench" / "results.json"
REPORT_PATH = SERVER_DIR / "BENCHMARK.md"
BEGIN, END = "<!-- BEGIN GENERATED (bench/benchmark.py) -->", "<!-- END GENERATED -->"

ScoreFn = Callable[[list[str], list[str]], Sequence[float]]


# -- evaluation ----------------------------------------------------------------------------------


def word_items(phrases: Sequence[str]) -> list[tuple[list[str], str]]:
    """``(left context, target)`` for every word of every phrase."""
    items = []
    for phrase in phrases:
        words = phrase.split()
        items.extend((words[:i], w) for i, w in enumerate(words))
    return items


def evaluate(items, corpus: Corpus, groups: Sequence[str], score: ScoreFn) -> list[int]:
    """Rank of each target among its code's candidates (0 = top-1), or -1 if not a candidate."""
    keymap = Keymap(groups)
    buckets = code_buckets(corpus.words, keymap)
    ranks = []
    for context, target in items:
        cands = buckets[keymap.code(target)][:CANDIDATE_CAP]
        if target not in cands:
            ranks.append(-1)
        elif len(cands) == 1:
            ranks.append(0)
        else:
            scores = score(context, cands)
            order = sorted(range(len(cands)), key=lambda i: -scores[i])  # stable: ties by frequency
            ranks.append(order.index(cands.index(target)))
    return ranks


def summarize(ranks: Sequence[int]) -> dict[str, float]:
    n = len(ranks)
    return {
        "n": n,
        "top1": sum(r == 0 for r in ranks) / n,
        "top5": sum(0 <= r < 5 for r in ranks) / n,
        "coverage": sum(r >= 0 for r in ranks) / n,
        "mrr": sum(1 / (r + 1) for r in ranks if r >= 0) / n,
    }


def baseline_ranks(corpus: Corpus, items) -> dict[str, dict[str, list[int]]]:
    unigram: ScoreFn = lambda _ctx, cands: [corpus.count[w] for w in cands]  # noqa: E731
    decoders: dict[str, ScoreFn] = {"Unigram frequency": unigram}
    for denom, label in (("unigram", "c(p) = unigram count"), ("rowsum", "c(p) = bigram row sum")):
        sb = StupidBackoff(corpus, denom)
        decoders[f"Bigram stupid backoff, {label}"] = (
            lambda ctx, cands, sb=sb: [sb.log_score(ctx[-1] if ctx else START, w) for w in cands]
        )
    return {
        name: {lay: evaluate(items, corpus, groups, fn) for lay, groups in LAYOUTS.items()}
        for name, fn in decoders.items()
    }


# -- one model run -------------------------------------------------------------------------------


def percentile(values: Sequence[float], q: float) -> float:
    s = sorted(values)
    pos = (len(s) - 1) * q / 100
    lo, hi = math.floor(pos), math.ceil(pos)
    return s[lo] + (s[hi] - s[lo]) * (pos - lo)


def measure_latency(scorer, eligible: Sequence[str], corpus: Corpus, sizes, reps: int) -> dict:
    words = " ".join(eligible).split()
    contexts = [
        words[i : i + LATENCY_CONTEXT_WORDS]
        for i in range(0, len(words) - LATENCY_CONTEXT_WORDS, LATENCY_CONTEXT_WORDS)
    ]
    rng = random.Random(0)
    pool = corpus.words[:LATENCY_POOL]
    out = {}
    for size in sizes:
        n = reps if size <= 200 else max(5, reps // 5)
        times = []
        for r in range(n + 3):  # 3 untimed calls per size let the allocator settle
            context, cands = contexts[r % len(contexts)], rng.sample(pool, size)
            scorer.clear_cache()
            t0 = time.perf_counter()
            scorer.score_words(context, cands)
            if r >= 3:
                times.append((time.perf_counter() - t0) * 1000)
        out[str(size)] = {
            "reps": n,
            "p50": percentile(times, 50),
            "p95": percentile(times, 95),
            "mean": statistics.fmean(times),
        }
    return out


def run_model(model: str, device: str, dtype: str | None, fmt: str, phrases: Sequence[str],
              eligible: Sequence[str], corpus: Corpus, latency: bool) -> dict:
    import torch
    import transformers

    from fewkey_server.scorer import LMScorer

    scorer = LMScorer(model, device=device, dtype=dtype, format_name=fmt)
    cuda = scorer.device.startswith("cuda")
    weights_mb = torch.cuda.memory_allocated() / 2**20 if cuda else None
    warm_s = scorer.warm_up()
    if cuda:
        torch.cuda.reset_peak_memory_stats()

    items = word_items(phrases)
    score: ScoreFn = lambda ctx, cands: scorer.score_words(ctx, cands).logprobs  # noqa: E731
    t0 = time.perf_counter()
    ranks = {}
    for lay, groups in LAYOUTS.items():
        ranks[lay] = evaluate(items, corpus, groups, score)
        print(f"  {lay}: top1 {summarize(ranks[lay])['top1']:.3f}", flush=True)
    eval_s = time.perf_counter() - t0

    result = {
        "model": model,
        "device": scorer.device,
        "dtype": scorer.dtype,
        "format": fmt,
        "phrases": len(phrases),
        "ranks": ranks,
        "load_s": scorer.load_seconds,
        "warmup_s": warm_s,
        "eval_s": eval_s,
        "boundary_tokens": scorer.boundary_size,
        "vocab": scorer.vocab_size,
        "torch": torch.__version__,
        "transformers": transformers.__version__,
        "hardware": (
            torch.cuda.get_device_name() if cuda else f"{platform.processor()}, {torch.get_num_threads()} threads"
        ),
        "date": datetime.now().isoformat(timespec="seconds"),
    }
    if latency:
        sizes, reps = ((64, 200, 600, 1600), 100) if cuda else ((64, 200), 30)
        result["latency_ms"] = measure_latency(scorer, eligible, corpus, sizes, reps)
    if cuda:
        result["memory_mb"] = {
            "weights": weights_mb,
            "peak_allocated": torch.cuda.max_memory_allocated() / 2**20,
            "peak_reserved": torch.cuda.max_memory_reserved() / 2**20,
        }
    del scorer
    gc.collect()
    if cuda:
        torch.cuda.empty_cache()
    return result


def run_key(model: str, device: str, dtype: str, fmt: str, phrases: int) -> str:
    return f"{model}|{device}|{dtype}|{fmt}|{phrases}"


def load_results() -> dict[str, dict]:
    if RESULTS_PATH.exists():
        return json.loads(RESULTS_PATH.read_text(encoding="utf-8"))
    return {}


def save_result(result: dict) -> None:
    results = load_results()
    key = run_key(result["model"], result["device"], result["dtype"], result["format"], result["phrases"])
    results[key] = result
    # One run per line: diffable, and the per-word rank lists stay compact.
    lines = [f"{json.dumps(k)}: {json.dumps(v, separators=(',', ':'))}" for k, v in results.items()]
    RESULTS_PATH.write_text("{\n" + ",\n".join(lines) + "\n}\n", encoding="utf-8")


# -- report --------------------------------------------------------------------------------------


def wilson(p: float, n: int, z: float = 1.96) -> tuple[float, float]:
    """Wilson score interval for a proportion."""
    denom = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / denom
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denom
    return centre - half, centre + half


def mcnemar_p(a: Sequence[int], b: Sequence[int]) -> float:
    """Exact two-sided McNemar test on paired top-1 outcomes (ranks; 0 = correct)."""
    only_a = sum(x == 0 and y != 0 for x, y in zip(a, b, strict=True))
    only_b = sum(x != 0 and y == 0 for x, y in zip(a, b, strict=True))
    n = only_a + only_b
    if n == 0:
        return 1.0
    tail = sum(math.comb(n, i) for i in range(min(only_a, only_b) + 1)) / 2**n
    return min(1.0, 2 * tail)


def pct(x: float) -> str:
    return f"{100 * x:.1f}"


def top1(run: dict, layout: str = SELECTION_LAYOUT) -> float:
    return summarize(run["ranks"][layout])["top1"]


def short(model: str) -> str:
    return model.split("/")[-1]


def label(run: dict) -> str:
    return f"{short(run['model'])} ({run['device']}, {run['dtype']})"


def run_order(run: dict) -> tuple:
    """GPU bf16 runs in GPU_MODELS order, then other GPU dtypes, then CPU."""
    rank = GPU_MODELS.index(run["model"]) if run["model"] in GPU_MODELS else len(GPU_MODELS)
    return (not run["device"].startswith("cuda"), run["dtype"] != "bfloat16", rank)


def choose_default(runs: Sequence[dict]) -> dict | None:
    """The selection rule: best K=3 top-1 among timed GPU runs within the p95 budget."""
    ok = [
        r
        for r in runs
        if r["device"].startswith("cuda")
        and "latency_ms" in r
        and r["latency_ms"]["200"]["p95"] <= P95_BUDGET_MS
    ]
    return max(ok, key=top1, default=None)


def best_format(variants: Sequence[dict]) -> str:
    """The format with the best K=3 top-1 among runs of one model (``doc-cap`` wins ties)."""
    return max(variants, key=lambda r: (top1(r), r["format"] == "doc-cap"))["format"]


def quality_table(first_col: str, rows: Sequence[tuple[str, dict[str, list[int]]]]) -> list[str]:
    cols = " | ".join(f"K={len(g)} top-1 | K={len(g)} top-5" for g in LAYOUTS.values())
    lines = [f"| {first_col} | {cols} |", "|---" * (1 + 2 * len(LAYOUTS)) + "|"]
    for name, ranks in rows:
        cells = []
        for lay in LAYOUTS:
            s = summarize(ranks[lay])
            cell = pct(s["top1"])
            if lay == SELECTION_LAYOUT:
                lo, hi = wilson(s["top1"], s["n"])
                cell += f" [{pct(lo)}, {pct(hi)}]"
            cells += [cell, pct(s["top5"])]
        lines.append(f"| {name} | " + " | ".join(cells) + " |")
    return lines


def pairwise_tests(runs: Sequence[dict]) -> list[str]:
    """McNemar tests of the most accurate GPU bf16 run against the other GPU bf16 runs (K=3 top-1)."""
    gpu = sorted((r for r in runs if r["device"].startswith("cuda") and r["dtype"] == "bfloat16"), key=top1)
    if len(gpu) < 2:
        return []
    best = gpu.pop()
    tests = [
        f"{short(best['model'])} vs {short(r['model'])}: "
        f"p = {mcnemar_p(best['ranks'][SELECTION_LAYOUT], r['ranks'][SELECTION_LAYOUT]):.2g}"
        for r in reversed(gpu)
    ]
    return ["", "Paired exact McNemar tests on K=3 top-1: " + "; ".join(tests) + "."]


def latency_table(runs: Sequence[dict]) -> list[str]:
    lines = [
        "| Model | Device | 64 cand. p50 / p95 (ms) | 200 cand. p50 / p95 (ms) | 600 cand. p50 (ms) "
        "| 1600 cand. p50 (ms) | Weights (MiB) | Peak alloc. (MiB) | Load (s) |",
        "|---|---|---|---|---|---|---|---|---|",
    ]
    for r in runs:
        lat, mem = r["latency_ms"], r.get("memory_mb")

        def ms(size: str, with_p95: bool, lat: dict = lat) -> str:
            if size not in lat:
                return "–"
            p50, p95 = lat[size]["p50"], lat[size]["p95"]
            return f"{p50:.1f} / {p95:.1f}" if with_p95 else f"{p50:.0f}"

        weights = f"{mem['weights']:.0f}" if mem else "–"
        peak = f"{mem['peak_allocated']:.0f}" if mem else "–"
        lines.append(
            f"| {short(r['model'])} | {r['device']} {r['dtype']} | {ms('64', True)} | {ms('200', True)} "
            f"| {ms('600', False)} | {ms('1600', False)} | {weights} | {peak} | {r['load_s']:.1f} |"
        )
    return lines


def candidate_stats(corpus: Corpus, items) -> str:
    parts = []
    for groups in LAYOUTS.values():
        keymap = Keymap(groups)
        buckets = code_buckets(corpus.words, keymap)
        sizes = [min(len(buckets[keymap.code(t)]), CANDIDATE_CAP) for _, t in items]
        unique = sum(s == 1 for s in sizes) / len(sizes)
        parts.append(f"K={len(groups)} mean {statistics.fmean(sizes):.1f} (unique code {pct(unique)}%)")
    return "; ".join(parts)


def build_report(results: dict[str, dict], corpus: Corpus, phrases_all, eligible, n_phrases: int) -> str:
    phrases = eligible[:n_phrases] if n_phrases else eligible
    items = word_items(phrases)
    runs = sorted((r for r in results.values() if r["phrases"] == len(phrases)), key=run_order)
    if not runs:
        raise SystemExit(f"no runs in {RESULTS_PATH} for {len(phrases)} phrases")
    main_runs = [r for r in runs if r["format"] == "doc-cap"]
    chosen = choose_default(main_runs)
    ref = next((r for r in runs if r["device"].startswith("cuda")), runs[0])
    baselines = baseline_ranks(corpus, items)

    out = [BEGIN, ""]
    out.append(
        f"Generated {datetime.now():%Y-%m-%d %H:%M} by `bench/benchmark.py` from `bench/results.json`. "
        f"GPU: {ref['hardware']}; torch {ref['torch']}, transformers {ref['transformers']}."
    )
    out += [
        "",
        f"Data: {len(phrases)} of the {len(eligible)} eligible phrases ({len(phrases_all)} in "
        f"`phrases2.txt`), {len(items)} target words. Candidate-list size per target: "
        f"{candidate_stats(corpus, items)}.",
        "",
        "### Word accuracy with oracle left context (%, format `doc-cap`)",
        "",
    ]
    rows = list(baselines.items()) + [(label(r), r["ranks"]) for r in main_runs]
    out += quality_table("Decoder", rows)
    first_baseline = next(iter(baselines.values()))
    coverage = [pct(summarize(first_baseline[lay])["coverage"]) for lay in LAYOUTS]
    out.append("| *Target among the candidates (ceiling)* | " + " | ".join(f"{c} | {c}" for c in coverage) + " |")
    out += ["", "K=3 top-1 cells include a Wilson 95% interval."]

    out += pairwise_tests(main_runs)

    timed = [r for r in main_runs if "latency_ms" in r]
    if timed:
        out += ["", "### Latency and memory (warm, cache cleared before each call, 10-word context)", ""]
        out += latency_table(timed)
        out += [
            "",
            "Latency is end-to-end `LMScorer.score_words` time (tokenisation, packed forward passes, "
            "result transfer), without HTTP. 600 and 1600 candidates correspond to a K=3 and a K=8 "
            "prefetch of 200-word pools. Peak allocation covers the quality run and the latency runs; "
            "the CUDA context adds a few hundred MiB more (see `nvidia-smi`).",
        ]

    budget = f"GPU p95 <= {P95_BUDGET_MS:.0f} ms at 200 candidates"
    if chosen is None:
        out += ["", "### Selection", "", f"No timed GPU run meets {budget}.", "", END]
        return "\n".join(out)

    # Stage 2: formats on the stage-1 model.
    variants = sorted(
        (
            r
            for r in runs
            if (r["model"], r["device"], r["dtype"]) == (chosen["model"], chosen["device"], chosen["dtype"])
        ),
        key=lambda r: list(FORMATS).index(r["format"]),
    )
    fmt = best_format(variants)
    if len(variants) > 1:
        out += ["", f"### Formatting variants, {label(chosen)}", ""]
        rows = []
        for r in variants:
            spec = FORMATS[r["format"]]
            desc = "priming line" if spec.prime else "document token only"
            desc += ", cased" if spec.cased else ", lowercase"
            rows.append((f"`{r['format']}` ({desc})", r["ranks"]))
        out += quality_table("Format", rows)
        base = chosen["ranks"][SELECTION_LAYOUT]
        tests = [
            f"`{r['format']}` p = {mcnemar_p(r['ranks'][SELECTION_LAYOUT], base):.2g}"
            for r in variants
            if r["format"] != "doc-cap"
        ]
        out += [
            "",
            f"Priming line: `{FORMATS['prime-cap'].prime!r}`. Paired exact McNemar tests against "
            "`doc-cap` on K=3 top-1: " + "; ".join(tests) + ".",
        ]

    # Stage 3: the model rule re-applied under the chosen format.
    stage3 = None
    same_fmt = [r for r in runs if r["format"] == fmt]
    if fmt != "doc-cap" and len(same_fmt) > 1:
        out += ["", f"### All models with format `{fmt}`", ""]
        out += quality_table("Decoder", [(label(r), r["ranks"]) for r in same_fmt])
        out += pairwise_tests(same_fmt)
        timed_fmt = [r for r in same_fmt if "latency_ms" in r]
        if timed_fmt:
            out += ["", "Latency with this format (the priming line lengthens the context):", ""]
            out += latency_table(timed_fmt)
        stage3 = choose_default(same_fmt)
    final = stage3 or chosen

    out += [
        "",
        "### Selection",
        "",
        f"1. Model, format `doc-cap`: maximise K=3 top-1 subject to {budget}: **{short(chosen['model'])}** "
        f"({pct(top1(chosen))}%, p95 {chosen['latency_ms']['200']['p95']:.1f} ms).",
        f"2. Format, on that model: best K=3 top-1: **`{fmt}`**.",
    ]
    if stage3 is not None:
        out.append(
            f"3. Model rule re-applied under `{fmt}`: **{short(stage3['model'])}** "
            f"({pct(top1(stage3))}%, p95 {stage3['latency_ms']['200']['p95']:.1f} ms)."
        )
    out += ["", f"Default: `FEWKEY_MODEL={final['model']}`, `FEWKEY_FORMAT={fmt}`, bf16 on CUDA."]
    if (final["model"], fmt) != (config.DEFAULT_GPU_MODEL, config.DEFAULT_FORMAT):
        out.append(
            f"\n**Mismatch:** `fewkey_server/config.py` has DEFAULT_GPU_MODEL = `{config.DEFAULT_GPU_MODEL}` "
            f"and DEFAULT_FORMAT = `{config.DEFAULT_FORMAT}`."
        )
    out += ["", END]
    return "\n".join(out)


def write_report(text: str) -> None:
    """Replace the generated block of BENCHMARK.md, keeping the hand-written text around it."""
    if REPORT_PATH.exists():
        current = REPORT_PATH.read_text(encoding="utf-8")
        if BEGIN in current and END in current:
            head, rest = current.split(BEGIN, 1)
            REPORT_PATH.write_text(head + text + rest.split(END, 1)[1], encoding="utf-8")
            return
    REPORT_PATH.write_text("# FewKey LLM scorer benchmark\n\n" + text + "\n", encoding="utf-8")


# -- CLI -----------------------------------------------------------------------------------------


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument(
        "--plan",
        action="store_true",
        help="the three-stage plan in BENCHMARK.md (models, formats, models again under the best "
        "format; plus an fp32 check and the CPU fallback), then write BENCHMARK.md",
    )
    ap.add_argument("--report-only", action="store_true", help="only rebuild BENCHMARK.md from bench/results.json")
    ap.add_argument("--models", nargs="+", default=[])
    ap.add_argument("--device", default="cuda")
    ap.add_argument("--dtype", default=None, help="default: bfloat16 on CUDA, float32 on CPU")
    ap.add_argument("--formats", nargs="+", default=["doc-cap"], choices=list(FORMATS))
    ap.add_argument("--phrases", type=int, default=0, help="first N eligible phrases (0 = all)")
    ap.add_argument("--no-latency", action="store_true")
    ap.add_argument("--force", action="store_true", help="re-run runs already in results.json")
    args = ap.parse_args()

    corpus = load_corpus()
    phrases_all, eligible = load_phrases(corpus.count)
    phrases = eligible[: args.phrases] if args.phrases else eligible
    results = load_results()

    def run(model: str, device: str, fmt: str, latency: bool, dtype: str | None = args.dtype) -> dict:
        dtype = config.resolve_dtype(dtype, device)
        key = run_key(model, device, dtype, fmt, len(phrases))
        if key in results and not args.force and (not latency or "latency_ms" in results[key]):
            print(f"[skip] {key} (in results.json)")
            return results[key]
        print(f"[run] {key}", flush=True)
        result = run_model(model, device, dtype, fmt, phrases, eligible, corpus, latency)
        save_result(result)
        results[key] = result
        return result

    if args.plan:
        # Stage 1: every model in the ARCHITECTURE.md section 9 format; the rule picks a model.
        chosen = choose_default([run(m, "cuda", "doc-cap", True) for m in GPU_MODELS])
        run(CPU_MODEL, "cpu", "doc-cap", True)
        if chosen is not None:
            # Stage 2: every format on that model (plus an fp32 precision check); pick the best.
            variants = [chosen] + [run(chosen["model"], "cuda", f, False) for f in FORMATS if f != "doc-cap"]
            run(chosen["model"], "cuda", "doc-cap", False, dtype="float32")
            fmt = best_format(variants)
            # Stage 3: re-apply the model rule under that format.
            if fmt != "doc-cap":
                for m in GPU_MODELS:
                    run(m, "cuda", fmt, True)
                run(CPU_MODEL, "cpu", fmt, True)
    else:
        for model in args.models:
            for fmt in args.formats:
                run(model, args.device, fmt, not args.no_latency)

    if args.plan or args.report_only:
        write_report(build_report(load_results(), corpus, phrases_all, eligible, args.phrases))
        print(f"wrote {REPORT_PATH}")


if __name__ == "__main__":
    main()
