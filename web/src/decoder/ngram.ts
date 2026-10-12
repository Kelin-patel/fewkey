import { START, type Lexicon } from './lexicon.ts';

/**
 * Backoff factor of "stupid backoff" (Brants, Popat, Xu, Och & Dean 2007, "Large language
 * models in machine translation", EMNLP-CoNLL), the value used in the paper.
 */
export const STUPID_BACKOFF_ALPHA = 0.4;

/**
 * Previous-word id for a history word that is not in the lexicon. No bigram can exist for it,
 * so every candidate backs off to its unigram score.
 */
export const UNKNOWN_PREV = -2;

/**
 * Bigram language model with stupid backoff:
 *
 *   S(w | p) = c(p, w) / c(p)     if c(p, w) > 0
 *            = α · c(w) / N       otherwise
 *
 * with p = <s> at the start of a sentence, c(<s>) = the summed start-bigram counts and
 * N = the corpus token total (see LexiconJSON). Scores are returned as natural logs. Stupid
 * backoff scores are not normalised probabilities; they are only compared with each other.
 */
export class BigramLM {
  readonly lexicon: Lexicon;
  readonly alpha: number;
  private readonly logAlphaOverN: number;

  constructor(lexicon: Lexicon, alpha: number = STUPID_BACKOFF_ALPHA) {
    if (!(alpha > 0 && alpha <= 1)) throw new Error(`backoff alpha must be in (0, 1], got ${alpha}`);
    this.lexicon = lexicon;
    this.alpha = alpha;
    this.logAlphaOverN = Math.log(alpha / lexicon.total);
  }

  /**
   * Previous-word id for the next word after `context` (committed words, lowercase):
   * START for an empty context, the lexicon index of the last word, or UNKNOWN_PREV.
   */
  prevOf(context: readonly string[]): number {
    if (context.length === 0) return START;
    const i = this.lexicon.index(context[context.length - 1]);
    return i < 0 ? UNKNOWN_PREV : i;
  }

  /** ln S(w | prev) for lexicon index `w`; `prev` comes from `prevOf` (or START / an index). */
  logScore(prev: number, w: number): number {
    if (prev !== UNKNOWN_PREV) {
      const pair = this.lexicon.bigramCount(prev, w);
      if (pair > 0) return Math.log(pair / this.lexicon.contextCount(prev));
    }
    return this.logAlphaOverN + Math.log(this.lexicon.count(w));
  }
}
