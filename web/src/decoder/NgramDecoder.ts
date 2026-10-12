import type { DecodeRequest, DecodeResult, Decoder, LetterLayout } from '../core/types.ts';
import type { BigramLM } from './ngram.ts';
import { ngramRank, ngramStem } from './ranking.ts';
import type { KeyTrie } from './trie.ts';

/** Candidates returned per decode (ARCHITECTURE §8). */
export const DEFAULT_MAX_CANDIDATES = 20;

export interface NgramDecoderOptions {
  /** Maximum number of candidates returned (default DEFAULT_MAX_CANDIDATES). */
  maxCandidates?: number;
}

/**
 * Baseline decoder: exact-code lexicon matches ranked by the stupid-backoff bigram LM given
 * the last committed word. Synchronous inside; `decode` only wraps `decodeSync`.
 */
export class NgramDecoder implements Decoder {
  readonly kind = 'ngram' as const;
  readonly layout: LetterLayout;
  readonly maxCandidates: number;
  private readonly trie: KeyTrie;
  private readonly lm: BigramLM;

  constructor(layout: LetterLayout, trie: KeyTrie, lm: BigramLM, opts: NgramDecoderOptions = {}) {
    if (trie.layoutId !== layout.id) {
      throw new Error(`trie was built for layout ${trie.layoutId}, not ${layout.id}`);
    }
    this.layout = layout;
    this.trie = trie;
    this.lm = lm;
    this.maxCandidates = opts.maxCandidates ?? DEFAULT_MAX_CANDIDATES;
  }

  async init(): Promise<void> {
    // Nothing to load: the lexicon and trie are built before construction.
  }

  decode(req: DecodeRequest): Promise<DecodeResult> {
    return Promise.resolve(this.decodeSync(req));
  }

  decodeSync(req: DecodeRequest): DecodeResult {
    const t0 = performance.now();
    const prev = this.lm.prevOf(req.context);
    const candidates = ngramRank(this.trie, this.lm, prev, req.keys, this.maxCandidates);
    const stem = ngramStem(this.trie, this.lm, prev, req.keys);
    return { candidates, stem, latencyMs: performance.now() - t0, cached: false, fallback: false };
  }

  prefetch(): void {
    // Decoding is synchronous and cheap; there is nothing to warm.
  }
}
