import type { Candidate } from '../core/types.ts';
import type { BigramLM } from './ngram.ts';
import type { KeyTrie } from './trie.ts';

/**
 * Candidate generation shared by both decoders, so the ranking model is the only difference
 * between the n-gram and LLM conditions (ARCHITECTURE §8).
 */

/**
 * All words whose code is exactly `keys`, scored by the n-gram LM given `prev` and sorted
 * best first (ties: more frequent first), truncated to `limit`.
 */
export function ngramRank(
  trie: KeyTrie,
  lm: BigramLM,
  prev: number,
  keys: readonly number[],
  limit: number,
): Candidate[] {
  const ids = trie.exact(keys);
  const scored = ids.map((i) => ({ i, s: lm.logScore(prev, i) }));
  scored.sort((a, b) => b.s - a.s || a.i - b.i);
  const n = Math.min(limit, scored.length);
  const out = new Array<Candidate>(n);
  for (let j = 0; j < n; j++) out[j] = { word: lm.lexicon.word(scored[j].i), score: scored[j].s };
  return out;
}

/**
 * Display stem: the first keys.length letters of the best of the TOP_PER_NODE most frequent
 * words whose code starts with `keys`, judged by the same n-gram score. Null when no lexicon
 * word has this code prefix.
 */
export function ngramStem(
  trie: KeyTrie,
  lm: BigramLM,
  prev: number,
  keys: readonly number[],
): string | null {
  let best = -1;
  let bestScore = -Infinity;
  for (const i of trie.completions(keys)) {
    const s = lm.logScore(prev, i);
    if (s > bestScore) {
      best = i;
      bestScore = s;
    }
  }
  return best < 0 ? null : lm.lexicon.word(best).slice(0, keys.length);
}
