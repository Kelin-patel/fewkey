# FewKey research report: ambiguous keyboard groupings, gaze and head dwell UI, layouts, and ambiguity metrics

**Scope.** Everything marked VERIFIED was read in the primary source: the paper PDF or HTML, the OptiKey C# source, or a manual. Anything I could not confirm is marked **UNVERIFIED**. Numbers labelled "computed" come from scripts I wrote and ran in `<research scratchpad, not included in the repo>/kbd/`. Corpus for those: `wordfreq==3.1.1`, `top_n_list('en', …, wordlist='best')`, alphabetic words only, single letters removed except "a" and "i". Vocabulary is the top 50k unless stated otherwise.

---

## 0. Recommendations

| Item | Recommendation |
|---|---|
| Groupings | Use **Gong & Tarasewich's alphabetically constrained designs (ACD)**. They are published, alphabetic, and use the same optimisation criterion for every K. Our exhaustive search lands within 0–1 pp of top-1 accuracy of them.<br>**K=3** `abcdefg│hijklmno│pqrstuvwxyz`<br>**K=5** `abcd│efghij│klmno│pqrs│tuvwxyz`. Our exhaustive search for K=5 returns exactly this design.<br>**K=8** `abcd│efg│hijkl│mn│o│pqrs│tuv│wxyz`. T9 is a near-equal alternative (top-1 accuracy 0.949 vs 0.952). |
| Expected unigram (no-context) ambiguity | Probability the intended word is the top candidate: **0.67 / 0.88 / 0.95** for K=3/5/8 (computed).<br>Same measure on the MacKenzie phrase set: 0.669 / 0.876 / 0.947.<br>Only 63 of 500 phrases decode fully top-1 at K=3 (210 at K=5, 329 at K=8). This is why the LLM decoder and a "Next" control matter. |
| Controls (same for every K) | 4 dwell targets: **⌫ Delete · ␣ Accept (commit top word + space) · ⟳ Next (cycle candidates) · ✓ Done (2× dwell)**.<br>The candidate list is shown in a **non-dwellable** text panel. |
| Layout (1920×1080, 15.6″, 60 cm) | Top row: controls at 460×300 px (7.9°×5.2°).<br>Middle: non-interactive text panel, 120 px tall.<br>Bottom: letter area of 1888×596 px.<br>Letter keys: **K=3** 1×3 at 619×596 px (10.6°×10.2°); **K=5** 1×5 at 365×596 px (6.3°×10.2°); **K=8** 4×2 at 460×290 px (7.9°×5.0°). |
| Dwell engine | Lock-on 150–250 ms → dwell (start at ~1000 ms for gaze) → resumable progress for 600–750 ms after leaving a key → exit hysteresis of about 1° (≈58 px) → 300 ms refractory period.<br>Staying on a key re-triggers it after another full dwell. This is required: at K=3, **29%** of consecutive letters are on the same key (computed).<br>Tested TypeScript implementation in §2.3. |
| Webcam gaze reality | WebEyeTrack's reported laptop and desktop error is **4.56 cm** (MPIIFaceGaze) and **7.24→8.72 cm** (Eye of the Typer, over 20 min). That is roughly 4.4–8° at 60 cm.<br>Only K=3 keys are more than twice that error. This predicts a **K × modality interaction**: gaze favours small K, while mouse favours large K because ambiguity dominates when pointing is precise. |

---

## 1. Letter groupings

### 1.1 Groupings in the literature (VERIFIED unless marked)

| Source | Keys | Exact grouping | Reported result |
|---|---|---|---|
| Gong & Tarasewich 2005 (CHI), as reproduced in Gong, Tarasewich & MacKenzie 2008 (NordiCHI) Table 1, ref [10] confirmed. BNC Baby, about 16,170-word vocabulary. | 3 | `ABCDEFG│HIJKLMNO│PQRSTUVWXYZ` | Disambiguation accuracy (DA, top-1 token probability) 67.58%, KSPC 1.2124. With context-aware ranking: 71.82% and 1.1789. |
| same | 5 | `ABCD│EFGHIJ│KLMNO│PQRS│TUVWXYZ` | DA 87.46%, KSPC 1.0449 (context-aware: 89.80%, 1.0358) |
| same | 7 | `ABCD│EFG│HIJKL│MNO│PQRS│TUV│WXYZ` | DA 94.54%, KSPC 1.0163 |
| same | 8 | `ABCD│EFG│HIJKL│MN│O│PQRS│TUV│WXYZ` | DA 95.98%, KSPC 1.0118. This layout is also "ACD" in MacKenzie & Tanaka-Ishii 2007, Fig 5-3e. |
| Gong et al. 2008, user study (32 participants, 3-key ACD) | 3 + 2 function keys | as above | 7.31 → 8.01 wpm; errors 2.08% → 1.64%.<br>Function keys are mode-dependent: NEXT/SPACE while composing, DEL/DONE after commit. DEL deletes the last whole word. |
| MacKenzie & Felzer 2010 (SAK, TOCHI). Exhaustive alphabetic search, optimised for scan steps, 9,022-word BNC list. | 2 | `abcdefghijklm│nopqrstuvwxyz` | Scan steps per character (SPC) 1.927 |
| same | 3 | `abcdefgh│ijklmnop│qrstuvwxyz` | SPC 1.834; 1.713 after design changes.<br>55.7% of dictionary words are first in the list (41.5% unambiguous + 14.2%); 82.2% are at position ≤4; 94.8% ≤10; 99.6% ≤20. Worst case: "dine" at position 30.<br>User study: 5.11 wpm at 99% accuracy (7.03 wpm on error-free trials). |
| same | 4 | `abcdefgh│ijklm│nopqr│stuvwxyz` | SPC 2.066 |
| same | 5 | `abcdefgh│ijklm│nopqr│stu│vwxyz` | SPC 2.299. Optimised for **scanning order**, so the splits are biased toward early letters. Not appropriate for direct dwell selection. |
| Tanaka-Ishii et al. 2002 (TouchMeKey4); the same grouping is used by GazeSpeak (Zhang, Kulkarni & Morris, CHI 2017) | 4 | `ABCDEF│GHIJKL│MNOPQRS│TUVWXYZ` | GazeSpeak, 5,000 words: 3,248 distinct key sequences. 83.5% of sequences map to one word, 92.6% to ≤2, 97.7% to ≤4, 99.2% to ≤6, 99.6% to ≤8. These are type-level, not frequency-weighted. |
| Harbusch & Kühn 2003 (UKO-II / "AKKO"); genetic algorithm on CELEX frequencies; layout from MacKenzie & Tanaka-Ishii 2007 Fig 5-5b | 3 + command key | `bjknosuvwx│adfpqrt'-│ceghilmyz` | Worst-case candidate list: 50 words (English), 75 (German). Book Table 5-1: KSPC 1.0997, average rank 1.541, H(W\|T) 1.057 bits. |
| MacKenzie & Tanaka-Ishii 2007 (book ch. 5) | 2 / 4 / 6 | L2K `abcdefghijklm│nopqrstuvwxyz`; L4K `abcdefg│hijklmn│opqrstu│vwxyz`; L6K `abcde│fghijk│lmnop│qrstu│vwxy│z` | Table 5-1 (KSPC / average rank / H(W\|T)):<br>L2K 1.547 / 3.969 / 2.429<br>TMK4 1.051 / 1.278 / 0.634<br>L4K 1.067 / 1.363 / 0.747<br>L6K 1.029 / 1.179 / 0.430<br>Phone (T9) 1.0064 / 1.0348 / 0.1188<br>ACD-8 1.0058 / 1.0312 / 0.0968 |
| Gaines, Baker & Vertanen 2023 (FlexType, IUI). Optimised with a long-span language model. | 4 | Alphabetic (recommended): `abcde│fghijklm│nopqr│stuvwxyz'`.<br>Unconstrained (optimised for word-error "clarity"): `adfhkqy'│bceijnx│glosvw│mprtuz` | Clarity scores: alphabetic badgram clarity 0.8030, word-error clarity 0.7872; unconstrained word-error clarity 0.8542.<br>No significant speed difference after about 4 h of use.<br>12.0 wpm at 2.03% CER (alphabetic), eyes-free. |
| Kimura 2026, arXiv 2606.11642 (preprint). Offline sentence-level decoding. | 3 | QWERTY rows `qwertyuiop│asdfghjkl│zxcvbnm`; left/middle/right; "frequency" `etaoinsh│rdlcumwfg│ypbvkjxqz` | Trie only: CER 0.216. Trie + GPT-4o: CER 0.095, WER 0.122. Mapping choice changes CER by less than 0.5 pp.<br>5 keys: CER 0.054. 2 keys: CER 0.233. |
| Lesher, Moulton & Higginbotham 1998 | 9 | — | Only the abstract was available: an n-opt optimisation of keystroke efficiency that improves the 9-key phone layout by 2.5 points. **Concrete 3–5-key groupings: UNVERIFIED** (paywalled). |
| LetterWise / T9 KSPC (MacKenzie 2002) | 8 | T9 | KSPC: T9 1.0072, LetterWise 1.1500, multitap 2.0342 |
| "AUK", "UniKey" | — | — | **Not found** in any source. Treat as UNVERIFIED names. |

### 1.2 Computed metrics on one corpus (wordfreq English, 50k words; last two columns use a 10k vocabulary)

Column key: **DA@k** = probability the intended word is in the top k candidates. **E[rank]** = expected rank of the intended word. **H(W|T)** = conditional entropy of the word given the key sequence (bits/word). **KSPC** = selections per character using Next cycling. **collided** = frequency-weighted share of tokens whose key sequence is shared with another word. **uniq types** = share of words with a unique key sequence.

| Grouping | K | DA@1 | DA@3 | DA@5 | E[rank] | H(W\|T) | KSPC | collided | uniq types | max list | DA@1 (10k) | E[rank] (10k) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| ACD-3 `abcdefg│hijklmno│pqrstuvwxyz` | 3 | .672 | .876 | .932 | 2.324 | 1.560 | 1.243 | .893 | .260 | 146 | .692 | 1.869 |
| opt3 (ours) `abcdef│ghijklmn│opqrstuvwxyz` | 3 | .675 | .873 | .933 | 2.330 | 1.557 | 1.245 | .895 | .263 | 191 | .695 | 1.864 |
| SAK-3 | 3 | .666 | .876 | .930 | 2.370 | 1.589 | 1.252 | .896 | .261 | 167 | .685 | 1.903 |
| AKKO-3 (non-alphabetic) | 3 | .665 | .892 | .942 | 2.199 | 1.529 | 1.221 | — | .266 | 145 | — | — |
| QWERTY rows (Kimura) | 3 | .596 | .816 | .888 | 3.254 | 1.988 | 1.415 | — | .199 | 252 | — | — |
| "frequency-based" (Kimura) | 3 | .492 | .714 | .804 | 5.063 | 2.663 | 1.747 | — | .130 | 369 | — | — |
| FlexType alphabetic | 4 | .786 | .953 | .976 | 1.540 | .934 | 1.099 | .827 | .443 | 90 | .800 | 1.379 |
| TMK4 / GazeSpeak | 4 | .779 | .947 | .975 | 1.588 | .955 | 1.108 | .833 | .420 | 116 | .794 | 1.392 |
| **ACD-5 = our exhaustive optimum** | 5 | .878 | .979 | .991 | 1.245 | .525 | 1.045 | .764 | .572 | 46 | .891 | 1.167 |
| opt6 `abcd│efgh│ijkl│mno│pqrs│tuvwxyz` | 6 | .919 | .990 | .996 | 1.137 | .336 | 1.025 | .694 | .679 | 41 | .928 | 1.095 |
| ACD-7 | 7 | .939 | .993 | .997 | 1.100 | .252 | 1.018 | .640 | .709 | 41 | .949 | 1.065 |
| opt7 `abcd│efgh│ijklm│nopq│rs│t│uvwxyz` | 7 | .944 | .993 | .997 | 1.096 | .236 | 1.018 | .622 | .718 | 41 | .953 | 1.061 |
| T9 | 8 | .949 | .995 | .998 | 1.074 | .210 | 1.014 | .597 | .759 | 23 | .956 | 1.052 |
| ACD-8 | 8 | .952 | .994 | .998 | 1.079 | .196 | 1.014 | .612 | .731 | 41 | .961 | 1.049 |
| opt8 `abcd│efgh│ijkl│mn│opqr│s│t│uvwxyz` | 8 | .961 | .995 | .998 | 1.066 | .171 | 1.012 | .587 | .765 | 41 | .968 | 1.040 |

How to read this:
- **Our pipeline reproduces Gong's top-1 numbers within ~1 pp**: .672 vs .676, .878 vs .875, .939 vs .945, .952 vs .960. This validates `ambig.py`.
- **The exhaustive alphabetic search** covered all C(25,K−1) partitions: 300 / 2,300 / 12,650 / 53,130 / 177,100 / 480,700 for K=3–8. Ranking used DA@1 on the top 20k words, then the top 200 were rescored on 50k. For K=5 it returns exactly ACD-5; for K=3 and K=8 the gain over ACD is only 0.3 pp and 0.9 pp.
- **The frequency-weighted collision rate is a poor ambiguity metric.** It is 0.89 at K=3 and still 0.60 at K=8, because frequent words collide with rare words they nonetheless outrank. Prefer DA@1, E[rank] or H(W|T).
- **E[rank] is heavy-tailed and sensitive to vocabulary size.** At K=3 it is 2.32 with 50k words but 1.87 with 10k. Keep the decoder vocabulary at roughly 20–50k words and report the size used.
- **Phrase-set out-of-vocabulary words** (MacKenzie & Soukoreff 500 phrases, 2,713 tokens): 57 tokens (2.1%, in 55 phrases) at 20k; 8 at 50k; 2 at 100k (`dewdrop`, `racketball`). Either use a 50k+ vocabulary or drop those phrases.
- **Same-key repetition** (probability the next letter is on the same key, computed): ACD-3 0.289, opt3 0.325, FlexType-4 0.221, ACD-5 0.176, T9 0.127, ACD-8 0.098. Repeated dwell on one key must be fast and obvious.
- **Under a strong language model, mapping choice matters little.** Kimura reports less than 0.5 pp CER difference; FlexType found no significant difference after 4 h; Gong found the alphabetic constraint close to unconstrained. Alphabetic order wins on learnability, which matters for a 2-session study.

### 1.3 Expected selections per character and speed ceiling (computed, 20k vocabulary, unigram decoder, no errors)

WPM = 60 / (5 · selections per char · T_sel).

| Grouping | Selections/char, Next cycling | Selections/char, 3 visible slots | WPM at T_sel = 1.35 s | WPM at T_sel = 1.0 s |
|---|---|---|---|---|
| K=3 ACD-3 | 1.196 | 1.103 | 7.43 | 10.03 |
| K=4 FlexType | 1.083 | 1.027 | 8.21 | 11.08 |
| K=5 ACD-5 | 1.037 | 1.009 | 8.57 | 11.57 |
| K=8 T9 | 1.011 | 1.001 | 8.79 | 11.86 |

Ambiguity costs about 20% more selections at K=3 and 1% at K=8. Differences in selection errors caused by target size can easily exceed that.

---

## 2. Gaze and head dwell UI design guidance

### 2.1 Target size versus tracker error

- **Feit et al. CHI 2017** (80 participants, Tobii EyeX and SMI REDn, 65 cm). VERIFIED.
  - Target size formula: **S_w/h = 2·(O_x/y + 2·σ_x/y)**, where O is accuracy (offset) and σ is precision (SD). This covers 95% of samples.
  - Overall accuracy 0.47 cm (x) / 0.57 cm (y); precision 0.52 / 0.50 cm.
  - Recommended sizes: **1.9×2.35 cm** with filtering, or **3.28×3.78 cm** raw, to work for 75% of users. The 90th percentile needs 3.9×4.24 cm filtered or 5.96×6.24 cm raw.
  - Make targets **taller than wide** (y-error is larger). Avoid the **bottom and right edges** of the screen (significantly worse there). Targets of this size "can be placed directly next to each other."
  - Best filter: weighted average with Gaussian kernel, saccade detection and outlier correction. Window 36/40 frames, saccade threshold 1.45/1.65 cm (x/y), about 2 frames of delay.
- **WebEyeTrack, arXiv 2508.19544.** VERIFIED.
  - Error with k ≤ 9 calibration samples: GazeCapture **2.32 cm**, MPIIFaceGaze (laptop webcams) **4.56 cm**, EyeDiap **7.53 cm**.
  - Eye of the Typer, against a Tobii reference over 20 minutes: WebEyeTrack **7.24 → 8.72 cm (+20%)**; WebGazer **7.79 → 11.62 cm (+49%)**.
  - Output is normalised to [−0.5, 0.5]² centred on the screen. Inference 2.4 ms on an iPhone 14.
  - At 60 cm: 2.32 cm = 2.2°, 4.56 cm = 4.35°, 7.24 cm = 6.9°.
- **Head and gaze pointing in an HMD** (Hansen, Rajanna, MacKenzie & Bækgaard, COGAIN 2018; 300 ms dwell). VERIFIED via abstract.
  - Throughput: mouse 3.24, head 2.47, gaze 2.13 bits/s.
  - Effective width: gaze ≈94 px (~3°), head and mouse ≈72 px (~2.5°).
  - Head pointing had higher reported physical workload than gaze.
- **Hit-probability model** (computed). Assume an isotropic Gaussian with per-axis SD σ and aim at the key centre. Then P(hit) = erf(w/(2√2σ)) · erf(h/(2√2σ)). Applied to the §3 layout:

| Target (cm) | σ=1.0 | 1.5 | 2.0 | 2.5 | 3.64 cm (≈4.56 cm mean radial error) |
|---|---|---|---|---|---|
| K=3 key 11.13×10.72 | 1.00 | 1.00 | .99 | .94 | .75 |
| K=5 key 6.56×10.72 | 1.00 | .97 | .89 | .78 | .54 |
| K=8 key 8.27×5.22 | .99 | .91 | .78 | .63 | .39 |
| Control 8.27×5.40 | .99 | .92 | .79 | .65 | .40 |

For dwell, the smoothed fixation offset (bias) matters more than per-frame noise. Measure O and σ per participant with a post-calibration validation grid, then use them as the "effective size" covariate (§4.4).

### 2.2 Spacing and gaps
- Let reactive regions tile the area (Feit). Use small *visual* gaps (16 px ≈ 0.27°) for legibility only; do not create dead zones.
- Put labels at the key centre. Penkar et al. (OzCHI 2012, VERIFIED) found that text on a button anchors gaze. Majaranta et al. 2006 (VERIFIED) found that a shrinking animation keeps gaze on the key centre.

### 2.3 Dwell state machine: lock-on, hysteresis, resumable progress, repeats

**OptiKey** (VERIFIED from `src/JuliusSweetland.OptiKey.Core/Properties/Settings.cs` and `Observables/TriggerSources/KeyFixationSource.cs`, main branch). Defaults:

| Setting | Default |
|---|---|
| KeySelectionTriggerFixationLockOnTime | 00:00:00.25 |
| KeySelectionTriggerFixationDefaultCompleteTime | 00:00:01.25 |
| KeySelectionTriggerIncompleteFixationTtl | 00:00:00.75 |
| KeySelectionTriggerFixationResumeRequiresLockOn | False |
| KeySelectionTriggerFixationCompleteTimesByIndividualKey | True |
| PointSelectionTriggerLockOnRadiusInPixels | 40 |
| PointSelectionTriggerFixationRadiusInPixels | 60 |
| PointSelectionTriggerFixationCompleteTime | 1.25 s |
| PointTtl | 0.15 s |
| PointsMousePositionSampleInterval | 13 ms |
| GazeSmoothingLevel | 0 |
| GazeIndicatorStyle | None |
| ProgressIndicatorBehaviour | FillPie (ResizeStart 100 → ResizeEnd 20) |
| MultiKeySelectionEnabled | True (MinDwell 0.25 s) |
| SuggestionMethod | NGram |
| MaxDictionaryMatchesOrSuggestions | 20 |
| AutoAddSpace | True |
| KeySelectionSoundFile | Click1.wav |

OptiKey behaviour, from the source:
- Progress on a key is **kept** when gaze leaves it and **resumes without a new lock-on** if gaze returns within the TTL.
- After a trigger, all incomplete progress is cleared, but the fixation stays on the key. Continued looking **re-triggers after another complete time**.
- Comma-separated per-keystroke completion times (e.g. `"1250,1750"`) make repeats slower. This is OptiKey's only "cooldown"; there is no separate cooldown setting.

**GazeTalk 5.2.2 manual** (VERIFIED):
- Start at a **1000 ms** dwell; experts can manage 300 ms.
- An "**Accumulate dwell time**" option avoids resets for inaccurate or low-resolution trackers.
- One-word suggestion is the default and is "**15% more effective for novice users than 4 or 8-word suggestions**."

Tested implementation: `scratchpad/kbd/ts/dwell.ts`. Smoke test output: `A,A,A,B`, as expected. It uses plain fields instead of constructor parameter properties, because Node's type-stripping and TypeScript's `erasableSyntaxOnly` both reject parameter properties.

```ts
export interface Rect { x: number; y: number; w: number; h: number }
export interface Target { id: string; rect: Rect; dwellMs?: number }
export interface DwellCfg { lockOnMs: number; dwellMs: number; resumeTtlMs: number; exitMarginPx: number; refractoryMs: number }
const inside = (r: Rect, x: number, y: number, m = 0) =>
  x >= r.x - m && x <= r.x + r.w + m && y >= r.y - m && y <= r.y + r.h + m;
export class DwellSelector {
  private active: Target | null = null; private lockCand: Target | null = null; private lockStart = 0;
  private progress = new Map<string, { ms: number; lastSeen: number }>(); private lastT = 0; private refractoryUntil = 0;
  private targets: Target[]; private cfg: DwellCfg;
  private onProgress: (id: string | null, frac: number) => void; private onSelect: (id: string) => void;
  constructor(targets: Target[], cfg: DwellCfg, onProgress: (id: string | null, frac: number) => void, onSelect: (id: string) => void) {
    this.targets = targets; this.cfg = cfg; this.onProgress = onProgress; this.onSelect = onSelect; }
  sample(x: number, y: number, t: number): void {
    const dt = this.lastT ? Math.min(t - this.lastT, 100) : 0; this.lastT = t;
    if (t < this.refractoryUntil) return;
    const keep = this.active && inside(this.active.rect, x, y, this.cfg.exitMarginPx);          // hysteresis
    const hit = keep ? this.active : (this.targets.find(tg => inside(tg.rect, x, y)) ?? null);
    if (!hit) { this.active = null; this.lockCand = null; this.onProgress(null, 0); return; }
    if (hit !== this.active) {
      this.active = null;
      const prev = this.progress.get(hit.id);
      if (prev && t - prev.lastSeen <= this.cfg.resumeTtlMs) this.active = hit;                 // resume
      else if (this.lockCand?.id !== hit.id) { this.lockCand = hit; this.lockStart = t; return; } // lock-on start
      else if (t - this.lockStart >= this.cfg.lockOnMs) { this.active = hit; this.progress.set(hit.id, { ms: 0, lastSeen: t }); }
      else return;
    }
    const a = this.active!; const pr = this.progress.get(a.id) ?? { ms: 0, lastSeen: t };
    pr.ms += dt; pr.lastSeen = t; this.progress.set(a.id, pr);
    const need = a.dwellMs ?? this.cfg.dwellMs; this.onProgress(a.id, Math.min(1, pr.ms / need));
    if (pr.ms >= need) { this.onSelect(a.id); this.progress.clear();
      this.progress.set(a.id, { ms: 0, lastSeen: t }); this.refractoryUntil = t + this.cfg.refractoryMs; } // repeat-on-stay
  }
}
```

Suggested starting parameters, to be tuned in a pilot (my proposal, not taken from a paper):

| Parameter | Value |
|---|---|
| lockOnMs | 150 (OptiKey uses 250) |
| dwellMs | gaze 1000; head and mouse 800, or one common value |
| resumeTtlMs | 600–750 |
| exitMarginPx | ≈1° (58 px) |
| refractoryMs | 300 |
| Done key | `dwellMs: 2000` |

- Smoothing: Feit-style weighted average with saccade detection, or a 1€ filter. Feit tested a 1€ filter with cut-off range 0.4–6.5 Hz. Default 1€ values for webcam gaze: UNVERIFIED.
- Show **no raw gaze cursor**, matching OptiKey's default `GazeIndicatorStyle=None`; highlight the key under smoothed gaze instead. Head pointing usually needs a visible cursor. Decide whether to keep cursor visibility the same across modalities and report the choice.

### 2.4 Dwell time and feedback (VERIFIED)
- Kristensson, Mjelde & Vertanen (IUI 2023): typical dwell "**between 800 and 1,600 ms**."
- Majaranta, Ahola & Špakov (CHI 2009), adjustable dwell: **6.9 → 19.9 wpm**, dwell 876 → 282 ms over 10 sessions. Source: abstract.
- Mott et al. (CHI 2017), cascading dwell: 12.39 vs 10.62 wpm for static dwell; 9.51 wpm for people with ALS. Source: abstract.
- Majaranta, MacKenzie, Aula & Räihä (UAIS 2006) guidelines:
  1. Use a short non-speech **click** to confirm selection.
  2. Combine speech with visual feedback.
  3. Use simple one-level feedback with short dwell times.
  4. Keep focus and selection distinguishable.
  5. Use **animation such as a shrinking indicator for long dwell**, showing the time remaining.
  6. Make the parameters adjustable.
  - In that study, 900 ms dwell gave 6.97 wpm on average.
- For a fixed-protocol study: hold dwell **constant across K**. Report dwell per modality, or use the same dwell for all modalities so that only pointing varies.

### 2.5 Avoiding the Midas touch and where to put the text
- Penkar et al. (OzCHI 2012, VERIFIED): putting content **outside** the clickable areas avoids accidental selection. In that arrangement, big buttons with short dwell work best. Long dwell causes a "gaze-hold" problem.
- Dasher (Ward & MacKay 2002, VERIFIED): on-screen keyboard users found it stressful to look away from the keys to check completions. Error rate on the on-screen keyboard was 3× that of Dasher.
- Design: put the transcribed text, the current top candidate (inline, underlined) and the greyed n-best list in a **non-dwellable panel between the controls and the letter keys**. It doubles as a safe place to rest the eyes.

### 2.6 Choosing a word candidate with few targets

| Option | Precedent | Pros and cons |
|---|---|---|
| **A. Accept + Next cycling; n-best displayed, not selectable** (recommended) | T9; Gong 2008 NEXT/SPACE; GazeSpeak (wink to confirm, look right for next; top 4 shown); FlexType (swipe up/down through n-best of 6); GazeTalk (single suggestion by default) | Fewest targets (4) and constant across K. Cost per word = length + rank, which gives the cleanest KSPC and E[rank] model. |
| B. Visible candidate slots (e.g. 3) | OptiKey suggestion row (UNVERIFIED detail); SAK's scanned candidate list | One dwell for ranks 1–3 (1.103 vs 1.196 selections/char at K=3), but 5 controls instead of 4, so smaller targets and more visual search. |
| C. Mode switch: after word end, the K letter keys temporarily show the top-K candidates | Gong's mode-dependent keys | Large candidate targets, but candidate affordance then changes with K, which confounds the study. |

Use exact-length matches only, with no word completion. This keeps the ambiguity metrics clean; FlexType did the same.

### 2.7 Delete semantics (recommended; precedents VERIFIED)
- **While composing:** remove the last key press and recompute candidates. Precedents: GazeSpeak left wink; FlexType one-finger swipe. A clear-whole-word gesture is optional (FlexType two-finger swipe).
- **When nothing is being composed:** un-commit the previous word, restoring its key sequence and n-best list so Next can fix a wrong pick. Gong's DEL deleted the whole last word instead.
- Freeze committed words; the LLM must not rewrite them retroactively. Kimura's bidirectional re-ranking is offline only.

### 2.8 Look to Speak and GazeSpeak (VERIFIED from secondary articles and the paper)
- **Look to Speak (Google, 2020, Android):**
  - Phrases sit in two columns; look off-screen left or right to pick a column. It "takes four eye movements … starting with 16 and cutting the number in half with each movement."
  - Looking up "snoozes" the app.
  - Settings: gaze sensitivity, off-screen distance (close/medium/far), gaze duration to trigger, feedback ping.
  - An undo gesture is **UNVERIFIED**.
- **GazeSpeak:**
  - 4-direction ambiguous keyboard (grouping in §1.1) on a 5,000-word trie with the top 4 predictions shown.
  - Mean time per sentence: e-tran board 137.8 s, GazeSpeak 80.9 s.

### 2.9 Reference speeds for other gaze methods

| Method | Result | Status |
|---|---|---|
| Dasher with gaze | up to 25 wpm after 1 h (2 experts) | VERIFIED |
| Dasher with gaze (Tuisku et al. 2008) | 2.5 → 17.3 wpm over ten 15-min sessions, Finnish | VERIFIED via abstract |
| Dwell-free eye typing, simulated perfect recogniser (Kristensson & Vertanen 2012) | 46 wpm after 40 min | VERIFIED |
| Eye-S | 6.8 wpm | from a search summary; not checked against the paper |
| QuikWriting-gaze and EyeK | no rate found | **UNVERIFIED** |
| Scrollable gaze keyboard, 500 ms dwell, experts (Špakov & Majaranta 2009) | 3-row 14.95 wpm; 2-row 11.17; 1-row 7.26 | VERIFIED |

---

## 3. Screen layouts for K = 3, 5, 8 with a constant control set

**Formulas**
- Pixel pitch p = diagonal_in × 25.4 / √(W_px² + H_px²) mm/px.
- Visual angle θ = 2·atan(s / (2D)), with s = px·p.
- 1° in px = 2D·tan(0.5°) / p.

**Displays**
- 15.6″ 1920×1080 at 100% scaling: 0.1799 mm/px; screen 34.5×19.4 cm = 32.1°×18.4° at 60 cm; **1° = 58.2 px**.
- 16″ 2560×1600 at 150% (CSS viewport 1707×1067): 0.2019 mm per CSS px; 1° = 51.9 CSS px.
- Windows display scaling changes CSS px. Compute sizes at runtime from physical units:
  - `pxPerCm = cardWidthCssPx/8.56` (ID-1 card is 85.60 mm wide);
  - `degToPx = (deg, Dcm=60) => 2*Dcm*Math.tan(deg*Math.PI/360)*pxPerCm`.
  - Viewing distance can be estimated from MediaPipe iris size. The horizontal iris diameter is ≈11.7±0.5 mm; Google reports 4.3% mean relative depth error (from the search summary of the Google blog post).
  - Use the Fullscreen API so browser chrome does not steal height.

**Layout L** (recommended; 1920×1080 CSS px, 16 px margins and gaps; x, y, w, h in px)

```
y=16   [ ⌫ Delete x=16 ][ ␣ Accept x=492 ][ ⟳ Next x=968 ][ ✓ Done x=1444, 2× dwell ]   each 460×300
y=332  [ TEXT PANEL (non-dwellable) x=16 w=1888 h=120: target phrase / typed text + inline candidate + greyed n-best ]
y=468  LETTER AREA x=16 w=1888 h=596
  K=3: 1×3, w=618.67, x = 16 | 650.67 | 1285.33, h=596
  K=5: 1×5, w=364.8,  x = 16 | 396.8 | 777.6 | 1158.4 | 1539.2, h=596
  K=8: 4×2, w=460, h=290, x = 16 | 492 | 968 | 1444, y = 468 | 774   (columns line up with the controls)
```

Order the controls Delete, Accept, Next, Done so that Done is far from Accept and needs 2× dwell.

| Target | px | cm | degrees at 60 cm | min side ÷ 4.56 cm | min side ÷ 7.24 cm |
|---|---|---|---|---|---|
| Control (4×1) | 460×300 | 8.27×5.40 | 7.89×5.15 | 1.18 | 0.75 |
| K=3 key (3×1) | 619×596 | 11.13×10.72 | **10.60×10.21** | 2.35 | 1.48 |
| K=4 key (4×1) | 460×596 | 8.27×10.72 | 7.89×10.21 | 1.81 | 1.14 |
| K=5 key (5×1) | 365×596 | 6.56×10.72 | **6.26×10.21** | 1.44 | 0.91 |
| K=8 key (4×2) | 460×290 | 8.27×5.22 | **7.89×4.98** | 1.14 | 0.72 |
| K=8 as 8×1 (rejected) | 222×596 | 3.99×10.72 | 3.81×10.21 | 0.88 | 0.55 |
| K=5 as 3+2 (rejected) | 619×290 | 11.13×5.22 | 10.60×4.98 | 1.14 | 0.72 |

**How well this fits the "fewer, larger targets" hypothesis**
- Layout L gives a clean, monotonic manipulation of the smaller key dimension: **10.2° → 6.3° → 5.0°** for K=3/5/8. Over the same range, unigram DA@1 rises .67 → .88 → .95. Single-row layouts for K ≤ 5 use tall keys, which suits the larger vertical gaze error.
- Alternative **Layout S** (controls in 300-px side columns, letters centred, computed):
  - K=3: 408×912 px (7.0°×15.6°).
  - K=5 (3+2 rows): 408×448 px (7.0°×7.7°).
  - K=8 (4×2): 302×448 px (5.2°×7.7°).
  - Controls: 300×516 px (5.2°×8.9°).
  - K=3 and K=5 end up with the same smaller dimension, which weakens the size manipulation. Rejected.
- Caveat: the controls (5.15° tall) are as small as the K=8 keys, so they are the size bottleneck in every condition. Either make the control row taller at the expense of letter height, or log control-selection errors separately.

---

## 4. Measuring decoder ambiguity

### 4.1 Definitions
Grouping g; vocabulary V with probability p(w); key sequence T = c_g(w); rank_g(w) = position of w among words sharing its key sequence, sorted by p.
- **DA@k** = Σ_w p(w)·1[rank_g(w) ≤ k]. DA@1 is Gong & Tarasewich's "disambiguation accuracy."
- **E[rank]** = Σ_w p(w)·rank_g(w). Expected Next presses per word = E[rank] − 1.
- **H(W|T)** = −Σ_{w,t} p(w,t)·log₂ p(w|t), with p(w|t) = p(w) / Σ_{w': c(w')=t} p(w'). Bits per word the decoder must recover from context (MacKenzie & Tanaka-Ishii 2007, eq. 4, VERIFIED).
- **KSPC** (NEXT model) = Σ p(w)(|w| + rank) / Σ p(w)(|w| + 1). Accept plays the role of space.
- **Collision rate** = Σ_w p(w)·1[|c⁻¹(c(w))| > 1]. Reported, but **not recommended** (§1.2).
- **Contextual versions for the LLM decoder.** On the actual phrase set, replace p(w) with P_LM(w | left context) renormalised over candidates matching T. Per-token rank r_i gives DA_ctx@1 = mean(r_i = 1), E_ctx[rank], and H_ctx = −mean log₂ P(w_i | T_i, ctx). Compute these offline for both decoders: they are the per-condition ambiguity covariates.
- **Key-stream entropy** H(K) = −Σ q_k log₂ q_k, in bits per letter press. Computed: ACD-3 1.584 (of a log₂3 = 1.585 maximum); FlexType-4 1.995 of 2; T9 2.876 of 3.

The core of `scratchpad/kbd/ambig.py` (VERIFIED by running):

```python
def codes(M, keymap, K):                      # M: [N, MAXLEN] letter indices, -1 = pad
    digits = np.where(M >= 0, keymap[np.clip(M, 0, 25)] + 1, 0)
    return (digits * (K + 1) ** np.arange(M.shape[1], dtype=np.int64)).sum(1)
def metrics(p, L, M, keymap, K):
    c = codes(M, keymap, K); o = np.lexsort((-p, c)); cs, ps = c[o], p[o]
    new = np.r_[True, cs[1:] != cs[:-1]]; gid = np.cumsum(new) - 1; st = np.flatnonzero(new)
    rank = np.arange(len(cs)) - st[gid] + 1; gsum = np.add.reduceat(ps, st)
    return dict(DA1=ps[rank == 1].sum(), Erank=(ps * rank).sum(),
                H=-(ps * np.log2(ps / gsum[gid])).sum(),
                KSPC=(ps * (L[o] + rank)).sum() / (ps * (L[o] + 1)).sum())
```

### 4.2 Theoretical minimum
- With one press per letter, a K-key keyboard supplies at most log₂K bits per letter: 1, 1.585, 2.32 and 3 bits for K = 2, 3, 5, 8.
- English carries roughly 0.6–1.3 bits/char with long context (Shannon 1951; well known, not re-fetched). Kimura uses ≈1.1 bits/char.
- By the Fano bound, if log₂K < H(X|C), errors cannot be eliminated. K=2 falls below the bound (L2K DA@1 .42; Kimura CER 23%). K=3 is the smallest K above it: decodable in principle with a strong language model, which supplies the residual ≈1.56 bits/word of unigram ambiguity.
- Ambiguous keyboards still need at least one selection per character. A Dasher-like adaptive coder needs only about H/log₂N selections per character, which is why Dasher reaches 17–25 wpm.

### 4.3 Error-free throughput model to fit
- **WPM = 60 / (5 · S_c · T_sel)**, where S_c = selections per character, including Accept, Next (= E[rank] − 1 per word) and corrections.
- **T_sel(W, modality) = T_lock + T_dwell + T_move(ID) + P_miss(W/σ)·T_recover**, with:
  - ID = log₂(A/W_e + 1);
  - P_miss = 1 − erf(w/(2√2σ))·erf(h/(2√2σ)).
- Throughput in bits/s is also a candidate dependent variable (Zhang, Zhai & Wobbrock, CHI 2019, VERIFIED to exist).

### 4.4 Breaking the K confound
- K sets both target size and ambiguity. Two factors separate them:
  - Size: express it as **size / σ_participant,modality**, with σ and O from per-participant calibration validation. This varies within K across modalities.
  - Ambiguity: the **decoder** (n-gram vs LLM) changes DA_ctx and E_ctx[rank] within K.
- Suggested mixed model: `log(wpm) ~ log(minside_deg/sigma_deg) + Erank_ctx + modality + (1 + log(minside/sigma) | pid)`, or fit the mechanistic model in §4.3 with nonlinear least squares.
- Exact selection errors are measurable: the target phrase defines the intended key at every step, so a wrong key is a dwell selection error.

---

## 5. UNVERIFIED or not found
- Lesher et al. 1998: concrete groupings for 3–5 keys (paywalled).
- "AUK" and "UniKey": no matching source found.
- Kristensson & Vertanen: no paper on an *ambiguous gaze keyboard* specifically. The related verified work is the 2012 dwell-free paper, the IUI 2023 adoption paper, and Vertanen's FlexType.
- EyeK and QuikWriting-gaze speeds.
- Look to Speak undo gesture.
- OptiKey suggestion-bar placement.
- Default 1€ filter values for webcam gaze.
- Dasher's exact on-screen keyboard speed (about 15 wpm, not confirmed).
- Kimura's frequency-based 3-key mapping. Our unigram DA@1 for it is .49, yet the paper reports GPT-4o CER equal to the other mappings. It is a single-author preprint using sentence-level offline decoding, so treat it with caution.

## 6. Sources
- Gong, Tarasewich & MacKenzie 2008 (NordiCHI): https://www.yorku.ca/mack/nordichi2008.html
- MacKenzie & Tanaka-Ishii 2007, ch. 5: https://www.yorku.ca/mack/chapter5.html
- SAK (TOCHI 2010): https://www.yorku.ca/mack/TOCHI2010.html
- One-key challenge (ASSETS 2009): https://www.yorku.ca/mack/assets2009.html
- KSPC (MacKenzie 2002): https://www.yorku.ca/mack/hcimobile02.html
- GazeSpeak: https://microsoft.com/en-us/research/uploads/prod/2017/01/gazespeakUpdated.pdf
- FlexType: https://par.nsf.gov/servlets/purl/10403998
- Kimura 2026: https://arxiv.org/abs/2606.11642
- Harbusch & Kühn 2003: https://aclanthology.org/E03-2006.pdf
- Lesher et al. 1998 (abstract only): https://researchconnect.buffalo.edu/en/publications/optimal-character-arrangements-for-ambiguous-keyboards/
- Feit et al. 2017: https://www.microsoft.com/en-us/research/wp-content/uploads/2017/01/everyday_eyetracking-1.pdf
- WebEyeTrack: https://arxiv.org/pdf/2508.19544
- OptiKey settings: https://github.com/OptiKey/OptiKey/blob/main/src/JuliusSweetland.OptiKey.Core/Properties/Settings.cs
- OptiKey fixation logic: https://github.com/OptiKey/OptiKey/blob/main/src/JuliusSweetland.OptiKey.Core/Observables/TriggerSources/KeyFixationSource.cs
- GazeTalk manual: https://www.wiki.cogain.info/images/e/ea/Short_manual_for_GazeTalk_5_2_2.pdf
- Majaranta et al. 2006: https://www.yorku.ca/mack/uais2006.html
- Penkar et al. 2012: https://www.cs.auckland.ac.nz/~lutteroth/publications/PenkarLutterothWeber2012-EyeDwellParameters.pdf
- Dasher: https://arxiv.org/pdf/cs/0204030v2
- Kristensson & Vertanen 2012: https://keithv.com/pub/dwellfree
- Kristensson, Mjelde & Vertanen 2023: https://www.pokristensson.com/pubs/KristenssonEtAlIUI2023.pdf
- Hansen et al. 2018: https://www.yorku.ca/mack/etra2018.html
- Špakov & Majaranta 2009: https://homepages.tuni.fi/oleg.spakov/publications/Spakov_PNJ_09.pdf
- Look to Speak: https://www.boia.org/blog/googles-new-look-to-speak-app-lets-you-communicate-through-eye-gaze-tracking and https://9to5google.com/2020/12/08/google-look-to-speak/
- MediaPipe Iris: https://research.google/blog/mediapipe-iris-real-time-iris-tracking-depth-estimation/
- Zhang, Zhai & Wobbrock 2019: https://faculty.washington.edu/wobbrock/pubs/chi-19.03.pdf
- Phrase set: https://www.yorku.ca/mack/phrases2.txt

## Files (all in `<research scratchpad, not included in the repo>/kbd/`)

| File | Contents |
|---|---|
| `ambig.py` | metrics |
| `fast2.py`, `optimize.py` | exhaustive alphabetic search |
| `opt_K3.json` … `opt_K8.json` | top 200 groupings per K, with full metrics |
| `lit_metrics.json` | literature groupings with metrics |
| `final_table.py`, `predict.py`, `phrase_amb.py`, `samekey.py`, `layout.py` | analysis scripts used above |
| `ts/dwell.ts`, `ts/test.ts` | tested dwell engine and its test |
| `*.txt` | extracted paper texts, `phrases2.txt` |