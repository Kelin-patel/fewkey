# Report: text-entry study methods, metrics and data resources for FewKey (CSE518)

Everything here was checked against primary sources or by downloading and analysing the files myself, unless it is marked **UNVERIFIED** or **(secondary)**. "Secondary" means I read the number in a later paper that cites the original, not in the original itself.

- Scratch root: `<research scratchpad, not included in the repo>` (written as `<S>` below).
- Data I downloaded is in `<S>/data/`.
- Scripts I wrote and ran are in `<S>/analysis/`.

---

## 0. Key takeaways for engineers

1. **Phrase file version.** Use `phrases2.txt` from **`https://www.yorku.ca/mack/PhraseSets.zip`**. Do not use the standalone `https://www.yorku.ca/mack/phrases2.txt`: it differs on 3 lines, and one of those lines is broken (details in §1.1). Lowercase every phrase.
2. **Norvig `count_1w.txt` covers the phrase set completely.** None of the 1,164 unique phrase words is missing. `count_2w.txt` is **not** purely lowercase, despite what its web page says. It has mixed case, `<S>` sentence-start tokens and some UTF-8, so fold the case when loading it.
3. **Ambiguity varies a lot across the three layouts.** These are numbers I computed on the MacKenzie phrases, with a 20k-word lexicon and perfectly typed key sequences:

   | Layout | Unigram top-1 | Bigram top-1 |
   |---|---|---|
   | 3-key alphabetical | 59.7% | 70.1% |
   | 5-key alphabetical | 78.9% | 85.2% |
   | 8-key (T9) | 89.7% | 92.1% |

   The LLM decoder has to beat the bigram column (§2.3).
4. **Consecutive letters often land on the same key.** With 3 keys, about **31%** of letter-to-letter steps inside a word select the same key again (22% with 5 keys, 13% with 8). Dwell re-arming must therefore not require the pointer to leave the key (§4.4).
5. **Design.** Block by Channel (outermost, because of calibration), then Keys, then Decoder. Order channels with a Williams square for 3 conditions (6 orders × 2 participants). Order the decoders AB/BA. Session 2 runs the mirror order of session 1. Per cell per session: 1 practice + 2 test phrases. Use Raw TLX (RTLX). Analyse with linear mixed models (LMMs) on log WPM, and with ART for errors and TLX (§6).
6. **Modelling caveat.** The key count changes width, distance, choice count (Hick) and ambiguity all at once. Use measured trial-level quantities (effective width, measured keystrokes per character) to separate them (§7.4).

---

## 1. Phrase sets

### 1.1 MacKenzie & Soukoreff (2003)

**Citation:** MacKenzie, I.S. & Soukoreff, R.W. (2003). *Phrase sets for evaluating text entry techniques*. CHI '03 Extended Abstracts, pp. 754–755.
**Paper page:** https://www.yorku.ca/mack/chi03b.html

**Statistics stated by the authors** (verified on the paper page): 500 phrases; minimum length 16, maximum 43, average 28.61 characters; 1,163 unique words; correlation with English letter frequencies 0.9541. The page says there is no punctuation and only a few uppercase letters, and that participants can be told to ignore case. The authors recommend presenting phrases drawn at random, one at a time.

**The two download sources disagree.** I downloaded both and diffed them.

| Source | MD5 | Line 246 | Line 360 | Line 366 |
|---|---|---|---|---|
| `https://www.yorku.ca/mack/phrases2.txt` (15,310 B) | `1a6a11b727570ba9ea6e79c39bbd3b59` | `a yard is almost as a meter` (**broken**) | `the ropes of a new organization` | `just like it says on the can good` |
| **`PhraseSets.zip` → `phrases2.txt`** (15,313 B), **recommended** | `d6e578936a39acef81a492ba01670030` | `a yard is almost as long as a meter` | `the hopes of a new organization` | `just like it says on the can` |
| `PhraseSets.zip` → `phrases2.txt.bak` | `38a1955f982cde8653b0ece07d272c99` | broken version | `hopes` | `can` |

- The `.bak` file gives a mean length of 28.61, which matches the paper.
- The zip also contains `AnalysePhrases.java` and `WordFreq.java`.
- Local copies: `<S>/data/phrases2.txt` (standalone) and `<S>/data/ps/phrases2.txt` (zip, canonical).

**What the canonical file looks like** (I analysed it in Python):

- ASCII only, **CRLF line endings**, and the file ends with CRLF.
- Exactly 500 non-empty lines.
- **No leading or trailing spaces and no double spaces.** The usual "trailing space" problem is not present in this version.
- Characters are limited to `[A-Za-z ]`: no punctuation and no digits.
- **35 phrases contain uppercase letters.** The words involved are `I` (26 occurrences), `Saturn, March, Sam, Valium, Mary, Sunday, Roman, February, Saturday, OK, Canada`.
- Size: 14,313 characters in total, mean 28.63 per phrase (min 16, max 43); 2,714 words, mean 5.43 per phrase (min 3, max 9); mean word length about 4.46.
- 1,164 unique words, whether or not case is folded.
- No duplicate phrases.
- Content quirks:
  - British/Canadian spellings: `favourite`, `labour`.
  - Misspellings: `looses` ("everybody looses in custody battles"), `loose` ("you will loose your voice"), `racketball`.
  - `cannot`, `everyday`.

**Preprocessing for FewKey:** apply `line.strip().lower()`. Optionally drop phrases containing words outside the decoder lexicon, so that OOV handling does not confound the study. With my filtered Norvig lexicons, the number of phrases whose words are all in the lexicon is:

| Lexicon size | Phrases fully covered |
|---|---|
| top 5k | 198 |
| top 10k | 313 |
| top 20k | 418 |
| top 50k | 475 |
| top 100k | 491 |

### 1.2 Vertanen & Kristensson (2011): Enron mobile email set

**Citation:** *A Versatile Dataset for Text Entry Evaluations Based on Genuine Mobile Emails*, MobileHCI 2011.
**Paper PDF:** http://www.keithv.com/pub/enronmobile/enronmobile.pdf
**Page:** https://www.keithv.com/software/enronmobile/

All files below were downloaded to `<S>/data/enron/`:

- `readme.txt`
- `mem1.txt` … `mem5.txt`: 40 sentences each, "easy to remember"
- `mem_bi.txt`: 40 sentences
- `bi40.txt`, `bi80.txt`, `bi160.txt`, `bi320.txt`
- `enronmobile.zip` (3.33 MB): the full set, `metadata.txt`, and the filtered subsets `mobile_orig*.txt` (2,239 → 2,109 → 1,877 → 1,446 → 1,347 sentences) plus speech versions `mobile_vp*` and `mobile_nvp*`

**Format:** UTF-8, LF line endings, tab-separated `id<TAB>text`, for example `mobile20	Are you going to join us for lunch?`.

**Selection criteria for the `mem*` sets** (from the readme): at least 3 words; at least 8 of 10 crowd workers remembered the sentence correctly; at least 8 of 10 copied it correctly. The `bi*` sets were chosen to keep character-bigram frequencies representative, using a modified version of the Paek & Hsu procedure.

**Content of the 200 `mem` sentences** (my analysis):

- Mixed case with punctuation. The character set is `!',.:?` plus the digits `0 1 3 4 8 9`.
- 27 sentences contain apostrophes (contractions).
- 4 contain digits (`8PM`, `3:30`, `49C1`, `30 minutes`).
- After normalising (lowercase, strip non-letters), the mean is 25.1 characters and 5.36 words, ranging from 3 to 13 words.
- No words are missing from `count_1w` once apostrophes are removed (`isnt`, `im`, etc. are in it).
- 184 of 200 sentences are fully covered by a top-20k lexicon.

**License:** the readme and the page contain **no license statement**. Cite the MobileHCI 2011 paper. The source text comes from the public Enron corpus. **UNVERIFIED:** the paper's page numbers.

**Which set to choose:** Kristensson & Vertanen, IUI 2012 (https://www.keithv.com/pub/phraseset/KristenssonVertanenIUI2012.pdf), state: *"we recommend text entry researchers first consider using either the MACKENZIE or the MOBILEEMAIL phrase sets."* Both gave similar entry and error rates. Having participants memorise each phrase before typing raised entry rates and slightly raised error rates.

**Recommendation for FewKey:** use the MacKenzie set as the primary set. It has no punctuation or digits, which suits a letter-only keyboard. Enron `mem*` needs contractions, digits and punctuation removed first.

---

## 2. Lexicon and n-gram resources

### 2.1 Norvig n-gram files

**Page:** https://norvig.com/ngrams/ (http redirects with a 301). The data comes from the Google Web Trillion Word Corpus (Brants & Franz, LDC). Norvig's code is MIT-licensed. **No separate license is stated for the data files**, so treat them as research use only, because they derive from LDC's Web1T.

Files downloaded to `<S>/data/`:

| File | Bytes | Lines | Format | MD5 |
|---|---|---|---|---|
| `count_1w.txt` | 4,956,241 | 333,333 | `word\tcount\n`; LF; ASCII; **all lowercase `[a-z]+`**; **sorted by count, descending**; counts range 12,711 to 23,135,851,162 (`the`); sum 5.88e11 | `1710e1aa36917a32ba8cee42acf8af4f` |
| `count_2w.txt` | 5,566,017 | 286,358 | `w1 w2\tcount\n`; LF; **sorted alphabetically, not by count**; counts ≥ 100,000; **44,054 keys contain uppercase** (e.g. `I`); **8,640 `<S> w` sentence-start bigrams**; 56 non-ASCII bytes (valid UTF-8, e.g. `Über uns`); 242,052 keys are pure `[a-z]+ [a-z]+` | `44766e613c3750f952b7861ca54a3e49` |
| `count_1w100k.txt` | 1,544,509 | 100,000 | same format as `count_1w` but **UPPERCASE** | n/a |

The Norvig page describes `count_2w` as "two-word (lowercase) bigrams". That description is **wrong**, as the table shows.

**Quirks that affect a decoder:**

- **Single letters.** All single letters are frequent in the web counts (`b`, `c`, …). Drop every one-letter word except `a` and `i`.
- **`cannot`** ranks only #106,595 (count 88,737), while `can not` appears as a bigram with count 180,466,484. The web tokenisation splits the word, so a unigram decoder will rank `cannot` far too low. Consider merging the two.
- **Case-sensitive bigrams.** `I can` is absent but `i can` has 6,589,730; `<S> I` is absent. Fold everything to lowercase on load and sum the counts.
- **Misspellings get low ranks.** `looses` is #67,808; `racketball` is #288,577 while `racquetball` is #25,779.

**Coverage of the MacKenzie phrase words** (1,164 lowercase types):

- **0 words are missing from `count_1w`.**
- Number of phrase words covered by the top-N Norvig words:

  | Top N | Phrase words covered |
  |---|---|
  | 5k | 782 |
  | 10k | 953 |
  | 20k | 1,081 |
  | 30k | 1,116 |
  | 50k | 1,141 |
  | 100k | 1,157 |

- Rarest phrase words: racketball (288,577), turfed (240,600), dewdrop (156,557), parkways (119,646), overdrawn (115,889), cannot (106,595), redouble (102,364).
- Bigram coverage of the 2,213 adjacent word pairs in the phrases: 1,650 (74.6%) appear in `count_2w` after lowercasing, 1,655 (74.8%) after full case-folding. For sentence starts, 453 of 500 phrases have their `<S> w` pair present.

**Loader snippet (verified):**
```python
import collections
uni = {w: int(c) for w, c in (l.rstrip('\n').split('\t') for l in open('count_1w.txt'))}
bi = collections.Counter()
for l in open('count_2w.txt', encoding='utf-8'):
    k, c = l.rstrip('\n').split('\t'); a, b = k.split(' ')
    bi[(a if a == '<S>' else a.lower(), b.lower())] += int(c)
```

### 2.2 Ambiguity of candidate layouts (my computation, `<S>/analysis/ambiguity.py`)

**Method:**

- Lexicon: the top-N `[a-z]+` words from `count_1w`, with one-letter words other than `a`/`i` removed. Tokens are weighted by their Norvig counts.
- Each key costs one keystroke, a space/commit costs one, and each extra candidate costs one "next" press. This is the T9-style keystrokes-per-character (KSPC) model of MacKenzie (2002).
- Layouts:
  - **3-alpha:** `abcdefghi | jklmnopq | rstuvwxyz`
  - **5-alpha:** `abcde | fghij | klmnop | qrstu | vwxyz`
  - **8-T9:** `abc def ghi jkl mno pqrs tuv wxyz`
  - **8-alpha:** `abc def ghij klm nop qrst uvw xyz`

**Results with the top-20k lexicon:**

| Layout | Distinct key codes | Words whose code is unique (types) | Token top-1 (unigram) | Extra "next" presses per word | KSPC (characteristic) | H(W\|K) bits/word |
|---|---|---|---|---|---|---|
| 3-alpha | 8,261 | 29.2% | 64.0% | 1.836 | **1.3083** | 1.763 |
| 5-alpha | 13,289 | 55.1% | 83.1% | 0.476 | **1.0799** | 0.757 |
| 8-T9 | 16,995 | 77.7% | 93.7% | 0.108 | **1.0182** | 0.261 |
| 8-alpha | 16,632 | 75.3% | 92.1% | 0.134 | 1.0226 | 0.319 |

KSPC for each lexicon size:

| Lexicon | 3-alpha | 5-alpha | 8-T9 |
|---|---|---|---|
| top 9,022 | 1.2347 | 1.0617 | 1.0144 |
| top 50k | 1.4216 | 1.1063 | 1.0233 |

**Sanity check.** MacKenzie (2002) reports T9 KSPC = **1.0072** using the British National Corpus (BNC) top 9,022 words (quoted in Wobbrock 2007, p. 58). My Norvig top-9,022 value of 1.0144 is in the same range. The difference comes from the corpus.

**Same-key repeats.** This is the share of consecutive letters inside a word that fall on the same key:

| Layout | Token-weighted lexicon | MacKenzie phrases |
|---|---|---|
| 3-alpha | 31.1% | 30.8% |
| 5-alpha | 21.9% | 21.5% |
| 8-T9 | 12.7% | 13.1% |
| 26 keys | 2.7% | 3.4% |

### 2.3 Baseline decoder accuracy on the MacKenzie phrases (`<S>/analysis/phrase_decode.py`)

**Setup:**

- Key sequences are perfect (oracle) and the previous word is always the correct one (oracle history).
- Bigram scoring uses "stupid backoff" with α = 0.4: P(w | prev) = c2/c1, and if the bigram is missing, α·c1(w)/N.
- OOV tokens are counted as failures.

| Lexicon | Layout | Words with >1 candidate | Top-1 unigram | **Top-1 bigram** | Extra "next" presses per word (bigram) | Phrases fully correct (top-1) |
|---|---|---|---|---|---|---|
| top 20k (87/2,713 tokens OOV) | 3-alpha | 89.2% | 59.7% | **70.1%** | 1.100 | 17.0% |
| | 5-alpha | 71.5% | 78.9% | **85.2%** | 0.255 | 42.0% |
| | 8-T9 | 51.3% | 89.7% | **92.1%** | 0.065 | 64.4% |
| top 100k (9 tokens OOV) | 3-alpha | 94.8% | 60.7% | **71.1%** | 1.319 | 18.2% |
| | 5-alpha | 81.8% | 80.5% | **86.9%** | 0.298 | 46.4% |
| | 8-T9 | 64.8% | 92.1% | **94.6%** | 0.072 | 74.6% |

These are reference targets for the trie/n-gram baseline and for the LLM decoder.

**Prior work using the same idea:** GazeSpeak (Zhang, Kulkarni & Morris, CHI 2017; https://microsoft.com/en-us/research/uploads/prod/2017/01/gazespeakUpdated.pdf). It has 4 alphabetical letter groups selected by eye gestures, with a trie over the 5,000 most common spoken-English words. The paper says "3248 unique eye gesture sequences. 83.5% of sequences match a unique word, 92.6% match two or fewer".

### 2.4 Alternative frequency resources

| Resource | Access | License | Notes |
|---|---|---|---|
| `wordfreq` 3.1.1 (PyPI; pure-Python wheel, works on Python 3.14) | `from wordfreq import word_frequency, zipf_frequency, top_n_list` | Code Apache-2.0; **data CC BY-SA 4.0** | Data is frozen at sources up to 2021. The author's `SUNSET.md` (Sept 2024) says "wordfreq will not be updated". Unigrams only, so not usable for the bigram baseline. |
| SUBTLEX-US (Brysbaert & New 2009, *Behavior Research Methods* 41:977–990) | crr.ugent.be/archives/1352; OSF https://osf.io/djpqz | OSF lists license as "Other" (**UNVERIFIED** terms) | 51M words of film and TV subtitles. Conversational register, which suits AAC-style text. Unigrams only. |
| COCA (wordfrequency.info) | Free top-5k sample after registration; full n-grams are paid | Proprietary (**UNVERIFIED** details) | n/a |
| Google Books Ngrams | storage.googleapis.com | CC BY 3.0 (**UNVERIFIED**) | Very large; needs to be pruned. |
| Enron full set | §1.2 | No license stated | Could be used to adapt a language model to email-style text. |

---

## 3. Metrics: formulas and citations

**Reference implementation:** `<S>/analysis/te_metrics.py`. It is tested against Wobbrock's worked examples: `msd('quickly','qucehkly')=3`, MSD error rate 0.375, WPM for 43 characters in 20 s = 25.2, and the Figure 3.2 example gives C=13, INF=2, IF=1, F=1.

Wobbrock, J.O. (2007). *Measures of text entry performance*. In MacKenzie & Tanaka-Ishii (Eds.), *Text Entry Systems*, Morgan Kaufmann, pp. 47–74. PDF: https://faculty.washington.edu/wobbrock/pubs/text-07.pdf. I rendered the equation pages and checked them.

| Metric | Formula | Source |
|---|---|---|
| **WPM** | WPM = (\|T\| − 1) / S × 60 × 1/5. T = final transcribed string (may include spaces and punctuation, not backspaces). S = seconds from entry of the **first** character to entry of the **last**, including backspaces. The −1 is there because timing starts at the first character. | Wobbrock 2007 Eq. 3.1. MacKenzie (2002b) has the example: (43 − 1)/20 cps. |
| CPS | (\|T\| − 1)/S | ibid. |
| AdjWPM | WPM × (1 − U)^a, where U = uncorrected error rate and a ≥ 1 is a penalty exponent | Eq. 3.2 (Matias et al. 1996; Wobbrock et al. 2006) |
| Learning curve | WPM = a·X^b (power law) | Eq. 3.5 |
| **KSPC** (dependent measure) | \|IS\| / \|T\|, where IS = input stream including backspaces | Eq. 3.6 (Soukoreff & MacKenzie 2001) |
| **KSPC** (characteristic of a method) | Σ(K_w·F_w) / Σ(C_w·F_w), counting a trailing space in both K_w and C_w. Reference values: QWERTY 1.0000, multitap 2.0342, T9 1.0072 (BNC). | Eq. 3.13; MacKenzie (2002), *Mobile HCI 2002*, LNCS 2411, pp. 195–210 |
| **MSD** | Levenshtein distance between presented P and transcribed T (dynamic-programming algorithm in Wobbrock's Fig. 3.1) | Soukoreff & MacKenzie (2001), CHI EA |
| **MSD error rate** | MSD(P,T) / max(\|P\|,\|T\|) | Eq. 3.8 |
| Character classes | **C** = correct characters in T = max(\|P\|,\|T\|) − MSD. **INF** = incorrect, not fixed = MSD(P,T). **IF** = incorrect, fixed = all characters backspaced during entry, regardless of whether they were correct. **F** = fix keystrokes (backspaces). | Wobbrock Table 3.1; Soukoreff & MacKenzie (2003), CHI 2003, pp. 113–120, https://www.yorku.ca/mack/chi03.html |
| **Corrected error rate** | IF / (C + INF + IF) | Eq. 3.9 |
| **Uncorrected error rate** | INF / (C + INF + IF) | Eq. 3.10 |
| **Total error rate** | (INF + IF) / (C + INF + IF) | Eq. 3.11 |
| Correction efficiency | IF / F (can exceed 1 when one fix action erases several characters, e.g. deleting a whole word) | Eq. 3.14 |
| Participant conscientiousness | IF / (IF + INF) | Eq. 3.15 |
| Utilized / wasted bandwidth | C / (C+INF+IF+F); (INF+IF+F) / (C+INF+IF+F) | Eq. 3.16, 3.17 |
| Text entry throughput (bits/s) | Mutual information between P and T, estimated from character alignment, multiplied by entry speed | Zhang, Zhai & Wobbrock, CHI 2019, https://faculty.washington.edu/wobbrock/pubs/chi-19.03.pdf; code https://github.com/DrustZ/Throughput |
| **WER** | (S + D + I) / N_ref = word-level Levenshtein(P_words, T_words) / \|P_words\|. Can exceed 100%. | Standard speech-recognition definition, used in Vertanen & Kristensson's work. I did not pull a single canonical text-entry citation. |
| CER (Vertanen convention) | MSD(P,T) / \|P\|. Note the denominator differs from the MSD error rate, which uses max(\|P\|,\|T\|). | Vertanen & Kristensson papers (**UNVERIFIED** exact source) |

**Gaze-typing-specific metrics:**

- **Read text events (RTE).** Definition (Majaranta, MacKenzie, Aula & Räihä, *UAIS* 5(2), 2006; https://www.yorku.ca/mack/uais2006.html): "a participant switching point of gaze from the virtual keyboard to the typed text to review the text written so far". Reported per phrase in CHI 2003 (Majaranta et al., *Auditory and visual feedback during eye typing*, https://www.yorku.ca/mack/chi03d.html: visual-only 2.77 vs click+visual 1.28) and per character in UAIS 2006 (visual-only 0.110, speech-only 0.047).
- **Re-focus events (RFE).** "average number of times a participant re-focuses on a key to select it" (UAIS 2006; shrinking feedback 0.187 vs no shrink 0.297 per key).
- **Attended keys not selected (ANS)** and **text-field events.** From the GazeTalk data-recording manual (https://www.wiki.cogain.info/images/9/93/Data-recording-in-gazetalk.pdf; Aoki, Hansen & Itoh, COGAIN 2006):
  - ANS = "the number of keys gazed but not activated (i.e., gazes with duration that is less than dwell time for key activation) per character".
  - Text-field events = gazes at the text field ÷ characters typed.
  - The same tool also reports Net-WPM, which uses "effective time" covering only typing-related events.
- **Attended keys per character** was the best predictor of errors (r = 0.915) in Aoki, Hansen & Itoh (2009), *UAIS* 8(4):297–310, doi:10.1007/s10209-009-0152-5. This is from the abstract.

**FewKey operational definitions.** These are my recommendations, not taken from a paper. Log enough raw events to compute all of them.

- **Selections-based KSPC:** all dwell selections (letter keys + space/commit + candidate/"next" + delete/undo) ÷ \|T\|. Also report selections per word.
- **Disambiguation keystroke cost (DKC):** Σ over words of (selections spent choosing among candidates) ÷ Σ(\|w\| + 1). The ideal cost is (rank − 1) per word under a "next" scheme (§2.2).
- **Key-level error rate (dwell selection errors):** MSD(intended key-code string, selected key-code string) ÷ max(lengths). The intended code is the presented phrase mapped through the layout.
  - **False (Midas) selections:** selections later undone by delete/undo, ÷ all selections.
  - **Aborted dwells:** dwell episodes that reach at least 50% progress and then exit without selecting, ÷ characters. This is the analogue of ANS.
  - **RFE:** pointer re-entries into the target key before it is selected.
- **Applying C/INF/IF/F to an ambiguous keyboard.** Apply the classes to the committed text stream. Deleting a whole word with one action counts F = 1 and IF = the number of characters removed, so correction efficiency can be greater than 1 (Wobbrock p. 59).
- **Decoder accuracy:**
  - **Online top-1:** the first-ranked candidate at commit equals the target word, given what the user actually keyed.
  - **Offline oracle top-1:** replay the correct key codes with the correct history (as in §2.3).
  - Also report top-k, mean reciprocal rank (MRR), mean candidate rank, and decoder latency (p50/p95 ms).

---

## 4. Dwell-time norms and feedback

### 4.1 Reported numbers

| Finding | Source |
|---|---|
| Constant dwell of 450–1000 ms gives novices about **5–10 WPM** | Majaranta, Ahola & Špakov, CHI 2009, *Fast gaze typing with an adjustable dwell time*, pp. 357–360, https://homepages.tuni.fi/oleg.spakov/publications/Majaranta_CHI_09.pdf |
| With adjustable dwell: started at 1000 ms. Session 1 mean dwell **876 ms → 6.90 WPM**; session 4: **378 ms, 16.2 WPM**; session 10: **282 ms → 19.89 WPM**. MSD error rate 1.28% → 0.36%; KSPC 1.09 → 1.18. Last-session dwell range 180–380 ms. Adjustable from 150 to 2000 ms (600 ms at the midpoint) via `DT = 300·exp(X/12) − 150`, X = 0..24. Each session was 15 minutes of typing; 11 participants; Tobii tracker. | same |
| Feedback in that study: a closing-circle animation, then the key visually "pressed" and a **click sound**. The **active area was larger than the visible key** to tolerate calibration error. Participants kept the circle even at short dwell times. | same |
| 900 ms dwell (400 ms delay + 500 ms shrink): **6.97 WPM**, 0.54% error. **Click+visual was best (7.55 WPM in block 4).** 450 ms dwell: 9.89 WPM, 1.20% error. | Majaranta et al., UAIS 2006 |
| UAIS 2006 recommendations: at short dwell (≤450 ms) use simple one-level feedback with a "distinct point for selection". At long dwell, animate the progress. "Use a short non-speech sound to confirm selection." | same |
| Theoretical limit of **22 WPM** with 500 ms dwell + 40 ms saccade. Typical dwell 0.4–1 s. Dwell under 500 ms can feel too short. Camera Mouse about 6 WPM at 0.5 s dwell (Betke 2002). Hansen et al. head-pointing dwell typing about 5.5 WPM. | (secondary) Gizatdinova, Špakov & Surakka, AVI 2012, citing Majaranta & Räihä 2007, Špakov & Miniotas 2004, Betke 2002 |
| Webcam **head pointing vs Tobii gaze**, with key selection by spacebar: head **4.42 WPM** (3.8% errors), gaze **10.98 WPM** (8% errors). Keys were 75/95/115 px squares. Head pointing + mouth-open selection gave 3.07 WPM. Gaze targets under about 50 px are "virtually impossible". | Gizatdinova et al., AVI 2012, https://homepages.tuni.fi/oleg.spakov/publications/Gizatdinova_AVI_12.pdf |
| Gaze typing about as fast as head typing; both slower than mouse; gaze had the most errors | Hansen, Tørning, Johansen, Itoh & Aoki, ETRA 2004, pp. 131–138 (abstract-level; **numbers UNVERIFIED**) |
| Low-cost webcam (with IR) + GazeTalk/StarGazer: **6.56 WPM** vs 6.26 WPM on a commercial tracker. Large-key interfaces are robust to tracker error. Accuracy of 0.5–1° is enough for targets above 20×20 px at 50 cm. | (secondary) Hamid & Kristensson, *40 Years of Eye Typing*, PACM HCI 8(ETRA) Art. 222, 2024, https://pokristensson.com/pubs/HamidKristenssonETRA2024.pdf, citing San Agustin et al. ETRA 2010. The review's "16.2 CPS" for Abe et al. is probably CPM (**UNVERIFIED**). |
| Fastest dwell-based result reported is 19.9 WPM. Dynamic/cascading dwell (Mott et al. CHI 2017) gave +16.67% entry rate at the same error rate. Dwell-free typing has a 46 WPM human-performance estimate (Kristensson & Vertanen, ETRA 2012). | (secondary) Hamid & Kristensson 2024 |
| GazeSpeak (phone camera, 4-group ambiguous keyboard): a sentence of about 30 characters took **80.9 s**, versus 137.8 s with an e-tran board. That is about 4.3 WPM by my calculation. Gesture recognition accuracy 86%. | Zhang, Kulkarni & Morris, CHI 2017 |
| Head-pointing DwellType in VR, **400 ms dwell**, circular progress bar plus beep: **11.65 WPM** (between-subjects, 6 sessions, about 50 minutes) | arXiv 2010.03247 (*Exploration of Hands-free Text Entry Techniques for VR*). The head pointer there is an HMD IMU, which is more precise than a webcam. |
| Eye tracking with ISO 9241-9 tasks: dwell **750 ms (long) and 500 ms (short)**. Movement time excluded dwell ("positioning time started as soon as the eye or mouse moved"). Eye+spacebar 3.78 bits/s, mouse 4.68 bits/s. | Zhang & MacKenzie, HCII 2007, LNCS 4552, pp. 779–788, https://www.yorku.ca/mack/hcii2007.html |
| WebEyeTrack: 2.32 cm error on GazeCapture | arXiv 2508.19544 (abstract). This is mobile-device data; error at laptop distance is UNVERIFIED. |

### 4.2 Dwell-limited WPM ceiling

This is a derived formula, not a published one. The 0.3 s pointer travel/latency term is my assumption:

WPM_max = 12 / (KSPC × (T_dwell + T_move)), with times in seconds.

| T_dwell | KSPC 1.0 | 3-alpha (1.308) | 5-alpha (1.080) | 8-T9 (1.018) |
|---|---|---|---|---|
| 0.4 s | 17.1 | 13.1 | 15.9 | 16.8 |
| 0.6 s | 13.3 | 10.2 | 12.3 | 13.1 |
| 0.8 s | 10.9 | 8.3 | 10.1 | 10.7 |
| 1.0 s | 9.2 | 7.1 | 8.5 | 9.1 |

### 4.3 Recommended starting parameters

These are engineering recommendations synthesised from the sources above.

- **Gaze (webcam):** start at about 800–1000 ms. Use a selection area larger than the visible key. Optionally let the user adjust dwell between sentences, as in Majaranta 2009, but this confounds dwell with condition, so fix it per session or log it.
- **Head pointer:** 500–800 ms.
- **Mouse (ceiling condition):** use the **same dwell** as the other channels, so that only the pointing channel varies.
- **Feedback:** progress ring or shrink animation, a key-down visual and a short click sound when the selection fires.

**Visual angle conversion:** px_per_deg = d_cm · tan(1°) · (screen_px_width / screen_cm_width). For example, at 60 cm on a 15.6-inch 1920-px laptop (about 34.5 cm wide), 1° ≈ 58 px. Report key sizes in degrees.

### 4.4 Midas touch mitigation, cooldown and re-arming

- **Midas touch** is defined in Jacob (1990), CHI, *"What you look at is what you get"*; also Jacob 1991, *ACM TOIS* 9(2). The basic mitigation is the dwell itself.
- **Recommended additions:**
  - **Hysteresis:** the exit boundary is larger than the entry boundary.
  - **Gap tolerance:** keep dwell progress through 100–200 ms of dropout or blinks, using a leaky integrator instead of a hard reset.
  - **Non-interactive stimulus area:** place the phrase and text display away from the keys.
- **Re-arming.** Because 31%, 22% and 13% of transitions repeat the same key (§2.2), **do not require the pointer to leave and re-enter a key before it can be selected again.** After a selection, show a clear reset, wait through a short refractory period (about 150–300 ms, to be tuned in pilots), then restart the dwell timer on the same key. Log every repeat selection so you can measure accidental double entries. Alternative designs require an exit and re-entry, which would cost a lot of time with these layouts.

---

## 5. NASA-TLX

**Sources:** Hart & Staveland (1988), *Development of NASA-TLX (Task Load Index): Results of empirical and theoretical research*, in *Advances in Psychology* 52:139–183, doi:10.1016/S0166-4115(08)62386-9. Hart (2006), *NASA-Task Load Index (NASA-TLX); 20 years later*, Proc. HFES 50th Annual Meeting, pp. 904–908. The official NASA site (`humansystems.arc.nasa.gov`) refused connections during this session.

**Rating-scale definitions.** I took these from a verbatim reproduction of the paper-and-pencil form (https://www.cavse.msstate.edu/workshops/resources/Ergonomics/NASA%20TLX.pdf), which says "mission" where the original says "task".

| Subscale | Endpoints | Description |
|---|---|---|
| Mental Demand | Low / High | "How much mental and perceptual activity was required (e.g., thinking, deciding, calculating, remembering, looking, searching, etc)? Was the task easy or demanding, simple or complex, exacting or forgiving?" |
| Physical Demand | Low / High | "How much physical activity was required (e.g., pushing, pulling, turning, controlling, activating, etc.)? Was the task easy or demanding, slow or brisk, slack or strenuous, restful or laborious?" |
| Temporal Demand | Low / High | "How much time pressure did you feel due to the rate or pace at which the task[s or task elements] occurred? Was the pace slow and leisurely or rapid and frantic?" |
| Performance | **Good / Poor** in the definitions table; **Perfect / Failure** on the form | "How successful do you think you were in accomplishing the goals of the task set by the experimenter (or yourself)? How satisfied were you with your performance in accomplishing these goals?" |
| Effort | Low / High | "How hard did you have to work (mentally and physically) to accomplish your level of performance?" |
| Frustration | Low / High | "How [insecure,] discouraged, irritated, stressed and annoyed versus [secure,] gratified, content, relaxed and complacent did you feel during the task?" |

**Short form** (one question per scale, as reproduced by the Arif lab, https://www.asarif.com/notes/scales/NASA-TLX_Questionnaire.pdf):

- Mental Demand: "How mentally demanding was the task?"
- Physical Demand: "How physically demanding was the task?"
- Temporal Demand: "How hurried or rushed was the pace of the task?"
- Performance: "How successful were you in accomplishing what you were asked to do?" (Perfect ↔ Failure)
- Effort: "How hard did you have to work to accomplish your level of performance?"
- Frustration: "How insecure, discouraged, irritated, stressed, and annoyed were you?"
- All scales except Performance use Very Low ↔ Very High.

**Scale format:** a line with 20 equal intervals, which gives **21 tick marks, scored 0–100 in steps of 5** (the GMU scale database and Wikipedia agree). Performance is reversed (left = good), so on every subscale a higher score means more workload. Implement it as a slider snapping to multiples of 5, with no visible number.

**Scoring:**

- **Weighted TLX:** 15 pairwise comparisons; each subscale's weight is the number of times it was chosen (0–5); score = Σ(rating × weight) / 15.
- **Raw TLX (RTLX):** the mean of the 6 ratings.
- Hart (2006) reviewed studies comparing the two and reports that **RTLX is widely used** (Wikipedia quotes it as possibly increasing "experimental validity"). The details of the comparison counts are **UNVERIFIED**. Also cite Byers, Bittner & Hill (1989), *Traditional and raw task load index (TLX) correlations: are paired comparisons necessary?* (**UNVERIFIED** page numbers).

**Administration:** immediately after each condition block, with the participant thinking about that block only. With 18 cells, use RTLX to keep it short (about 30–45 s each).

---

## 6. Experimental design

### 6.1 Williams (balanced Latin square) design

Williams, E.J. (1949), *Australian J. Scientific Research* A2:149–168.

**Algorithm:**

1. First row: 0, 1, n−1, 2, n−2, 3, …
2. Row r (r = 0 … n−1): add r to every entry of the first row, modulo n.
3. If n is **odd**, append the n reversed rows, giving 2n sequences.

**Result:** every condition appears once in each position (within each square), and every ordered pair of adjacent conditions occurs exactly once (n even) or exactly twice (n odd). I checked this for n = 2–9 and 18 (`<S>/analysis/williams.py`).

```ts
export function williams(n: number): number[][] {
  const first = [0]; let lo = 1, hi = n - 1, takeLo = true;
  while (first.length < n) { first.push(takeLo ? lo++ : hi--); takeLo = !takeLo; }
  const rows = Array.from({ length: n }, (_, r) => first.map(x => (x + r) % n));
  return n % 2 ? [...rows, ...rows.map(r => [...r].reverse())] : rows;
}
// n=3 -> [0,1,2],[1,2,0],[2,0,1],[2,1,0],[0,2,1],[1,0,2]
// n=6 -> [0,1,5,2,4,3],[1,2,0,3,5,4],...
```

In R, `crossdes::williams(n)` does the same (crossdes 1.1-2 on CRAN).

### 6.2 Recommended design: 3 (Channel) × 3 (Keys) × 2 (Decoder) × 2 (Session), within subjects, N = 12

**Block nesting.** Channel is the outermost block, because each channel needs its own calibration and setup. Inside each channel come the 3 key layouts, and inside each layout the 2 decoders as adjacent cells.

**Counterbalancing.** I checked this schedule in a script: each channel appears in each position 4 times, and each decoder appears first or second 54 times.

- **Channel order:** Williams square for 3 conditions, giving 6 sequences; participant p uses sequence p mod 6, so each sequence is used by 2 participants.
- **Key-count order within each channel block:** a Williams-for-3 sequence chosen to differ across participants. Ideally also vary it across the three channel blocks of one participant.
- **Decoder order:** AB/BA, alternating by participant and flipping on every key block.
- **Session 2:** the mirror (reverse) of the session 1 sequence, run 1–7 days later. Majaranta 2009 kept gaps to 2 days or less.
- Running the full 18-cell order as a Williams square for 18 is impossible with 12 participants, because it needs 18 sequences.

**Trials.**

- Per cell per session: **1 practice + 2 test phrases**, so 54 phrases per session.
- Each test cell then gets 4 phrases per participant and 48 across participants, 864 test phrases in total.
- If pilot WPM is higher than expected, raise this to 3 test phrases.
- At the start of each channel block: calibrate, check accuracy (record it), and type 1 warm-up phrase.

**Phrases.**

- Use lowercased MacKenzie phrases (zip version), restricted to those fully covered by the shared decoder lexicon (418 with top-20k).
- Sample 108 per participant without replacement, never repeating a phrase within a participant, and assign them to cells at random.
- Model phrase as a random effect.
- Show the phrase above the keyboard in a non-interactive area.
- Instruct: "as quickly and accurately as possible; correct errors noticed within the current word", following Majaranta 2009.
- Discard a phrase if recalibration was needed in the middle of it (Majaranta 2009 rule).

**Session length** (estimate: 5.7 words per phrase; about 5 WPM for gaze and head, about 10 WPM for mouse):

| Activity | Time |
|---|---|
| Typing, gaze + head (36 phrases) | ≈ 41 min |
| Typing, mouse (18 phrases) | ≈ 10 min |
| 3 calibrations | ≈ 6 min |
| Breaks between channels | ≈ 10 min |
| RTLX (18 × ~0.75 min) | ≈ 13 min |
| Session 1 only: consent, demographics, tutorial | +10–15 min |

That comes to about **80–95 minutes per session**, which is long for gaze work. Majaranta 2009 used 15-minute typing sessions; GazeSpeak capped each condition at 10 minutes "to avoid excessive fatigue". To shorten it:
- In session 1, give RTLX only once per channel, and run the full 18-cell RTLX in session 2, when participants are practised.
- Or cap any single cell at about 5 minutes.

**Logging per event:** timestamp (performance.now), pointer x/y, channel confidence or tracking loss, key enter/exit, dwell progress, selection (key id), decoder candidates with scores and latency, commits, deletes/undos, recalibrations, and the stimulus id. Every metric in §3 and §7 can be computed from these.

### 6.3 Analysis plan

**Data preparation.**
- One row per test phrase.
- Exclude practice phrases and phrases with recalibration or tracking-loss above a pre-registered threshold.
- Main dependent variables: WPM, WER, MSD/uncorrected/total error rates, key-level error rate, false-selection and aborted-dwell rates, selections-based KSPC and DKC, decoder top-1, RTLX.

**Entry rate: LMM on log(WPM).** In R: `lme4` 2.0-6, `lmerTest` 3.2-1, `emmeans` 2.0.4.
```r
m <- lmer(log(WPM) ~ Channel*Keys*Decoder + Session + (1 + Channel | P) + (1 | Phrase), data = d)
# if singular: (1|P) + (1|P:Channel) + (1|Phrase)
anova(m)                                   # Satterthwaite df
emmeans(m, pairwise ~ Keys | Channel * Decoder, adjust = "holm", type = "response")
```

**Error rates.**
- Preferred: `glmer(cbind(err, chars - err) ~ Channel*Keys*Decoder + Session + (1|P) + (1|Phrase), family = binomial)`.
- Alternative: aggregate per cell and use **ART** (ARTool 0.11.2: `art()`, `artlm()`, `art.con()`):
```r
a <- art(UER ~ Channel*Keys*Decoder + (1|P), data = cellMeans); anova(a)
art.con(a, "Channel:Keys", adjust = "holm")   # ART-C contrasts
```
- ART reference: Wobbrock, Findlater, Gergle & Higgins, CHI 2011, doi:10.1145/1978942.1978963. ART-C: Elkin, Kay, Higgins & Wobbrock, UIST 2021, doi:10.1145/3472749.3474784.

**RTLX:** ART on the per-cell ratings.

**Learning effects:** keep Session as a fixed effect and test Session × Keys and Session × Channel. Also fit the power law WPM = a·X^b (Wobbrock Eq. 3.5) against cumulative phrase index for each channel.

**Report:** means with 95% CIs. Marginal and conditional R² (Nakagawa) for LMMs; partial η² for ART.

**Python alternative.**
- `statsmodels` 0.15.0 has a Python 3.14 Windows wheel. I tested this crossed-random-effects form on synthetic data (`<S>/analysis/lmm_demo.py`):
  ```python
  df['one'] = 1
  smf.mixedlm('logWPM ~ C(Keys)*C(Decoder)*C(Channel) + C(Session)', df, groups='one',
              vc_formula={'P': '0 + C(P)', 'Phrase': '0 + C(Phrase)'}).fit(reml=True)
  ```
- `pymer4` 0.9.2 imports `rpy2`, so it needs R installed. **R is not installed on this machine.**
- There is no maintained Python port of ART on PyPI (`ARTool` and `artool` were not found), so use R for ART.

**Existing web tool:** TextTest++ (https://github.com/DrustZ/TextTestPP; Zhang & Wobbrock, UIST 2019) is a browser-based text-entry testbed that exports CSV/JSON and computes throughput. Its license is **UNVERIFIED**. It could serve as a reference for log formats.

---

## 7. Modelling: WPM as a function of target width, ambiguity and channel

### 7.1 Fitts' law with effective width

Wobbrock, Shinohara & Jansen, CHI 2011 (https://faculty.washington.edu/wobbrock/pubs/chi-11.01.pdf), Eq. 1–4, checked visually:

- **IDe = log2(Ae/We + 1)**, where Ae is the mean actual movement distance.
- **We = 4.133 × SDx**, where SDx is the standard deviation of endpoints along the task axis (undershoots negative).
- Bivariate spread for 2-D: **SDx,y = sqrt( Σ( sqrt((xi−x̄)² + (yi−ȳ)²) )² / (N−1) )**, plugged into the same We equation. On 2-D data it gave better model fits (r = .962 vs .951 with SDx).
- Model: **MT = a + b·IDe**.
- Throughput, mean-of-means: TP = mean(IDe/MT), computed per participant and then averaged. Slope-inverse throughput is 1/b. The paper suggests reporting both, and found mean-of-means had lower variance.
- Background: MacKenzie (1992), *HCI* 7:91–139; Soukoreff & MacKenzie (2004), *IJHCS* 61:751–789; ISO 9241-9 / ISO 9241-411.

**For dwell selection,** follow Zhang & MacKenzie (2007): measure pointing time **excluding** the dwell, from movement onset (or the previous selection) to dwell onset. Treat the dwell as a separate additive constant.

**Gaze caveat.** Saccade duration is nearly constant across these amplitudes, so b will be small for gaze and width mainly affects errors and aborted dwells. Gizatdinova 2012 saw a non-significant trend toward higher speed and fewer errors with larger keys for gaze.

**Roig-Maimó et al. 2018** (head tracking on mobile, *Rev. Colomb. Comput.*, https://www.yorku.ca/mack/rcc2018.pdf): throughput 0.74 bits/s on a non-ISO task. They recommend computing it as division of means with an accuracy adjustment, not as the reciprocal slope.

### 7.2 Hick–Hyman law

- Hick (1952), *QJEP* 4:11–26: RT = b·log2(n + 1).
- Hyman (1953), *J. Exp. Psych.* 45:188–196: RT = a + b·H_T, where H_T is the information content.
- Soukoreff & MacKenzie (1995), *Behaviour & IT* 14:370–379 (https://www.yorku.ca/mack/bit95.html):
  - Novice visual search: RT = a′ + b′·log2(n), with a′ = 0, b′ = 0.2 s/bit, n = 27, giving 1.53 s per character.
  - Fitts' law with a = 0 and b = 1/4.9 s/bit.
  - Weighted movement time **MT̄ = Σ P_ij·MT_ij** over all 27×27 digraphs.
  - Bounds: **8.9 WPM (novice) to 30.1 WPM (expert)**.
  - WPM = CPS × 60/5.

### 7.3 Prior models that combine movement and keystrokes per character

- **Silfverberg, MacKenzie & Korhonen (2000),** CHI, pp. 9–16, *Predicting text entry speed on mobile phones*. Fitts' law per key transition, weighted by digraph probability, with the extra keystrokes of each method (KSPC). Predicted expert T9 speed is 41–46 WPM; multitap about 21–27 WPM. This is abstract-level; the coefficients are **UNVERIFIED**.
- Pavlovych & Stuerzlinger, *Modelling non-expert text entry speed on phone keypads* (https://vvise.iat.sfu.ca/user/data/papers/nonexpertmodel.pdf) adds visual search and decision terms. **UNVERIFIED** details.
- Lesher, Moulton & Higginbotham (1998), *IEEE Trans. Rehab. Eng.* 6(4):415–423, and Gong & Tarasewich (2005), CHI, pp. 211–220: ambiguous-keyboard and alphabetically constrained layout optimisation. **UNVERIFIED** numbers.

### 7.4 Proposed FewKey model and how to fit it

My formulation, built from the sources above:

- Time per selection for channel c and width W:
  t_sel(c, W) = a_c + b_c·IDe(W) + T_dwell,c [ + h·log2(k) for novices ]
- Effective keystrokes per character:
  KSPC_eff(k, decoder) = 1 + (E[extra selections/word] + E[correction selections/word]) / (mean characters per word + 1)
  Take these from the logs; a priori values are in §2.2 and §2.3.
- Entry rate:
  WPM = 12 / ( KSPC_eff · t_sel + v / (characters per word + 1) ), where v is a per-word verification/commit overhead.

**Fitting:**

1. Nonlinear least squares per channel with `scipy.optimize.curve_fit`. I tested the pattern on synthetic data and it recovered the parameters:
   ```python
   f = lambda X, a, b: 12 / (X[1] * (a + b * X[0] + dwell))
   popt, _ = curve_fit(f, (IDe, KSPC), WPM)
   ```
2. A linearised LMM: `log(WPM·KSPC_eff) ~ IDe*Channel + (1|P)`. Compare with the factorial model using AIC and leave-one-participant-out RMSE and R².

**Identifiability caveat.** Within a channel, k = 3/5/8 sets W, the distance between keys, the Hick term and ambiguity **all at once**. With 3 levels you cannot separate more than about 2 parameters. Ways to break the confound:

- Use **trial-level measured** quantities: KSPC_eff per phrase (it varies with phrase content and decoder) and We per participant × channel.
- Use the Decoder factor: LLM vs n-gram changes ambiguity cost while the geometry stays the same.
- Optionally add a size-only manipulation, for example the 5-key layout at two widths, in a short sub-block or the pilot, if you want to claim a width effect independent of ambiguity.

---

## Files produced

All under `<research scratchpad, not included in the repo>/`.

**Data:**
- `data/ps/phrases2.txt` (canonical, from the zip)
- `data/phrases2.txt` (standalone web version, has the defect)
- `data/count_1w.txt`, `data/count_2w.txt`, `data/count_1w100k.txt`
- `data/enron/` (mem1–5, bi40, mem_bi, readme, the full zip and its extracted contents)

**Scripts:**
- `analysis/ambiguity.py`: layout ambiguity and KSPC
- `analysis/phrase_decode.py`: unigram and bigram decoding on the phrase set
- `analysis/williams.py`: Williams squares and balance check
- `analysis/te_metrics.py`: WPM, MSD, C/INF/IF/F error rates, WER
- `analysis/lmm_demo.py`: statsmodels LMM and curve_fit, tested in the scratch venv `venv/` (Python 3.14, statsmodels 0.15.0, pandas 3.0.6, scipy 1.18.1)

**Downloaded papers:** `papers/` (Wobbrock 2007 chapter, Majaranta CHI 2009, Gizatdinova AVI 2012, GazeSpeak, Hamid & Kristensson 2024, Wobbrock CHI 2011, Zhang et al. CHI 2019, Kristensson & Vertanen IUI 2012, NASA-TLX form reproductions).

## Sources

- [MacKenzie & Soukoreff 2003 phrase set paper](https://www.yorku.ca/mack/chi03b.html), [PhraseSets.zip](https://www.yorku.ca/mack/PhraseSets.zip), [standalone phrases2.txt](https://www.yorku.ca/mack/phrases2.txt)
- [Enron Mobile dataset](https://www.keithv.com/software/enronmobile/), [Kristensson & Vertanen IUI 2012](https://www.keithv.com/pub/phraseset/KristenssonVertanenIUI2012.pdf)
- [Norvig n-grams](https://norvig.com/ngrams/), [wordfreq SUNSET note](https://raw.githubusercontent.com/rspeer/wordfreq/master/SUNSET.md), [SUBTLEX-US on OSF](https://osf.io/djpqz)
- [Wobbrock 2007, Measures of text entry performance](https://faculty.washington.edu/wobbrock/pubs/text-07.pdf), [Soukoreff & MacKenzie CHI 2003](https://www.yorku.ca/mack/chi03.html), [Zhang, Zhai & Wobbrock CHI 2019, throughput](https://faculty.washington.edu/wobbrock/pubs/chi-19.03.pdf), [TextTest++](https://depts.washington.edu/acelab/proj/texttestpp)
- [Majaranta et al. CHI 2009](https://homepages.tuni.fi/oleg.spakov/publications/Majaranta_CHI_09.pdf), [Majaranta et al. UAIS 2006](https://www.yorku.ca/mack/uais2006.html), [Majaranta et al. CHI 2003](https://www.yorku.ca/mack/chi03d.html), [GazeTalk data recording manual](https://www.wiki.cogain.info/images/9/93/Data-recording-in-gazetalk.pdf), [Aoki, Hansen & Itoh 2009](https://orbit.dtu.dk/en/publications/learning-gaze-typing-what-are-the-obstacles-and-what-progress-to-/)
- [Gizatdinova et al. AVI 2012](https://homepages.tuni.fi/oleg.spakov/publications/Gizatdinova_AVI_12.pdf), [Hamid & Kristensson 2024](https://pokristensson.com/pubs/HamidKristenssonETRA2024.pdf), [GazeSpeak CHI 2017](https://microsoft.com/en-us/research/uploads/prod/2017/01/gazespeakUpdated.pdf), [Hands-free VR text entry, arXiv 2010.03247](https://arxiv.org/pdf/2010.03247), [WebEyeTrack, arXiv 2508.19544](https://arxiv.org/pdf/2508.19544), [Sengupta et al., arXiv 1706.02637](https://arxiv.org/pdf/1706.02637)
- [Zhang & MacKenzie HCII 2007](https://www.yorku.ca/mack/hcii2007.html), [Wobbrock, Shinohara & Jansen CHI 2011](https://faculty.washington.edu/wobbrock/pubs/chi-11.01.pdf), [Soukoreff & MacKenzie 1995](https://www.yorku.ca/mack/bit95.html), [Roig-Maimó et al. 2018](https://www.yorku.ca/mack/rcc2018.pdf), [Silfverberg et al. 2000](https://www.yorku.ca/mack/chi00.html)
- NASA-TLX: [form reproduction (msstate)](https://www.cavse.msstate.edu/workshops/resources/Ergonomics/NASA%20TLX.pdf), [Arif lab RTLX form](https://www.asarif.com/notes/scales/NASA-TLX_Questionnaire.pdf), [GMU HRI scale database](https://hriscaledatabase.psychology.gmu.edu/workload/2025/01/14/NASATLX.html), [Wikipedia](https://en.wikipedia.org/wiki/NASA-TLX)
- Packages: [ARTool on CRAN](https://crandb.r-pkg.org/ARTool), [pymer4 on PyPI](https://pypi.org/project/pymer4/), [statsmodels on PyPI](https://pypi.org/project/statsmodels/)