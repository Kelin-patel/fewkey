import type { Candidate, DecodeRequest, DecodeResult, Decoder, LetterLayout } from '../core/types.ts';
import { DEFAULT_MAX_CANDIDATES } from './NgramDecoder.ts';
import type { BigramLM } from './ngram.ts';
import { ngramRank, ngramStem } from './ranking.ts';
import { ScorerError, type Scorer } from './scorerClient.ts';
import type { KeyTrie } from './trie.ts';

/**
 * Exact matches rescored per decode (ARCHITECTURE §8). In the local pilot
 * (docs/research/llm-decoding.md §2), 1.2% of target words fell outside a cap of 64 and 1.0%
 * outside 200, with no top-1 change. With our lexicon and oracle history, every eligible phrase
 * word ranks within the n-gram top 133 for every layout (`misses` = 0 in
 * analysis/out/offline_sim.csv; the worst rank is 132, 0-based, for ACD-3).
 */
export const DEFAULT_POOL_SIZE = 200;
/** A decode that waits longer than this for the server falls back to n-gram ranking (§8). */
export const DEFAULT_LLM_TIMEOUT_MS = 2000;
/** Cached (context, word) scores kept client-side; oldest entries are evicted first. */
export const DEFAULT_CACHE_LIMIT = 200_000;

const SEP = '\u0001';

export interface LLMDecoderOptions {
  /** Candidates returned per decode (default 20, same as NgramDecoder). */
  maxCandidates?: number;
  /** Exact matches, best n-gram first, sent to the LM per decode (default DEFAULT_POOL_SIZE). */
  poolSize?: number;
  /** Decode-level wait limit before falling back (default DEFAULT_LLM_TIMEOUT_MS). */
  timeoutMs?: number;
  /** Interpolation weight: score = logP_LM + lambda · ngramLogScore (default 0, LM only). */
  lambda?: number;
  /** Maximum cached scores (default DEFAULT_CACHE_LIMIT). */
  cacheLimit?: number;
}

export interface LLMDecoderStats {
  /** Scorer batches issued (one per decode miss or prefetch). */
  requests: number;
  /** Words sent to the scorer in total. */
  wordsRequested: number;
  decodes: number;
  /** Decodes answered without waiting on the scorer. */
  cachedDecodes: number;
  fallbacks: number;
  cacheSize: number;
  inflight: number;
  /** Message of the most recent scorer failure, or null. */
  lastError: string | null;
}

/** Cache-key prefix for a committed context (words are a–z, so ' ' is unambiguous). */
function contextKey(context: readonly string[]): string {
  return context.join(' ') + SEP;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Resolves like `p`, or rejects with a ScorerError('timeout') after `ms`. */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new ScorerError('timeout', `LLM scores not available within ${ms} ms`)),
      ms,
    );
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * LLM decoder: the same exact-match candidates as NgramDecoder, rescored by the server LM
 * (logP of the word plus a word boundary given the committed words; ARCHITECTURE §8–9).
 *
 *  - Pool: the top `poolSize` exact matches by n-gram score.
 *  - Cache: (context, word) -> logprob, so a word is scored at most once per context.
 *  - In-flight de-duplication: a decode needing words that a prefetch is already fetching
 *    waits for that request instead of sending its own.
 *  - Prefetch: the union of the pools of every possible next key, in one scorer request.
 *  - Fallback: on a scorer error, or after `timeoutMs`, the n-gram ranking is returned with
 *    `fallback: true`. A late response still fills the cache for later decodes.
 *  - The stem is the n-gram stem, so display feedback is identical across decoders.
 */
export class LLMDecoder implements Decoder {
  readonly kind = 'llm' as const;
  readonly layout: LetterLayout;
  readonly maxCandidates: number;
  readonly poolSize: number;
  readonly timeoutMs: number;
  readonly lambda: number;
  readonly cacheLimit: number;

  private readonly trie: KeyTrie;
  private readonly lm: BigramLM;
  private readonly scorer: Scorer;
  private readonly cache = new Map<string, number>();
  private readonly inflight = new Map<string, Promise<number>>();
  private readonly counters = {
    requests: 0,
    wordsRequested: 0,
    decodes: 0,
    cachedDecodes: 0,
    fallbacks: 0,
  };
  private lastError: string | null = null;

  constructor(layout: LetterLayout, trie: KeyTrie, lm: BigramLM, scorer: Scorer, opts: LLMDecoderOptions = {}) {
    if (trie.layoutId !== layout.id) {
      throw new Error(`trie was built for layout ${trie.layoutId}, not ${layout.id}`);
    }
    this.layout = layout;
    this.trie = trie;
    this.lm = lm;
    this.scorer = scorer;
    this.maxCandidates = opts.maxCandidates ?? DEFAULT_MAX_CANDIDATES;
    this.poolSize = opts.poolSize ?? DEFAULT_POOL_SIZE;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
    this.lambda = opts.lambda ?? 0;
    this.cacheLimit = opts.cacheLimit ?? DEFAULT_CACHE_LIMIT;
  }

  /**
   * Warms the server and the cache for the first key of a sentence. Never rejects: if the
   * scorer is unreachable, decodes fall back to n-gram ranking (see `stats().lastError`).
   */
  async init(): Promise<void> {
    const req: DecodeRequest = { context: [], keys: [] };
    this.prefetch(req);
    const waits = this.poolUnion(req).map((w) => this.inflight.get(contextKey([]) + w));
    await withTimeout(Promise.all(waits), this.timeoutMs).catch(() => undefined);
  }

  async decode(req: DecodeRequest): Promise<DecodeResult> {
    const t0 = performance.now();
    this.counters.decodes++;
    const prev = this.lm.prevOf(req.context);
    const pool = ngramRank(this.trie, this.lm, prev, req.keys, this.poolSize);
    const stem = ngramStem(this.trie, this.lm, prev, req.keys);
    const ctx = contextKey(req.context);

    const logprobs = new Array<number>(pool.length);
    const waiting: number[] = [];
    const missing: string[] = [];
    pool.forEach((c, i) => {
      const hit = this.cache.get(ctx + c.word);
      if (hit !== undefined) logprobs[i] = hit;
      else {
        waiting.push(i);
        if (!this.inflight.has(ctx + c.word)) missing.push(c.word);
      }
    });
    if (missing.length > 0) this.request(req.context, missing);
    // Every waiting word is now in flight: `request` registers its words synchronously, and
    // entries are only removed in promise callbacks, which cannot run before the next await.
    const waits = waiting.map((i) => this.inflight.get(ctx + pool[i].word)!);

    const cached = waiting.length === 0;
    if (cached) this.counters.cachedDecodes++;
    else {
      try {
        const got = await withTimeout(Promise.all(waits), this.timeoutMs);
        waiting.forEach((i, j) => (logprobs[i] = got[j]));
      } catch (err) {
        this.counters.fallbacks++;
        this.lastError = errorMessage(err);
        return {
          candidates: pool.slice(0, this.maxCandidates),
          stem,
          latencyMs: performance.now() - t0,
          cached: false,
          fallback: true,
        };
      }
    }

    // Array.prototype.sort is stable, so ties keep the n-gram order of the pool.
    const candidates: Candidate[] = pool
      .map((c, i) => ({ word: c.word, score: logprobs[i] + this.lambda * c.score }))
      .sort((a, b) => b.score - a.score)
      .slice(0, this.maxCandidates);
    return { candidates, stem, latencyMs: performance.now() - t0, cached, fallback: false };
  }

  prefetch(req: DecodeRequest): void {
    try {
      const ctx = contextKey(req.context);
      const missing = this.poolUnion(req).filter(
        (w) => !this.cache.has(ctx + w) && !this.inflight.has(ctx + w),
      );
      if (missing.length > 0) this.request(req.context, missing);
    } catch (err) {
      // Prefetch is speculative and must never throw (Decoder contract).
      this.lastError = errorMessage(err);
    }
  }

  stats(): LLMDecoderStats {
    return {
      ...this.counters,
      cacheSize: this.cache.size,
      inflight: this.inflight.size,
      lastError: this.lastError,
    };
  }

  /** Union of the n-gram pools of `keys + [g]` over every key g. */
  private poolUnion(req: DecodeRequest): string[] {
    const prev = this.lm.prevOf(req.context);
    const words = new Set<string>();
    for (let g = 0; g < this.trie.k; g++) {
      for (const c of ngramRank(this.trie, this.lm, prev, [...req.keys, g], this.poolSize)) words.add(c.word);
    }
    return [...words];
  }

  /** Sends one scorer batch for `words` and registers a per-word in-flight promise. */
  private request(context: readonly string[], words: string[]): void {
    const ctx = contextKey(context);
    this.counters.requests++;
    this.counters.wordsRequested += words.length;
    let batch: Promise<number[]>;
    try {
      batch = this.scorer.score([...context], words);
    } catch (err) {
      batch = Promise.reject(err);
    }
    words.forEach((w, i) => {
      const key = ctx + w;
      const p = batch.then((lps) => {
        const v = lps[i];
        if (typeof v !== 'number' || Number.isNaN(v)) {
          throw new ScorerError('protocol', `scorer returned no number for '${w}'`);
        }
        return v;
      });
      this.inflight.set(key, p);
      p.then(
        (v) => {
          this.remember(key, v);
          this.inflight.delete(key);
        },
        (err: unknown) => {
          this.lastError = errorMessage(err);
          this.inflight.delete(key);
        },
      );
    });
  }

  private remember(key: string, value: number): void {
    this.cache.set(key, value);
    if (this.cache.size > this.cacheLimit) {
      // Map iterates in insertion order, so the first key is the oldest entry.
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
  }
}
