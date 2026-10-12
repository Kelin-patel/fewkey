# FewKey server

A local FastAPI service with two jobs (docs/ARCHITECTURE.md section 9):

1. **LLM word scoring** for the web client's `LLMDecoder`. It returns `log P(word, then end-of-word | committed words)`
   for a batch of candidate words, under a causal language model running on the GPU.
2. **Participant log storage.** It writes the study harness's trial and session uploads to `data/logs/`.

It listens on `127.0.0.1:8765`, and every route is under `/api`.

## Setup

Requirements: Windows 11 or Linux, [uv](https://docs.astral.sh/uv/), and for the GPU an NVIDIA driver that supports
CUDA 13.0 (R580 or newer; the development machine uses 596.49 with an RTX 5070 Ti Laptop GPU).

```bash
cd server
uv sync            # Python 3.14 venv; torch 2.14.1+cu130 (~1.9 GB) from the PyTorch index, everything else from PyPI
uv run python -c "import torch; print(torch.cuda.is_available(), torch.cuda.get_device_capability(), torch.cuda.get_arch_list())"
# expected on the RTX 50-series: True (12, 0) [..., 'sm_120']
```

`pyproject.toml` pins `torch==2.14.1` to the explicit uv index `https://download.pytorch.org/whl/cu130`. That is the
newest CUDA index with `cp314` Windows wheels that include Blackwell (`sm_120`) kernels; the PyPI Windows wheel is
CPU-only (docs/research/llm-decoding.md section 5). Only torch comes from that index.

## Run

```bash
uv run python -m fewkey_server
```

This starts one uvicorn worker with no auto-reload. A reloader or a second worker would each load another copy of
the model into VRAM. The model loads in the background:
- `/api/health` and the log routes answer at once;
- `/api/score*` return **503** until `ready` is true;
- if the model fails to load, the server keeps storing logs and `/api/health` reports the error. The web client then
  falls back to n-gram ranking.

Startup logs the resolved model, device, dtype, format and timings. On the RTX 5070 Ti Laptop, loading and warming
SmolLM2-1.7B from a warm disk cache takes about 15 s: ~10 s to import torch and transformers, 2 s to load the
weights and under 1 s of warm-up.

The first run downloads the model (about 3.4 GB for a 1.7B model in bf16) to the Hugging Face cache. To download it
ahead of time:

```bash
uv run python -c "from huggingface_hub import snapshot_download as d; d('HuggingFaceTB/SmolLM2-1.7B', allow_patterns=['*.json','*.safetensors','*.txt'])"
```

### Configuration (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `FEWKEY_MODEL` | `HuggingFaceTB/SmolLM2-1.7B` on CUDA, `HuggingFaceTB/SmolLM2-135M` on CPU | Hugging Face repo id or local directory |
| `FEWKEY_DEVICE` | `cuda` if available, else `cpu` | torch device (`cuda`, `cuda:1`, `cpu`) |
| `FEWKEY_DTYPE` | `bfloat16` on CUDA, `float32` on CPU | also accepts `bf16`, `fp16`, `fp32` |
| `FEWKEY_FORMAT` | `prime-cap` | how words are shown to the model (below) |
| `FEWKEY_HOST` | `127.0.0.1` | bind address; keep it local, since the API has no authentication |
| `FEWKEY_PORT` | `8765` | bind port |
| `FEWKEY_LOG_DIR` | `<repo>/data/logs` | where uploads are written |
| `FEWKEY_MAX_CANDIDATES` | `2048` | max candidates per scoring request (a K=8 prefetch of 200-word pools is 1600) |

The defaults come from the benchmark; see [BENCHMARK.md](BENCHMARK.md). Example: CPU-only fallback
(PowerShell: `$env:FEWKEY_DEVICE="cpu"; uv run python -m fewkey_server`):

```bash
FEWKEY_DEVICE=cpu uv run python -m fewkey_server
```

## Endpoints

CORS allows the Vite dev and preview servers (`http://localhost:5173`, `http://127.0.0.1:5173`, and the same hosts on
port 4173). Invalid requests get **422** with pydantic's error details.

### `GET /api/health`

```json
{"status": "ok", "model": "HuggingFaceTB/SmolLM2-1.7B", "device": "cuda", "dtype": "bfloat16", "ready": true,
 "version": "0.1.0", "format": "prime-cap", "max_candidates": 2048, "error": null}
```

`status` is always `"ok"` while the process is up. `ready` says whether scoring is available, and `error` holds the
load failure, if any.

### `POST /api/score`

The decoder's endpoint. The client sends plain lowercase words, and the server applies the model-specific formatting.

```bash
curl -s http://127.0.0.1:8765/api/score -H "Content-Type: application/json" \
  -d '{"context": ["my", "watch", "fell", "in", "the"], "candidates": ["water", "waters", "wave"]}'
```
```json
{"logprobs": [-3.07, -9.91, -8.42], "model": "HuggingFaceTB/SmolLM2-1.7B", "format": "prime-cap",
 "elapsed_ms": 21.4, "cache_hits": 0}
```

(Illustrative values.) Field rules:
- `context`: committed words, oldest first, possibly empty. Any number is accepted; only the last 256 are scored.
- `candidates`: 1 to `FEWKEY_MAX_CANDIDATES` words.
- Every word is 1–64 characters with no whitespace.
- `logprobs` are natural logs, in request order.
- `elapsed_ms` is time inside the scorer, including any wait for another request.
- `cache_hits` counts candidates answered from the server's LRU cache.

### `POST /api/score_raw`

Scores raw strings with no formatting, for tests and tools. The model sees `<doc> + context + continuation`; with
`boundary` (default `true`) the end-of-word term is added. `format` is reported as `"raw"`.

```bash
curl -s http://127.0.0.1:8765/api/score_raw -H "Content-Type: application/json" \
  -d '{"context": "My watch fell in the", "continuations": [" water", " wat"], "boundary": true}'
```

### `POST /api/logs`

```bash
curl -s http://127.0.0.1:8765/api/logs -H "Content-Type: application/json" \
  -d '{"participantId": "P01", "session": 1, "kind": "trial", "name": "b0_c1_t2", "payload": {"events": []}}'
```
```json
{"saved": "P01/S1/20261005-143107-123456_trial_b0_c1_t2.json"}
```

- **File location:** `<log dir>/<participantId>/S<session>/<YYYYmmdd-HHMMSS-ffffff>_<kind>[_<name>].json`, local time.
  `saved` is relative to the log directory.
- **File contents:** `{participantId, session, kind, name, savedAt, payload}` as ASCII JSON (non-ASCII text is
  `\u`-escaped, so any JSON the client sends can be stored, even a lone UTF-16 surrogate).
- **Sanitising:** client strings become path components, so they are restricted.
  - `participantId` and `name` are reduced to `[A-Za-z0-9_-]`. Runs of other characters become `_`, and leading or
    trailing `_`/`-` are stripped, so `"../evil"` becomes `evil`.
  - `kind` is reduced to `[A-Za-z0-9-]`, which keeps file names parseable.
  - A `participantId` that is a Windows device name such as `CON` gets a `_` prefix (it names a directory;
    `kind` and `name` only appear after the timestamp, so they need no prefix).
  - An id that is empty after sanitising is rejected with 422.
- **Field limits:** `session` is 0–999. `payload` is any JSON value; NaN and Infinity are rejected.
- **Collisions:** two uploads in the same microsecond with the same kind and name get `<stamp>.1_…`.
- **Atomicity:** files are written to a temporary name and then renamed.

### `GET /api/logs[?participantId=P01]`

Returns a JSON list of saved files, ordered by participant (ignoring case), session number and upload time.
The `participantId` filter also ignores case, because Windows stores `p01` and `P01` in the same directory:

```json
[{"path": "P01/S1/20261005-143107-123456_trial_b0_c1_t2.json", "participantId": "P01", "session": 1,
  "kind": "trial", "name": "b0_c1_t2", "bytes": 2048, "modified": "2026-10-05T14:31:07.130000+02:00"}]
```

## How scoring works

The full rationale is in `fewkey_server/scorer.py` and docs/research/llm-decoding.md section 3.

- **Score.** `S(w) = Σ log P(tokens of w | context) + log Σ_{b∈B} P(b | context, w)`. B is the set of tokens whose
  text starts with a non-letter (space, punctuation, newline, digit), plus EOS. Apostrophes are not boundaries, so
  `"don"` does not end where `"'t"` would follow. The boundary term makes `S` the probability that the word is exactly
  `w`, not a prefix of a longer word.
- **Formatting (`formatting.py`).** The model's document token comes first: BOS, or EOS for Qwen, which has no BOS.
  The default `prime-cap` adds the priming line `Here is a short sentence in plain English:` and a newline, then the
  committed sentence with standard casing (sentence-initial capital, pronoun "I"). A sentence-initial candidate is
  scored capitalised with no leading space, and later candidates as `" word"`. BENCHMARK.md compares this with
  `doc-cap` (ARCHITECTURE.md's original format, with no priming line), `doc-lower` and `prime-lower`.
- **Packed batching.** All candidates of a request are packed into **one sequence**, with a tree-shaped attention mask
  and per-candidate position ids. The shared context is computed once and no padding is wasted, and the results equal
  scoring each `context + candidate` separately (the tests check this against an unbatched reference). Requests above
  `chunk_tokens` candidate tokens (1024; about 880 for Qwen's larger vocabulary) are split into several passes.
- **Cache and concurrency.** An LRU cache of 200k entries is keyed by `(context, continuation, boundary)`. A single lock
  serialises requests.

## Tests

```bash
uv run pytest            # 81 tests, ~20 s on CPU
```

- **Models:** the model tests use two tiny random-weight checkpoints on CPU in fp32, downloaded once (~10 MB):
  `trl-internal-testing/tiny-Qwen3ForCausalLM` (real Qwen tokenizer, no BOS) and
  `hf-internal-testing/tiny-random-LlamaForCausalLM` (SentencePiece, BOS).
- **What is tested:** packed scores against unbatched full-sequence log-probs (atol 1e-3, observed ~5e-6), the
  boundary set and term, the cache, and the formatting variants.
- **API tests:** these use a fake scorer. They cover validation, health, CORS, log path sanitisation and listing, and
  the model-load failure path.
- **Benchmark helpers:** stupid backoff, code buckets, ranking, McNemar, Wilson.

## Benchmark

```bash
uv run python bench/benchmark.py --plan          # the three-stage plan (~75 min); writes BENCHMARK.md
uv run python bench/benchmark.py --report-only   # rebuild BENCHMARK.md from bench/results.json
uv run python bench/benchmark.py --models HuggingFaceTB/SmolLM2-360M --device cuda --phrases 100
```

Summary, for all 478 eligible MacKenzie phrases (2,596 words), with oracle left context, top-64 same-code
candidates and format `prime-cap` (RTX 5070 Ti Laptop GPU):

| Decoder | K=3 top-1 | K=5 top-1 | K=8 top-1 | p50 / p95 at 200 candidates |
|---|---|---|---|---|
| Bigram stupid backoff | 73.2% | 89.8% | 95.5% | – |
| **SmolLM2-1.7B** (default, GPU bf16) | **88.1%** | 95.3% | 98.0% | 34 / 36 ms |
| Qwen3-1.7B-Base (GPU bf16) | 88.3% | 95.5% | 98.3% | 48 / 60 ms |
| SmolLM2-360M (GPU bf16) | 88.0% | 95.6% | 98.0% | 47 / 72 ms (noisy; 28–32 / 40–42 when quiet) |
| SmolLM2-135M (CPU fp32, fallback) | 87.3% | 94.8% | 97.8% | 220 / 234 ms |

- The bigram baseline does not depend on formatting.
- The three larger models are statistically tied, and SmolLM2-1.7B has the most stable latency.
- A K=8 prefetch of 1600 candidates takes ~240 ms on the default model.

See [BENCHMARK.md](BENCHMARK.md) for the method, all tables, the significance tests and the reasoning.

## Windows notes

- **Hugging Face cache location.** The cache defaults to `%USERPROFILE%\.cache\huggingface`. To move it, set `HF_HOME`
  to a short path without spaces on a large drive (e.g. `setx HF_HOME D:\hf`) before the first download.
- **Symlink warning.** Without Developer Mode, `huggingface_hub` copies files instead of symlinking them and warns
  about it. `python -m fewkey_server` sets `HF_HUB_DISABLE_SYMLINKS_WARNING=1`; set it yourself for other download
  commands.
- **Offline runs.** Once the model is cached, `HF_HUB_OFFLINE=1` avoids network checks at startup.
- **First load.** The first load after a download is slower, because Defender scans the new safetensors files.
  Excluding `HF_HOME` from real-time scanning helps.
- **GPU sharing.** The GPU is shared with the browser's MediaPipe/WebGL work during gaze or head studies.
  Prefetching (ARCHITECTURE.md section 8) hides scoring latency inside the dwell time, and SmolLM2-135M on CPU
  (`FEWKEY_DEVICE=cpu`) is the fallback if contention becomes a problem.
- **Forward-pass overhead.** Each forward pass costs ~16–20 ms of Python/op-dispatch overhead on this laptop,
  whatever the model size. This is why candidates are packed into as few passes as possible.

## Layout

```
server/
  pyproject.toml, uv.lock     dependencies (torch from the cu130 index)
  fewkey_server/
    __main__.py               python -m fewkey_server
    app.py                    FastAPI app factory create_app(scorer=None, log_dir=None, settings=None)
    config.py                 FEWKEY_* settings and defaults
    formatting.py             word lists -> model strings (format variants)
    interface.py              Scorer protocol + ScoreResult (torch-free)
    scorer.py                 LMScorer: packed batched scoring, boundary set, LRU cache
    logs.py                   LogStore: sanitised paths, atomic writes, listing
  tests/                      pytest suite
  bench/                      benchmark.py, corpus.py (lexicon/phrases/baselines), results.json
  BENCHMARK.md                benchmark results and model choice
```
