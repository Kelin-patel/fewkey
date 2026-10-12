/**
 * Context-free (unigram) ambiguity of a letter layout, following the definitions in
 * docs/research/keyboard-design.md §4.1 (after Gong & Tarasewich 2005; MacKenzie &
 * Tanaka-Ishii 2007). A word's rank is its 1-based position among the lexicon words sharing
 * its key code, ordered by unigram count, i.e. the order of the decoder's trie lists.
 *
 * With token weights p(w):
 *   DA@k     = Σ p(w) · 1[rank(w) ≤ k]
 *   E[rank]  = Σ p(w) · rank(w)                        (expected Next presses = E[rank] − 1)
 *   H(W|T)   = −Σ p(w) · log2 p(w | code(w)),  p(w|t) = c(w) / Σ_{code(w')=t} c(w')
 *   KSPC     = Σ p(w)(|w| + rank(w)) / Σ p(w)(|w| + 1)  (Next model; Accept plays space)
 *   same-key = Σ p(w)·#{j : g(w_j) = g(w_j+1)} / Σ p(w)(|w| − 1)
 */
import type { Keymap } from '../../src/decoder/keymap.ts';
import type { Lexicon } from '../../src/decoder/lexicon.ts';
import type { KeyTrie } from '../../src/decoder/trie.ts';

export interface AmbiguityMetrics {
  /** Total weight (tokens for a phrase corpus, Σ counts for the lexicon). */
  weight: number;
  da1: number;
  da3: number;
  da5: number;
  /** 1-based expected rank. */
  eRank: number;
  hBits: number;
  kspc: number;
  sameKeyRate: number;
}

/** Per-word rank within its code group and the group's total count, for every lexicon word. */
export interface CodeGroups {
  /** rank[i]: 1-based rank of word i among words with the same code. */
  rank: Int32Array;
  /** groupCount[i]: Σ c(w') over the words w' sharing word i's code. */
  groupCount: Float64Array;
  /** groupSize[i]: number of words sharing word i's code. */
  groupSize: Int32Array;
  /** Number of distinct codes. */
  codes: number;
}

export function codeGroups(lex: Lexicon, keymap: Keymap, trie: KeyTrie): CodeGroups {
  const rank = new Int32Array(lex.size);
  const groupCount = new Float64Array(lex.size);
  const groupSize = new Int32Array(lex.size);
  let codes = 0;
  for (let i = 0; i < lex.size; i++) {
    if (rank[i] !== 0) continue;
    const list = trie.exact(keymap.code(lex.word(i)));
    const total = list.reduce((s, j) => s + lex.count(j), 0);
    list.forEach((j, r) => {
      rank[j] = r + 1;
      groupCount[j] = total;
      groupSize[j] = list.length;
    });
    codes++;
  }
  return { rank, groupCount, groupSize, codes };
}

/** Number of adjacent letter pairs of `word` that are on the same key. */
export function sameKeyPairs(word: string, keymap: Keymap): number {
  const code = keymap.code(word);
  let n = 0;
  for (let j = 1; j < code.length; j++) if (code[j] === code[j - 1]) n++;
  return n;
}

/** Ambiguity metrics for word indices `ids` with weights `weights` (same length). */
export function weightedAmbiguity(
  lex: Lexicon,
  keymap: Keymap,
  groups: CodeGroups,
  ids: ArrayLike<number>,
  weights: ArrayLike<number>,
): AmbiguityMetrics {
  let weight = 0;
  let da1 = 0;
  let da3 = 0;
  let da5 = 0;
  let rankSum = 0;
  let h = 0;
  let kspcNum = 0;
  let kspcDen = 0;
  let same = 0;
  let pairs = 0;
  for (let j = 0; j < ids.length; j++) {
    const i = ids[j];
    const p = weights[j];
    const word = lex.word(i);
    const r = groups.rank[i];
    weight += p;
    if (r <= 1) da1 += p;
    if (r <= 3) da3 += p;
    if (r <= 5) da5 += p;
    rankSum += p * r;
    h -= p * Math.log2(lex.count(i) / groups.groupCount[i]);
    kspcNum += p * (word.length + r);
    kspcDen += p * (word.length + 1);
    same += p * sameKeyPairs(word, keymap);
    pairs += p * (word.length - 1);
  }
  return {
    weight,
    da1: da1 / weight,
    da3: da3 / weight,
    da5: da5 / weight,
    eRank: rankSum / weight,
    hBits: h / weight,
    kspc: kspcNum / kspcDen,
    sameKeyRate: pairs > 0 ? same / pairs : 0,
  };
}

/** Lexicon metrics, each word weighted by its unigram count. */
export function lexiconAmbiguity(lex: Lexicon, keymap: Keymap, groups: CodeGroups): AmbiguityMetrics {
  const ids = Array.from({ length: lex.size }, (_, i) => i);
  return weightedAmbiguity(lex, keymap, groups, ids, ids.map((i) => lex.count(i)));
}

/** Metrics over running-text tokens (e.g. the eligible phrases), each token weighted 1. */
export function tokenAmbiguity(
  lex: Lexicon,
  keymap: Keymap,
  groups: CodeGroups,
  tokens: readonly string[],
): AmbiguityMetrics {
  const ids = tokens.map((w) => {
    const i = lex.index(w);
    if (i < 0) throw new Error(`token '${w}' is not in the lexicon`);
    return i;
  });
  return weightedAmbiguity(lex, keymap, groups, ids, ids.map(() => 1));
}
