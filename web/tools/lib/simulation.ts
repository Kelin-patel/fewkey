/**
 * Oracle-key replay of phrases through a decoder (ARCHITECTURE §11): every word is typed with
 * its correct key code, and we record where the intended word lands in the candidate list.
 *
 *  - Oracle history: the context is the correct previous words (the user fixed every earlier
 *    word with Next), the setting of methodology-data.md §2.3 and llm-decoding.md §2.
 *  - Decoded history: the context is the decoder's own top-1 words (the user never presses
 *    Next), so early errors propagate.
 *
 * Ranks are 0-based, as in CommittedWord.rank: rank = Next presses needed for the word.
 */
import type { Decoder } from '../../src/core/types.ts';
import type { Keymap } from '../../src/decoder/keymap.ts';
import { editDistance } from '../../src/study/metrics.ts';

export type History = 'oracle' | 'decoded';

export interface WordOutcome {
  phraseIndex: number;
  wordIndex: number;
  word: string;
  /** 0-based rank of the intended word among the candidates; -1 when it is not listed. */
  rank: number;
  nCandidates: number;
  /** Entropy (bits) of softmax(candidate scores): how spread the decoder's belief is. */
  entropyBits: number;
  /** −log2 of the intended word's softmax probability; Infinity when it is not listed. */
  surprisalBits: number;
  /** The top-1 candidate (what Accept would commit), or null when there are none. */
  top: string | null;
  latencyMs: number;
  fallback: boolean;
}

export interface PhraseReplay {
  outcomes: WordOutcome[];
  /** Top-1 commit transcript (an empty candidate list commits nothing). */
  transcript: string[];
}

/** Entropy of softmax(scores) and the surprisal of entry `target` (-1: none), in bits. */
export function softmaxStats(scores: readonly number[], target: number): { entropyBits: number; surprisalBits: number } {
  if (scores.length === 0) return { entropyBits: 0, surprisalBits: Infinity };
  const max = Math.max(...scores);
  const logZ = Math.log(scores.reduce((s, x) => s + Math.exp(x - max), 0));
  let h = 0;
  for (const x of scores) {
    const lp = x - max - logZ;
    h -= Math.exp(lp) * lp;
  }
  const surprisal = target < 0 ? Infinity : (max + logZ - scores[target]) / Math.LN2;
  return { entropyBits: h / Math.LN2, surprisalBits: surprisal };
}

/** Replays one phrase (`words`, all in the lexicon) word by word through `decoder`. */
export async function replayPhrase(
  decoder: Decoder,
  keymap: Keymap,
  words: readonly string[],
  phraseIndex: number,
  history: History,
): Promise<PhraseReplay> {
  const outcomes: WordOutcome[] = [];
  const transcript: string[] = [];
  for (let wordIndex = 0; wordIndex < words.length; wordIndex++) {
    const word = words[wordIndex];
    const context = history === 'oracle' ? words.slice(0, wordIndex) : [...transcript];
    const res = await decoder.decode({ context, keys: keymap.code(word) });
    const rank = res.candidates.findIndex((c) => c.word === word);
    const { entropyBits, surprisalBits } = softmaxStats(
      res.candidates.map((c) => c.score),
      rank,
    );
    const top = res.candidates[0]?.word ?? null;
    if (top !== null) transcript.push(top);
    outcomes.push({
      phraseIndex,
      wordIndex,
      word,
      rank,
      nCandidates: res.candidates.length,
      entropyBits,
      surprisalBits,
      top,
      latencyMs: res.latencyMs,
      fallback: res.fallback,
    });
  }
  return { outcomes, transcript };
}

/** Runs `fn` over `items` with at most `concurrency` calls in flight; keeps input order. */
export async function mapPool<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, worker));
  return out;
}

export interface SimSummary {
  phrases: number;
  words: number;
  /** Words not among the candidates at all (outside the candidate cap). */
  misses: number;
  top1: number;
  top3: number;
  top5: number;
  /** Reachable with the UI's 20-candidate list. */
  top20: number;
  /** Mean reciprocal rank; misses count 0. */
  mrr: number;
  /** Mean 0-based rank of listed words = expected Next presses per word. */
  meanRank: number;
  /** Contextual ambiguity H_ctx: mean surprisal of listed words (keyboard-design.md §4.1). */
  hCtxBits: number;
  meanEntropyBits: number;
  /** Corpus WER (%) of the top-1 transcript: Σ word edit distance / Σ reference words. */
  werOraclePct: number;
  werDecodedPct: number;
  /**
   * Fraction of phrases whose every word ranks first. This is the same under both history
   * modes: if every word is top-1, the decoded context equals the oracle context.
   */
  phraseAcc: number;
  fallbacks: number;
  meanLatencyMs: number;
}

function corpusWerPct(refs: readonly (readonly string[])[], replays: readonly PhraseReplay[]): number {
  let edits = 0;
  let words = 0;
  refs.forEach((ref, i) => {
    edits += editDistance(ref, replays[i].transcript);
    words += ref.length;
  });
  return words === 0 ? 0 : (100 * edits) / words;
}

/** Aggregates oracle-history outcomes plus the WER of both history modes. */
export function summarize(
  refs: readonly (readonly string[])[],
  oracle: readonly PhraseReplay[],
  decoded: readonly PhraseReplay[],
): SimSummary {
  const all = oracle.flatMap((r) => r.outcomes);
  const listed = all.filter((o) => o.rank >= 0);
  const n = all.length;
  const frac = (pred: (o: WordOutcome) => boolean) => (n === 0 ? 0 : all.filter(pred).length / n);
  const avg = (xs: number[]) => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);
  const both = [...all, ...decoded.flatMap((r) => r.outcomes)];
  const exactPhrases = oracle.filter((r) => r.outcomes.every((x) => x.rank === 0)).length;
  return {
    phrases: refs.length,
    words: n,
    misses: n - listed.length,
    top1: frac((x) => x.rank === 0),
    top3: frac((x) => x.rank >= 0 && x.rank < 3),
    top5: frac((x) => x.rank >= 0 && x.rank < 5),
    top20: frac((x) => x.rank >= 0 && x.rank < 20),
    mrr: n === 0 ? 0 : all.reduce((s, x) => s + (x.rank >= 0 ? 1 / (x.rank + 1) : 0), 0) / n,
    meanRank: avg(listed.map((x) => x.rank)),
    hCtxBits: avg(listed.map((x) => x.surprisalBits)),
    meanEntropyBits: avg(all.map((x) => x.entropyBits)),
    werOraclePct: corpusWerPct(refs, oracle),
    werDecodedPct: corpusWerPct(refs, decoded),
    phraseAcc: oracle.length === 0 ? 0 : exactPhrases / oracle.length,
    fallbacks: both.filter((x) => x.fallback).length,
    meanLatencyMs: avg(both.map((x) => x.latencyMs)),
  };
}
