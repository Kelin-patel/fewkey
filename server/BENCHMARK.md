# FewKey LLM scorer benchmark

Which language model should `/api/score` load by default, how should the words be formatted for it, and is it fast
enough to sit behind an 800 ms dwell?

## Method

**Task.** Word-level disambiguation of an ambiguous key sequence with *oracle left context*. For each word of a
phrase, every earlier word is assumed correct, as in word-at-a-time entry with a candidate list (ARCHITECTURE.md
section 7). The decoder ranks the candidates that share the target's key code, and we record the target's rank.
- **Top-1:** the word is committed with a single Accept.
- **Top-5:** the word is visible in the candidate list.

**Data** (built exactly as `web/tools/build-data.ts` will build it, ARCHITECTURE.md section 2; see
`bench/corpus.py`):
- **Lexicon:** the top 50,000 `[a-z]+` words of Norvig's `count_1w.txt`. One-letter words other than "a" and "i" are
  dropped, and the `cannot` count is fixed.
- **Bigrams:** `count_2w.txt`, with case folded.
- **Phrases:** the MacKenzie and Soukoreff `phrases2.txt` (MD5 `d6e578936a39acef81a492ba01670030`), lowercased.
  Only *eligible* phrases (every word in the lexicon), i.e. the study pool, are used.

**Layouts.** These are the ACD layouts of ARCHITECTURE.md section 3:
- K=3: `abcdefg|hijklmno|pqrstuvwxyz`
- K=5: `abcd|efghij|klmno|pqrs|tuvwxyz`
- K=8: `abcd|efg|hijkl|mn|o|pqrs|tuv|wxyz`

**Candidates.** For each target, the candidates are the 64 most frequent lexicon words with the same code. A target
outside that list counts as a miss for every decoder; the "ceiling" row shows that this never happens here. Ties keep
frequency order.

**Decoders.**
- **Unigram frequency.**
- **Bigram stupid backoff** (Brants et al. 2007, α = 0.4; ARCHITECTURE.md section 8), with two definitions of `c(p)`:
  the unigram count of the previous word (Brants' definition) or the sum of its stored bigram counts. Norvig's
  `count_2w` is truncated, so the choice matters slightly.
- **LLM scorers.** `fewkey_server.scorer.LMScorer` exactly as the server runs it: packed batched scoring and the
  end-of-word boundary term, with the formatting variant given.

**Latency** is end-to-end `LMScorer.score_words` time: tokenisation, packed forward passes and the transfer of
results to Python, with no HTTP. Each call uses a fresh 10-word context, and the cache is cleared before every call,
so nothing is reused.
- Candidates are drawn uniformly from the 20k most frequent words, which makes them longer and rarer than typical
  same-code sets, so the numbers are conservative.
- 64 and 200 candidates are one decode (the decoder's `poolSize` is 200). 600 and 1600 are a K=3 and a K=8 prefetch.
- p50/p95 come from 100 calls each (20 for 600/1600) after 3 untimed calls.

**Selection rule** (fixed before running): maximise K=3 top-1 subject to GPU p95 ≤ 60 ms at 200 candidates.
K=3 is the hardest layout and the one where the decoder matters most. Model and format interact, so the rule is
applied in three stages:
1. Pick a model under the ARCHITECTURE.md section 9 format (`doc-cap`).
2. Pick the best format on that model.
3. Re-apply the model rule with every model in that format.

**Reproduce:** `uv run python bench/benchmark.py --plan` (about 75 minutes from scratch). Besides the three stages
it runs an fp32 precision check of the stage-1 model and SmolLM2-135M on the CPU in each format. Every run is stored
in `bench/results.json`, one run per line, with per-word ranks for the paired tests. Runs that are already stored are
skipped, and `--report-only` regenerates the block below.

<!-- BEGIN GENERATED (bench/benchmark.py) -->

Generated 2026-10-05 23:18 by `bench/benchmark.py` from `bench/results.json`. GPU: NVIDIA GeForce RTX 5070 Ti Laptop GPU; torch 2.14.1+cu130, transformers 5.18.0.

Data: 478 of the 478 eligible phrases (500 in `phrases2.txt`), 2596 target words. Candidate-list size per target: K=3 mean 40.6 (unique code 11.9%); K=5 mean 15.5 (unique code 25.5%); K=8 mean 5.2 (unique code 40.9%).

### Word accuracy with oracle left context (%, format `doc-cap`)

| Decoder | K=3 top-1 | K=3 top-5 | K=5 top-1 | K=5 top-5 | K=8 top-1 | K=8 top-5 |
|---|---|---|---|---|---|---|
| Unigram frequency | 62.1 [60.2, 63.9] | 90.6 | 85.8 | 99.1 | 93.3 | 99.8 |
| Bigram stupid backoff, c(p) = unigram count | 72.8 [71.1, 74.5] | 93.8 | 89.7 | 99.3 | 95.5 | 99.8 |
| Bigram stupid backoff, c(p) = bigram row sum | 73.2 [71.5, 74.9] | 93.9 | 89.8 | 99.3 | 95.5 | 99.8 |
| SmolLM2-1.7B (cuda, bfloat16) | 86.5 [85.1, 87.7] | 97.1 | 94.3 | 99.7 | 97.6 | 99.9 |
| Qwen3-1.7B-Base (cuda, bfloat16) | 85.1 [83.7, 86.4] | 96.9 | 94.1 | 99.6 | 97.1 | 100.0 |
| SmolLM2-360M (cuda, bfloat16) | 86.8 [85.5, 88.1] | 97.7 | 94.7 | 99.7 | 97.7 | 100.0 |
| SmolLM2-135M (cuda, bfloat16) | 85.9 [84.5, 87.2] | 97.5 | 93.9 | 99.8 | 97.4 | 100.0 |
| SmolLM2-360M (cuda, float32) | 86.6 [85.3, 87.9] | 97.9 | 94.7 | 99.7 | 97.7 | 100.0 |
| SmolLM2-135M (cpu, float32) | 85.4 [84.0, 86.7] | 97.5 | 93.8 | 99.8 | 97.4 | 100.0 |
| *Target among the candidates (ceiling)* | 100.0 | 100.0 | 100.0 | 100.0 | 100.0 | 100.0 |

K=3 top-1 cells include a Wilson 95% interval.

Paired exact McNemar tests on K=3 top-1: SmolLM2-360M vs SmolLM2-1.7B: p = 0.49; SmolLM2-360M vs SmolLM2-135M: p = 0.033; SmolLM2-360M vs Qwen3-1.7B-Base: p = 0.00038.

### Latency and memory (warm, cache cleared before each call, 10-word context)

| Model | Device | 64 cand. p50 / p95 (ms) | 200 cand. p50 / p95 (ms) | 600 cand. p50 (ms) | 1600 cand. p50 (ms) | Weights (MiB) | Peak alloc. (MiB) | Load (s) |
|---|---|---|---|---|---|---|---|---|
| SmolLM2-1.7B | cuda bfloat16 | 22.5 / 30.1 | 34.2 / 37.1 | 87 | 242 | 3264 | 3729 | 1.9 |
| Qwen3-1.7B-Base | cuda bfloat16 | 38.9 / 51.5 | 52.1 / 61.0 | 99 | 260 | 3315 | 4445 | 2.1 |
| SmolLM2-360M | cuda bfloat16 | 29.9 / 43.3 | 32.0 / 44.3 | 39 | 128 | 722 | 1154 | 0.6 |
| SmolLM2-135M | cuda bfloat16 | 30.9 / 58.3 | 33.8 / 55.4 | 42 | 139 | 289 | 720 | 0.3 |
| SmolLM2-135M | cpu float32 | 112.5 / 132.2 | 220.2 / 241.0 | – | – | – | – | 1.1 |

Latency is end-to-end `LMScorer.score_words` time (tokenisation, packed forward passes, result transfer), without HTTP. 600 and 1600 candidates correspond to a K=3 and a K=8 prefetch of 200-word pools. Peak allocation covers the quality run and the latency runs; the CUDA context adds a few hundred MiB more (see `nvidia-smi`).

### Formatting variants, SmolLM2-360M (cuda, bfloat16)

| Format | K=3 top-1 | K=3 top-5 | K=5 top-1 | K=5 top-5 | K=8 top-1 | K=8 top-5 |
|---|---|---|---|---|---|---|
| `doc-cap` (document token only, cased) | 86.8 [85.5, 88.1] | 97.7 | 94.7 | 99.7 | 97.7 | 100.0 |
| `doc-lower` (document token only, lowercase) | 82.9 [81.4, 84.3] | 96.9 | 93.3 | 99.7 | 97.0 | 100.0 |
| `prime-cap` (priming line, cased) | 88.0 [86.7, 89.2] | 98.2 | 95.6 | 99.8 | 98.0 | 100.0 |
| `prime-lower` (priming line, lowercase) | 87.1 [85.7, 88.3] | 98.0 | 95.0 | 99.8 | 97.7 | 100.0 |

Priming line: `'Here is a short sentence in plain English:\n'`. Paired exact McNemar tests against `doc-cap` on K=3 top-1: `doc-lower` p = 9.3e-15; `prime-cap` p = 0.016; `prime-lower` p = 0.7.

### All models with format `prime-cap`

| Decoder | K=3 top-1 | K=3 top-5 | K=5 top-1 | K=5 top-5 | K=8 top-1 | K=8 top-5 |
|---|---|---|---|---|---|---|
| SmolLM2-1.7B (cuda, bfloat16) | 88.1 [86.8, 89.3] | 98.3 | 95.3 | 99.8 | 98.0 | 99.9 |
| Qwen3-1.7B-Base (cuda, bfloat16) | 88.3 [87.0, 89.5] | 97.8 | 95.5 | 99.8 | 98.3 | 100.0 |
| SmolLM2-360M (cuda, bfloat16) | 88.0 [86.7, 89.2] | 98.2 | 95.6 | 99.8 | 98.0 | 100.0 |
| SmolLM2-135M (cuda, bfloat16) | 87.3 [86.0, 88.5] | 98.3 | 94.7 | 99.8 | 97.8 | 100.0 |
| SmolLM2-135M (cpu, float32) | 87.3 [86.0, 88.5] | 98.2 | 94.8 | 99.8 | 97.8 | 100.0 |

Paired exact McNemar tests on K=3 top-1: Qwen3-1.7B-Base vs SmolLM2-1.7B: p = 0.61; Qwen3-1.7B-Base vs SmolLM2-360M: p = 0.55; Qwen3-1.7B-Base vs SmolLM2-135M: p = 0.027.

Latency with this format (the priming line lengthens the context):

| Model | Device | 64 cand. p50 / p95 (ms) | 200 cand. p50 / p95 (ms) | 600 cand. p50 (ms) | 1600 cand. p50 (ms) | Weights (MiB) | Peak alloc. (MiB) | Load (s) |
|---|---|---|---|---|---|---|---|---|
| SmolLM2-1.7B | cuda bfloat16 | 20.8 / 23.5 | 34.3 / 35.5 | 88 | 241 | 3264 | 3729 | 1.9 |
| Qwen3-1.7B-Base | cuda bfloat16 | 54.1 / 103.1 | 47.5 / 60.3 | 100 | 277 | 3315 | 4445 | 1.9 |
| SmolLM2-360M | cuda bfloat16 | 56.0 / 71.6 | 46.5 / 72.3 | 50 | 168 | 722 | 1154 | 0.5 |
| SmolLM2-135M | cuda bfloat16 | 30.1 / 35.8 | 33.5 / 43.0 | 50 | 122 | 289 | 720 | 0.3 |
| SmolLM2-135M | cpu float32 | 107.9 / 120.0 | 219.6 / 234.4 | – | – | – | – | 0.6 |

### Selection

1. Model, format `doc-cap`: maximise K=3 top-1 subject to GPU p95 <= 60 ms at 200 candidates: **SmolLM2-360M** (86.8%, p95 44.3 ms).
2. Format, on that model: best K=3 top-1: **`prime-cap`**.
3. Model rule re-applied under `prime-cap`: **SmolLM2-1.7B** (88.1%, p95 35.5 ms).

Default: `FEWKEY_MODEL=HuggingFaceTB/SmolLM2-1.7B`, `FEWKEY_FORMAT=prime-cap`, bf16 on CUDA.

<!-- END GENERATED -->

## Findings

**1. The LLM roughly halves the errors of the bigram baseline at every K.** K=3 top-1 rises from 73.2% (best bigram)
to 88.1% (SmolLM2-1.7B, `prime-cap`), so top-1 errors fall from 26.8% to 11.9%. The drop is 10.2% to 4.7% at K=5
and 4.5% to 2.0% at K=8. Top-5 at K=3 rises from 93.9% to 98.3%, so the intended word is almost always visible in
the candidate list. The candidate cap of 64 never excluded a target.

**2. Model size barely matters for this task.**
- Under `prime-cap`, SmolLM2-1.7B, Qwen3-1.7B-Base and SmolLM2-360M are statistically indistinguishable (88.0–88.3%,
  paired p ≥ 0.5). SmolLM2-135M is about 1 pp behind (paired p = 0.03–0.10).
- MacKenzie phrases are short (5.4 words). With oracle left context, the decision mostly rests on local collocations
  and frequency, which a 360M model already captures. This agrees with the pilot in docs/research/llm-decoding.md
  section 2, where 360M ≈ 135M + 1.4 pp.

**3. Formatting matters more than size.**
- Lowercasing the context and candidates costs 3.9 pp (p ≈ 1e-14). Base models rarely see lowercase sentence starts
  or a lowercase "i".
- A one-line priming prefix adds 1.2 pp on SmolLM2-360M (p = 0.016, significant after correction for three
  comparisons) and **3.2 pp on Qwen3-1.7B-Base**. Starting directly after Qwen's `<|endoftext|>` separator is evidently
  a worse prior than BOS is for SmolLM2. That explains the pilot's "Qwen under-performs" note, which the research
  report flagged for re-checking.

**4. bf16 costs nothing.** SmolLM2-360M scores 86.8% in bf16 and 86.6% in fp32. SmolLM2-135M scores 85.9% (GPU, bf16)
and 85.4% (CPU, fp32) under `doc-cap`, and 87.3% for both under `prime-cap`. Individual log-probs differ by up to
~0.2 nats between bf16 and fp32, but rankings are essentially unaffected. The research report's warning was about
int8 quantisation, not bf16.

**5. Latency is dominated by per-forward-pass overhead, not FLOPs.**
- Measurements on this laptop:
  - A forward pass costs ~16–20 ms even for a 1-token input: Python/op dispatch of ~30 µs per op across ~600 ops.
  - Kernel launches cost ~9 µs each, and bf16 matmul runs at ~54 TFLOPS.
- Consequences:
  - Below ~200 candidates, latency tracks the **layer count** (SmolLM2-1.7B has 24 layers, 360M 32, 135M 30, Qwen3-1.7B
    28), not the parameter count.
  - Small models leave the GPU mostly idle, so their latency is sensitive to CPU load and GPU clock changes. SmolLM2-360M's
    p95 at 200 candidates was 44 ms in the `doc-cap` run and 72 ms in the `prime-cap` run, with other agents' builds
    running on the same machine. An informal interleaved re-measurement on a quiet machine (3 rounds x 100 calls, not
    stored in results.json) gave p95 40–42 ms for 360M and 34.6–35.2 ms for 1.7B.
  - SmolLM2-1.7B was the most stable model in every run.
- Qwen3-1.7B-Base exceeds the budget in both runs (p95 61.0 and 60.3 ms). Its 152k vocabulary triples the logits work
  and forces smaller chunks.

**6. Prefetch fits easily inside the dwell.** A K=8 prefetch (1600 candidates) takes ~240 ms on SmolLM2-1.7B and a
K=3 prefetch (600) ~90 ms, both well under the 800 ms dwell (ARCHITECTURE.md section 8).

**7. The CPU fallback is usable with prefetch.** SmolLM2-135M on 16 CPU threads takes ~110 ms for 64 candidates and
~220 ms for 200. That is too slow for a synchronous decode at K=3, but a prefetch of the next key's pools completes
within the dwell, and its accuracy (87.3% with `prime-cap`) is within 1 pp of the GPU models.

## Decision

`FEWKEY_MODEL` defaults to **HuggingFaceTB/SmolLM2-1.7B** in bf16 on CUDA, and `FEWKEY_FORMAT` to **`prime-cap`**.
- The stage-3 rule picks SmolLM2-1.7B, and the result is robust:
  - its accuracy ties for best;
  - its p95 has the largest margin under the budget and the least run-to-run variation, which matters while the
    browser shares the machine;
  - its 3.7 GB peak leaves ample VRAM for MediaPipe and WebGL.
- Without a GPU, the server falls back to SmolLM2-135M on the CPU (`DEFAULT_CPU_MODEL`).
- SmolLM2-360M (`FEWKEY_MODEL=HuggingFaceTB/SmolLM2-360M`) gives equal accuracy in 1.2 GB if VRAM gets tight.

## How the scorer got fast enough

The research report's sketch scores one right-padded row per candidate and re-runs the shared context in every row.
On SmolLM2-1.7B, 200 rows of 16 tokens take ~254 ms, four times the budget. `LMScorer` instead packs the context once,
followed by every candidate's tokens, into a single sequence:
- a tree-shaped 4-D attention mask lets each candidate see only the context and its own tokens;
- per-candidate `position_ids` restart after the context.

The arithmetic is identical to separate sequences: the tests agree with an unbatched reference to ~5e-6 in fp32, and
real SmolLM2/Qwen3 checkpoints agree to ≤ 1e-4 in fp32 on GPU. The same request then costs ~34 ms, and it uses one
forward pass instead of two, which matters because each pass costs ~16–20 ms of fixed overhead here.

The remaining fixed overhead could be removed with CUDA graphs or `torch.compile`; the latter needs `triton-windows`,
which is not installed. Neither is needed to meet the budget.

## Limitations

- **Oracle left context.** Every earlier word is assumed correct. In the study, uncorrected errors and in-progress
  corrections give the model worse context, so live accuracy will be lower. `web/tools/simulate.ts` measures the
  decoded-history case.
- **One phrase set.** The phrase set is also the study's phrase pool, which is right for this decision but says
  little about other text. The priming line was written once, a priori, and not tuned beyond the four variants.
- **What latency excludes.** The figures exclude HTTP and JSON (about 1–2 ms locally) and were measured without the
  browser's MediaPipe/WebGL load on the same GPU. Contention should be checked in the pilot via the `decode` events'
  `latencyMs`.
- **One machine.** All numbers come from a single laptop (RTX 5070 Ti Laptop GPU, AMD Zen 4 16-thread CPU, Windows 11,
  driver 596.49).
