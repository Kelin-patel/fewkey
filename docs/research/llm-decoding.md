# FewKey: LLM decoding of ambiguous key sequences, model choice and infrastructure (research report, 2026-10-05)

This continues the earlier run. Its artifacts are in `<research scratchpad, not included in the repo>/llm/`. In this session I re-ran the N-best experiment that was interrupted last time, and I ran a bigram baseline. Torch was **not** installed, so no GPU numbers were measured. All local numbers are CPU measurements on this laptop using ONNX Runtime.

## 0. TL;DR

- **Decoder:** word-level, lexicon-constrained. For each candidate in the lexicon bucket for the current key code (capped at K≈64, sorted by frequency), compute `log P(" word" | left context)` plus `log Σ P(boundary token | context, word)`, all in one batched forward pass. You can add `0.3·log f_unigram` if you want; it is worth at most about 1 percentage point.
- **On this machine** (3 keys, Kimura's Left/Middle/Right grouping, the user has corrected every earlier word, 775 words from MacKenzie phrases):

  | Decoder | Top-1 | Top-5 |
  |---|---|---|
  | Unigram | 57.9% | — |
  | Bigram | 71.4% | 91.4% |
  | **SmolLM2-360M** | **82.8%** | **95.2%** |

  On CPU, scoring 64 candidates takes about 220 ms. The GPU is needed to get under 100 ms.
- **Models:** the default is a pure-transformer base LM run on the GPU in bf16. The CPU fallback is SmolLM2-135M at fp32. **Do not use int8.** It cost 9 percentage points of top-1.
- **Torch:** `torch==2.14.1` from **`https://download.pytorch.org/whl/cu130`**. The cp314 Windows wheel exists. cu128 stops at torch 2.11. cu126 has no sm_120 support.
- **Optional extras:** sentence-level re-decoding of an N-best list cut WER from 27.6% to 15.2% in simulation. A hosted cloud LLM is only worth using as an asynchronous sentence-level reranker, never per keystroke.

---

## 1. Related work

### 1.1 Kimura (2026): "3-Key-Input: Exploring the Theoretical Minimum Keys for Text Entry"
- **Author:** Naoki Kimura, LY Corporation, Tokyo. Single author.
- **Publication:** arXiv [2606.11642](https://arxiv.org/abs/2606.11642) v1, dated 10–11 June 2026, CC-BY 4.0.
- **Venue: UNVERIFIED.** A search snippet and LY Research listings ([2705](https://research.lycorp.co.jp/en/publications/2705), [2657](https://research.lycorp.co.jp/en/publications/2657)) say ICASSP 2026. The arXiv HTML names no venue.
- **Candidate generation:** a trie over a frequency-annotated lexicon. It walks the set of possible characters at each position and applies a "diversity filter" so near-duplicates do not crowd out other forms. The lexicon's source and size are not stated.
- **Decoders compared:**
  - (a) trie only;
  - (b) "Trie + LM": GPT-2 scoring inside a beam search, with caching across beams. The GPT-2 size and the beam width for the main table are not stated. The open-source distilgpt2 pilot used beam 50 and at most 20 candidates per slot.
  - (c) "Trie + GPT-4o": **sentence-level selection by prompting.** GPT-4o gets the previous and following context plus the top candidates for each slot. Temperature 0.2, batched requests, with fallbacks when parsing fails. It uses **bidirectional (right) context.** It is not token-constrained decoding.
- **3-key groupings (Table 1):**

  | Mapping | Key 1 | Key 2 | Key 3 |
  |---|---|---|---|
  | Left/Middle/Right | `aqzwsx` | `edcrfvtgb` | `yhnujmikolp` |
  | Top/Middle/Bottom | `qwertyuiop` | `asdfghjkl` | `zxcvbnm` |
  | Frequency-based | `etaoinsh` | `rdlcumwfg` | `ypbvkjxqz` |
  | Adversarial | `etaoinshr` | `dlumwfcgy` | `pbvkjxqz` |

  The paper says the 2-, 4- and 5-key versions "follow spatial/frequency splits" but does not tabulate them.
- **Data:** 300 newly written sentences: 100 business, 100 conversational, 100 technical. They were checked for leakage into pretraining data. This is an offline study with no users.
- **Results:**

  | Keys | Decoder | CER | WER |
  |---|---|---|---|
  | 2 | Trie | .385 | .562 |
  | 2 | +LM | .274 | .413 |
  | 2 | +GPT-4o | .233 | .337 |
  | 3 | Trie | .216 | .325 |
  | 3 | +LM | .142 | .213 |
  | 3 | **+GPT-4o** | **.095** | **.122** |
  | 5 | Trie | .112 | .168 |
  | 5 | +GPT-4o | .054 | .068 |

  - Key-stream entropy: 0.97, 1.54 and 2.26 bits/char for 2, 3 and 5 keys.
  - Model comparison at 3 keys (CER / WER / seconds per sentence):

    | Model | CER | WER | s/sentence |
    |---|---|---|---|
    | GPT-4o | .095 | .122 | 1.02 |
    | GPT-4o-mini | .137 | .198 | 0.85 |
    | o1-mini | .083 | .100 | 10.9 |
    | o3-mini | .071 | .086 | 23.1 |
    | o1 | .066 | .074 | 80.5 |
    | distilgpt2 (n=30) | .295 | .407 | 12.4 |

  - By domain, WER at 3 keys was business .122, conversation .172 and technical .192.
- **Caveat:** Table 4 reports *identical* CER/WER/BLEU for the LMR, TMB and frequency mappings (.091/.126/.756). That looks like a reporting artifact. My word-level simulation (Section 2) shows the mapping **does** matter: LMR 82.8% vs frequency-based 75.1% top-1.

### 1.2 Ma et al. (CHI 2025): "LLM Powered Text Entry Decoding and Flexible Typing on Smartphones"
- **Authors:** Yan Ma, Dan Zhang, I.V. Ramakrishnan, Xiaojun Bi (Stony Brook).
- **Publication:** CHI '25, Article 728, DOI [10.1145/3706598.3714314](https://doi.org/10.1145/3706598.3714314) ([Stony Brook listing](https://researchconnect.stonybrook.edu/en/publications/llm-powered-text-entry-decoding-and-flexible-typing-on-smartphone/)).
- **Method:** a fine-tuned FLAN-T5 that decodes taps, word gestures, multi-stroke gestures and mixtures of these into a word. It is a word-level seq2seq decoder.
- **Results:** 93.1% top-1 on user-drawn gestures, beating SHARK2, and 95.4% on real tap-typing data. In the user study, words were entered 35.9% by gesture, 29.0% by tap, 6.1% by multi-stroke and 29.0% by tap plus gesture.
- **Latency:** KeySense describes Ma et al.'s cloud decoder as roughly 220 ms end to end.
- **UNVERIFIED:** the FLAN-T5 size, how input is represented (letter sequence vs. trajectory tokens), beam width, use of context, training datasets and the phrase set. The ACM full text returned 403. Letter grouping does not apply; it is a full QWERTY keyboard.

### 1.3 Li et al. (CHI 2026?): "KeySense: LLM-Powered Hands-Down, Ten-Finger Typing on Commodity Touchscreens"
- **Authors:** Tony Li, Yan Ma, Zhuojun Li, Chun Yu, IV Ramakrishnan, Xiaojun Bi.
- **Publication:** arXiv [2602.12432](https://arxiv.org/abs/2602.12432) (12 Feb 2026). **The CHI 2026 venue is UNVERIFIED** and not stated in the arXiv HTML.
- **Pipeline:**
  1. Touch events are pre-decoded on the device (an iPad Pro) into a letter string: touch threads, then 100 ms temporal clusters, then one touch kept per cluster using a "travel score".
  2. **FLAN-T5-small (77M)** is fine-tuned on 146,331 synthetic noisy/gold pairs covering 7,700 words. Noise comes from a GMM of near-key slips plus co-activation of resting fingers. The loss is NLL plus an edit-distance term.
  3. Decoding is **word-level beam search (width 5) with no sentence context.** The top-1 result is committed on Space; ranks 2–5 are offered as suggestions.
- **Latency:** inference 53.7 ms (SD 11.9). Cloud round trip about 110 ms.
- **Results (synthetic test set, top-1):** FT-T5-small 84.8% (top-5 99.4%), Bayesian touch model 79.3%, letter n-gram 75.7%, **GPT-4o zero-shot 72.0%**. The authors report that 7–8B decoder-only models did worse than T5-small at single-word correction.
- **User study:** 12 participants, MacKenzie phrases, 28.3 vs 26.2 WPM, WER 1.20%.
- **Stated limitations:** word-level only; the authors list sentence-level decoding as future work.

### 1.4 HiFiGaze (CHI 2026): "HiFiGaze: Improving Eye Tracking Accuracy Using Screen Content Knowledge"
- **Authors:** Taejun Kim, Vimal Mollyn, Riku Arakawa, Chris Harrison (CMU FIGLAB).
- **Publication:** CHI '26, Barcelona. DOI [10.1145/3772318.3791339](https://doi.org/10.1145/3772318.3791339), arXiv [2603.19588](https://arxiv.org/abs/2603.19588). Best Paper Honorable Mention ([KAIST HCIL](https://hcil.kaist.ac.kr/2026/04/06/hifigaze-received-honorable-mention-award-at-chi-2026/)).
- **This is not an LLM decoding paper.** It estimates gaze by segmenting the reflection of the screen in the cornea, using a 4K or better user-facing camera and knowledge of what is on screen.
- **Result:** the [project page](https://www.figlab.com/research/2026/hifigaze) reports 18% lower mean error than an appearance-based baseline, plus another 10–20% with the camera at the bottom of the device. The fetched arXiv abstract summary said "~8%", so this discrepancy is **UNVERIFIED**. Absolute errors, the number of participants and code availability were not found.
- **Relevance:** it supports the motivation that commodity webcam gaze is coarse, so large keys are needed. It needs 4K or better cameras, so it is probably not usable in FewKey's browser setup.

---

## 2. Local pilot evidence

**Setup:**
- Scripts are in `scratchpad/llm/sim/`.
- Lexicon: the top 50k entries of Norvig's `count_1w`. Phrases: MacKenzie & Soukoreff 500, first 150 phrases, 775 words.
- "Oracle left context" means the user has fixed every previous word, which is how word-by-word entry with a candidate bar works.
- Candidate cap is 64. 1.2% of words were not in the cap-64 set for the 3-key LMR layout; raising the cap to 200 gave 1.0% and no top-1 gain.
- Runtime: ONNX Runtime 1.30 on CPU with 16 threads.

### Word top-1 accuracy (top-5 in parentheses)

| Layout | Unigram | Bigram, stupid backoff | SmolLM2-135M fp32 | SmolLM2-360M fp32 | SmolLM2-360M int8 | Qwen3-0.6B-Base fp32 |
|---|---|---|---|---|---|---|
| 3 keys, Kimura LMR | .579 | .714 (.914) | .814 (.952) | **.828 (.952)** | .735 (.888) | .759 (.923) |
| 3 keys, frequency-based | .443 | .613 (.852) | — | .751 (.917) | .653 (.834) | .695 (.884) |
| 5 keys, QWERTY columns `qazwsx/edcrfv/tgbyhn/ujmik/olp` | .818 | .866 (.985) | .921 (.988) | — | .886 (.985) | — |
| 8 keys, T9 | .923 | .948 (.990) | — | — | .957 (.990) | — |

Adding `+0.3·log unigram` changed results by between −0.4 and +2.2 percentage points.

**Notes on the models:**
- Qwen3-0.6B-Base came out below SmolLM2-135M. This may be an artifact of my ONNX export or of using `<|endoftext|>` as the start-of-document token. **Re-validate it in PyTorch before ruling it out.**
- int8 dynamic quantization clearly hurts accuracy.

### CPU latency (median, one key press)

| Model | Context forward | Scoring 64 candidates (p90) |
|---|---|---|
| 135M | 17 ms | 221 ms (342) |
| 360M fp32 | 38 ms | 231 ms (forward pass alone 185 ms) |
| Qwen3-0.6B | 58 ms | 396 ms |

With 5 keys (median 18 candidates) the 135M model took 115 ms. With T9 (median 9 candidates) the 360M int8 model took 54 ms. The pilot runs one forward pass per token-length group, so a single padded pass would be somewhat faster.

### Sentence-level decoding with no user correction
This is closer to Kimura's offline setting. Run: 100 phrases, 32-best list from a bigram beam, then LLM rescoring of the whole sentence (capitalised, with a final period).

| Layout | Bigram 1-best WER | 135M rescoring | 135M + 0.5·bigram | 360M + 0.5·bigram | Reference in N-best |
|---|---|---|---|---|---|
| 3-LMR | .276 | .160 | **.152** | .150 | 59% |
| 3-freq | .403 | .287 | .289 | .293 | 42% |

- Rescoring costs about 216 ms per sentence with 135M and 391 ms with 360M, on CPU.
- A narrow left-to-right beam driven only by the LLM did worse: WER .516 at beam 1 and .378 at beam 4 (135M, cap 32; the exact phrase count was not recorded).
- **Lesson:** a wide, cheap n-gram beam followed by LLM rescoring works better than a narrow LLM beam. The N-best coverage (59%) is the limiting factor.

---

## 3. Recommended decoding algorithm (target under 100 ms per key press)

**State:**
- `ctx`: the committed text, primed with a document-start token. Use `tok.bos_token_id`. SmolLM2 uses `<|endoftext|>`=0. Qwen base models have no BOS, so use the EOS `<|endoftext|>` as the document separator.
- The current key code `c`.

**Candidates:**
- `lex[c][:K]` with K=64, built offline as `code → freq-sorted words` (a dict or `marisa-trie`).
- For word *completion*, also take the top prefix-matching words.

**Score:**
```
S(w) = Σ_j log P(t_j | ctx, t_<j)                  # tokens of " w" (non-initial) or "W" (sentence-initial: capitalised, no space)
     + log Σ_{b∈B} P(b | ctx, t_1..t_n)             # end-of-word: B = tokens whose surface starts with a non-letter (space Ġ, newline Ċ, punctuation) + EOS
     [+ λ·log f_uni(w), λ≈0.3]
```
The boundary term penalises prefixes of longer words, for example "the" against "the|re". If your lexicon has contractions, treat `'` as **not** a boundary.

**Batched scoring in HF transformers 5.18.** Use right padding (the standard choice for scoring) and `logits_to_keep` so that only the last L+1 positions are projected to the vocabulary:
```python
import torch
from transformers import AutoTokenizer, AutoModelForCausalLM
MID = "HuggingFaceTB/SmolLM2-1.7B"            # or Qwen/Qwen3-1.7B-Base; CPU fallback: HuggingFaceTB/SmolLM2-135M
tok = AutoTokenizer.from_pretrained(MID)
model = AutoModelForCausalLM.from_pretrained(MID, dtype=torch.bfloat16, device_map="cuda",
                                             attn_implementation="sdpa").eval()   # v5: `dtype`, not `torch_dtype`
DOC = tok.bos_token_id if tok.bos_token_id is not None else tok.eos_token_id
V = model.get_output_embeddings().weight.shape[0]
B = [i for i in range(len(tok)) if (s := tok.convert_tokens_to_string([tok.convert_ids_to_tokens(i)])) and not s[0].isalpha()]
B_IDX = torch.tensor(sorted(set(B) | {tok.eos_token_id}), device="cuda")

@torch.inference_mode()
def score(ctx: str, cands: list[str]) -> torch.Tensor:
    first = not ctx.strip()
    c_ids = [DOC] + (tok(ctx, add_special_tokens=False).input_ids if not first else [])
    w_ids = [tok((w[:1].upper() + w[1:]) if first else " " + w, add_special_tokens=False).input_ids for w in cands]
    P, K, L = len(c_ids), len(cands), max(map(len, w_ids))
    ids = torch.zeros(K, P + L, dtype=torch.long); am = torch.zeros_like(ids)
    for i, w in enumerate(w_ids):
        ids[i, :P] = torch.tensor(c_ids); ids[i, P:P+len(w)] = torch.tensor(w); am[i, :P+len(w)] = 1
    ids, am = ids.cuda(), am.cuda()
    lp = model(input_ids=ids, attention_mask=am, logits_to_keep=L + 1).logits.float().log_softmax(-1)  # (K, L+1, V); pos P-1..P+L-1
    tgt, m = ids[:, P:], am[:, P:]
    tok_lp = (lp[:, :-1].gather(-1, tgt[..., None]).squeeze(-1) * m).sum(1)
    end_lp = lp[torch.arange(K, device="cuda"), m.sum(1)][:, B_IDX].logsumexp(-1)
    return tok_lp + end_lp
```

**Batch size and memory:**
- Batches of 50–300 candidates fit in one pass. Only the `(K, L+1, V)` float32 log-softmax is large. For Qwen's 152k vocabulary it is about 1.3 GB at K=300, L=6. SmolLM2's 49k vocabulary needs about a third of that. Process candidates in chunks of 64–128.
- Recomputing the shared context in every row is cheap on GPU: 64 × 30 tokens is under 2k tokens.

**Prefix-KV sharing** (needed on CPU, optional on GPU):
- Run the context once and keep `past_key_values`.
- Per call, `copy.deepcopy(cache)` and then `cache.batch_repeat_interleave(K)`. That method exists in the transformers 5.18 `cache_utils.py` and works **in place**, which is why the copy is needed.
- Set `position_ids = P + arange(L)`.
- Avoid hybrid-recurrent models (LFM2, Qwen3.5) here, because state copying is less straightforward.

**Sentence-initial words:** score the capitalised form with no leading space right after the document token. Display it lowercase if the task phrases are lowercase.

**Caching and speculative prefetch:**
- With the context fixed, a word's score does not depend on the key code. Keep an LRU cache keyed by `(hash(ctx), word) → S`, and clear it on commit or backspace.
- After each key press, during the dwell time on the next key (hundreds of ms), score the union of `lex[c+k][:K]` for all next keys k. That is at most 3×64 = 192 rows for 3 keys and about 8×10 for T9, done in one batch. Doing the same right after a word is committed prefetches the first key of the next word.
- Serve requests "latest wins": drop stale requests when a newer key press arrives. Use one model worker behind a FastAPI WebSocket, and do a warm-up forward pass at startup.

**Optional extensions:**
- **Noisy channel for gaze or dwell errors:**
  `S'(w) = S(w) + Σ_i log P(observed key_i | group(w_i))`
  - Use a confusion matrix taken from calibration or pilot logs. Allow substitutions only between spatially adjacent keys.
  - Allow repeated-key insertion (double dwell) and deletion.
  - Generate candidates from neighbouring codes at edit distance 1, capped at about 16 per code and about 256 in total.
- **Sentence-level re-decode with right context:**
  - At end of sentence, build per-slot candidate sets, run a bigram beam (N≥32, raise it to improve the 59% coverage), then rescore whole sentences with the LLM in one batch, combining `LLM + 0.5·bigram`.
  - Only change a word when the score margin is above a threshold, and show the change as a diff.

---

## 4. Model choice

Metadata was read from `https://huggingface.co/api/models/<id>` and saved in `scratchpad/llm/hf/*.json`.

| Repo | Gated | License | Parameters | Architecture | Note |
|---|---|---|---|---|---|
| HuggingFaceTB/SmolLM2-135M | no | Apache-2.0 | 135M | Llama | **CPU fallback**, best accuracy per ms in the pilot |
| HuggingFaceTB/SmolLM2-360M | no | Apache-2.0 | 362M | Llama | best in the CPU pilot |
| HuggingFaceTB/SmolLM2-1.7B | no | Apache-2.0 | 1.71B | Llama, 49k vocab | **GPU default candidate** |
| Qwen/Qwen3-0.6B-Base | no | Apache-2.0 | 596M | Qwen3, 152k vocab | under-performed in the ONNX pilot (re-check) |
| Qwen/Qwen3-1.7B-Base | no | Apache-2.0 | 1.72B | Qwen3 | **GPU A/B candidate** |
| Qwen/Qwen3-4B-Base | no | Apache-2.0 | 4.0B | Qwen3 | upper bound; about 8 GB bf16 |
| Qwen/Qwen2.5-0.5B / -1.5B | no | Apache-2.0 | 494M / 1.54B | Qwen2 | fine alternatives |
| openai-community/gpt2, gpt2-medium, gpt2-large | no | MIT | 137M / 380M / 812M | GPT-2 | dated; comparable to Kimura's baseline |
| allenai/OLMo-2-0425-1B | no | Apache-2.0 | 1.48B | OLMo2 | ok |
| HuggingFaceTB/SmolLM3-3B-Base | no | Apache-2.0 | 3.08B | SmolLM3 | heavier |
| ibm-granite/granite-4.1-3b-base | no | Apache-2.0 | 3.40B | Granite | heavier |
| LiquidAI/LFM2-350M, LFM2-1.2B, LFM2.5-230M-Base | no | "other" (LFM license) | — | hybrid conv/attention | avoid: KV/state sharing harder, license |
| Qwen/Qwen3.5-0.8B-Base, 2B-Base | no | Apache-2.0 | — | `ConditionalGeneration`, image-text-to-text | multimodal and hybrid; avoid |
| google/gemma-4-E2B | no | Apache-2.0 | 5.1B total | any-to-any | too heavy |
| google/gemma-3-270m, gemma-3-1b-pt; meta-llama/Llama-3.2-1B | **gated (manual)** | — | — | — | do not use |

**Recommendation:**
- **GPU default:** `HuggingFaceTB/SmolLM2-1.7B` in bf16. Weights are about 3.4 GB; with the CUDA context and logits, expect about 5 GB of VRAM in total.
- **Before choosing:** A/B it against `Qwen/Qwen3-1.7B-Base` and SmolLM2-360M with the Section 2 harness on held-out phrases. The SmolLM family won the CPU pilot.
- **Expected GPU latency: UNVERIFIED (not measured).** Estimate 10–30 ms per 64-candidate batch for a 1–2B model on an RTX 5070 Ti Laptop, and well under 100 ms even for 300 candidates.
- The browser's MediaPipe and WebEyeTrack also use the GPU, so measure contention.
- **CPU fallback:** `SmolLM2-135M` at fp32, through onnxruntime (cp314 Windows wheel available, v1.30.0) or torch on CPU. Expect about 115–220 ms, so use K≤32 plus prefetch to hide latency inside the dwell time. **No int8.**

---

## 5. Infrastructure: Python 3.14, Windows 11, RTX 5070 Ti Laptop

**Hardware and driver** (from `nvidia-smi` on this machine): RTX 5070 Ti Laptop, compute capability **12.0**, driver **596.49**, 12,227 MiB.

**Which CUDA index** (from `download.pytorch.org` index pages saved in scratchpad, and [RELEASE.md](https://github.com/pytorch/pytorch/blob/main/RELEASE.md)):

| Index | Latest torch with a `cp314-cp314-win_amd64` wheel | sm_120 support | Verdict |
|---|---|---|---|
| cu130 | **2.14.0 and 2.14.1** | yes: RELEASE.md for 2.14 lists Blackwell(10.0, 12.0) for Windows; "+PTX" is Linux-only | **use this** |
| cu132 | 2.14.0 and 2.14.1 | yes, same | fine as an alternative |
| cu128 | 2.11.0 | yes, but stuck on 2.11 | no |
| cu126 | — | no: CUDA 12.6 covers Maxwell to Hopper only | do not use |
| PyPI | 2.14.1 | — | Windows wheel is CPU-only (long-standing PyTorch policy; **UNVERIFIED for 2.14**) |

- Free-threaded `cp314t` wheels also exist. Use the normal cp314 build.

**Package support on Python 3.14:**
- **transformers 5.18.0** (2026-09-30): `requires_python>=3.10`, has the 3.14 classifier, pure Python.
  - Dependencies with cp314 or abi3 Windows wheels: tokenizers 0.23.2 (cp310-abi3), safetensors 0.8.0 (abi3), huggingface-hub 2.1.1 (pure; transformers needs >=1.31,<3), and regex 2026.9.29 (cp314).
- **accelerate 1.15.0:** pure Python, `>=3.10`. It has no 3.14 classifier but installs fine, and psutil has an abi3 wheel. It is only needed for `device_map`.
- **No flash-attn wheels** for Windows cp314, so use SDPA.
- **triton-windows 3.8.0.post29** has cp314 wheels, which makes `torch.compile` optional.
- fastapi 0.142.2, uvicorn 0.54.0 and marisa-trie 1.4.1 all support 3.14.

**pyproject.toml:**
```toml
[project]
name = "fewkey-server"
requires-python = ">=3.14,<3.15"
dependencies = [
  "torch==2.14.1",
  "transformers>=5.18,<6", "accelerate>=1.15",
  "fastapi>=0.142", "uvicorn[standard]>=0.54",
  "numpy>=2.5", "marisa-trie>=1.4",
]

[tool.uv.sources]
torch = [{ index = "pytorch-cu130", marker = "sys_platform == 'win32' or sys_platform == 'linux'" }]

[[tool.uv.index]]
name = "pytorch-cu130"
url = "https://download.pytorch.org/whl/cu130"
explicit = true                 # only torch comes from this index; its deps resolve from PyPI
```
- Install with `uv python install 3.14` and then `uv sync`.
- Ad hoc alternative: `uv pip install torch --torch-backend=cu130`.
- Sanity check: `torch.cuda.get_device_capability()` should return `(12, 0)`, and `torch.cuda.get_arch_list()` should contain `sm_120`.

**Windows gotchas:**
- **HF symlinks:** without Developer Mode, huggingface_hub copies files instead of symlinking and warns. Enable Developer Mode or set `HF_HUB_DISABLE_SYMLINKS_WARNING=1`.
- **HF_HOME:** set it to a large drive with a short path containing no spaces, e.g. `D:\hf`. Downloads go through Xet; hf_xet has abi3 Windows wheels.
- **dtype:** transformers v5 deprecates `torch_dtype` in favour of `dtype`. Its loader appears to default to `dtype="auto"`, but pass `torch.bfloat16` explicitly.
- **Server:** don't run `uvicorn --reload` with the model loaded, because each reload reloads it into VRAM. Use a single worker and load the model in `lifespan`.
- **Startup:** do one warm-up forward pass at startup, since the first CUDA call takes about 1–2 s. Use `torch.inference_mode()`.
- **Antivirus:** Defender scanning can slow the first load of the safetensors files. Consider excluding HF_HOME.

---

## 6. Optional cloud decoder

**Latency:** for one reranking call to a hosted model, round trip plus time to first token is likely **several hundred ms to over 1 s (UNVERIFIED; measure it).**
- Reference points: Kimura measured GPT-4o at 1.02 s per sentence. GPT-4o-mini was faster (0.85 s) but much less accurate (WER .198 vs .122).
- KeySense found GPT-4o zero-shot (72%) worse than a 77M fine-tuned model at single-word correction.

**Recommendation:** never call a cloud model per key press, since local log-prob scoring takes about 10–30 ms on GPU. Use one only as an asynchronous **sentence-level** re-decoder:
- **Input:** the left and right context, plus each slot's local top 5–20 candidates with their local scores.
- **Output:** a JSON list of chosen indices, at temperature 0.
- **Fallback:** keep the local result.

**Privacy:** typed text leaves the machine. Put this in the consent form or make it opt-in.

---

## 7. Not verified
- Kimura's venue (ICASSP 2026), lexicon, GPT-2 size and beam width for Table 2.
- Ma et al.'s FLAN-T5 size, input encoding and datasets (ACM full text was blocked).
- KeySense's CHI 2026 venue.
- HiFiGaze's 18% vs ~8% error-reduction discrepancy and its absolute error values.
- Any GPU latency or VRAM numbers (torch not installed).
- Whether the PyPI Windows torch 2.14 wheel is CPU-only.
- Haiku latency.
- Whether Qwen3-0.6B-Base's pilot shortfall is an export artifact.

## 8. Files
All in `<research scratchpad, not included in the repo>/llm/`:
- **Pilot scripts:** `sim/llm_pilot2.py`, `sim/nbest_rescore.py`, `sim/bigram.py`, `sim/ambig.py`
- **Results:** `sim/res135.txt`, `sim/res360.txt`, `sim/r2_360f.txt`, `sim/r3_q06b.txt`, `sim/r4_135_nbest.txt`, `sim/r4_360f_nbest.txt`, `sim/r4_bigram150.txt`, `sim/r2_beam135.txt`
- **Index snapshots:** `torch_cu128.html`, `torch_cu130.html`, `torch_cu132.html`, `whl_root.html`, `torch_pypi.json`
- **HF model metadata:** `hf/*.json`
- **PyPI metadata:** `pypi_*.json`

Sources:
- [Kimura arXiv 2606.11642](https://arxiv.org/abs/2606.11642) ([HTML](https://arxiv.org/html/2606.11642v1))
- [Ma et al. CHI'25, Stony Brook listing](https://researchconnect.stonybrook.edu/en/publications/llm-powered-text-entry-decoding-and-flexible-typing-on-smartphone/)
- [KeySense arXiv 2602.12432](https://arxiv.org/html/2602.12432v1)
- [HiFiGaze arXiv 2603.19588](https://arxiv.org/abs/2603.19588)
- [HiFiGaze project page](https://www.figlab.com/research/2026/hifigaze)
- [KAIST HCIL HiFiGaze award](https://hcil.kaist.ac.kr/2026/04/06/hifigaze-received-honorable-mention-award-at-chi-2026/)
- [PyTorch RELEASE.md](https://github.com/pytorch/pytorch/blob/main/RELEASE.md)
- [download.pytorch.org/whl/cu130/torch](https://download.pytorch.org/whl/cu130/torch/)
- [Hugging Face models API](https://huggingface.co/api/models/Qwen/Qwen3-1.7B-Base)
- [PyPI](https://pypi.org/pypi/transformers/json)