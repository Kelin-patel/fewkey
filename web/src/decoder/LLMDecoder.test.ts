import { describe, expect, it } from 'vitest';
import { createKeymap } from './keymap.ts';
import { Lexicon } from './lexicon.ts';
import { LLMDecoder, type LLMDecoderOptions } from './LLMDecoder.ts';
import { BigramLM } from './ngram.ts';
import { NgramDecoder } from './NgramDecoder.ts';
import type { Scorer } from './scorerClient.ts';
import { KeyTrie } from './trie.ts';
import { ACD3, makeLexiconJSON } from './fixtures.ts';

const lex = Lexicon.fromJSON(makeLexiconJSON());
const trie = KeyTrie.build(lex, createKeymap(ACD3));
const lm = new BigramLM(lex);
const ngram = new NgramDecoder(ACD3, trie, lm);

/** A scorer call whose answer the test controls. */
interface Call {
  context: string[];
  candidates: string[];
  resolve: () => void;
  reject: (err: Error) => void;
}

/**
 * Mock LM: logP(word | context) comes from `table`. With `manual`, each call stays pending
 * until the test resolves it; otherwise it resolves immediately.
 */
class MockScorer implements Scorer {
  readonly calls: Call[] = [];
  manual = false;
  failWith: Error | null = null;
  private readonly table: (context: readonly string[], word: string) => number;
  constructor(table: (context: readonly string[], word: string) => number) {
    this.table = table;
  }

  score(context: readonly string[], candidates: readonly string[]): Promise<number[]> {
    return new Promise<number[]>((resolve, reject) => {
      const call: Call = {
        context: [...context],
        candidates: [...candidates],
        resolve: () => resolve(candidates.map((w) => this.table(context, w))),
        reject,
      };
      this.calls.push(call);
      if (this.failWith) reject(this.failWith);
      else if (!this.manual) call.resolve();
    });
  }
}

/** Lets pending promise callbacks (cache bookkeeping) run. */
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

// A context-sensitive mock LM: after "the" it prefers "if", otherwise "of"; "he" is never first.
const table = (context: readonly string[], w: string): number => {
  const prefer = context.at(-1) === 'the' ? 'if' : 'of';
  if (w === prefer) return -1;
  if (w === 'he') return -5;
  return -3 - w.length * 0.01;
};

function setup(opts: LLMDecoderOptions = {}) {
  const scorer = new MockScorer(table);
  const dec = new LLMDecoder(ACD3, trie, lm, scorer, opts);
  return { scorer, dec };
}

describe('LLMDecoder', () => {
  it('ranks the n-gram pool by the LM score', async () => {
    const { scorer, dec } = setup();
    const res = await dec.decode({ context: [], keys: [1, 0] });
    expect(res.candidates.map((c) => c.word)).toEqual(['of', 'if', 'he']);
    expect(res.candidates[0].score).toBe(-1);
    expect(res.fallback).toBe(false);
    expect(res.cached).toBe(false);
    // The pool is sent in n-gram order with the context as plain words.
    expect(scorer.calls).toHaveLength(1);
    expect(scorer.calls[0].context).toEqual([]);
    expect(scorer.calls[0].candidates).toEqual(['he', 'of', 'if']);
  });

  it('computes the stem exactly like NgramDecoder', async () => {
    const { dec } = setup();
    for (const req of [
      { context: [], keys: [0, 1] },
      { context: ['the'], keys: [0, 1] },
      { context: [], keys: [1, 1, 1] },
      { context: [], keys: [2, 2, 2] },
    ]) {
      expect((await dec.decode(req)).stem).toBe(ngram.decodeSync(req).stem);
    }
  });

  it('caps the pool at poolSize and the result at maxCandidates', async () => {
    const { scorer, dec } = setup({ poolSize: 2, maxCandidates: 1 });
    const res = await dec.decode({ context: [], keys: [1, 0] });
    expect(scorer.calls[0].candidates).toEqual(['he', 'of']);
    expect(res.candidates.map((c) => c.word)).toEqual(['of']);
  });

  it('interpolates with the n-gram score when lambda > 0', async () => {
    const { dec } = setup({ lambda: 1 });
    const res = await dec.decode({ context: [], keys: [1, 0] });
    const he = res.candidates.find((c) => c.word === 'he');
    expect(he?.score).toBeCloseTo(-5 + lm.logScore(-1, lex.index('he')), 12);
  });

  it('serves a repeated decode from the cache', async () => {
    const { scorer, dec } = setup();
    await dec.decode({ context: ['and'], keys: [1, 0] });
    const again = await dec.decode({ context: ['and'], keys: [1, 0] });
    expect(again.cached).toBe(true);
    expect(again.candidates.map((c) => c.word)).toEqual(['of', 'if', 'he']);
    expect(scorer.calls).toHaveLength(1);
    expect(dec.stats()).toMatchObject({ decodes: 2, cachedDecodes: 1, requests: 1, fallbacks: 0 });
  });

  it('prefetches the union of all next-key pools in one request', async () => {
    const { scorer, dec } = setup();
    dec.prefetch({ context: [], keys: [1] });
    expect(scorer.calls).toHaveLength(1);
    // Pools of [1,0], [1,1] and [1,2].
    expect([...scorer.calls[0].candidates].sort()).toEqual(['he', 'if', 'in', 'is', 'of']);
    await flush();
    const res = await dec.decode({ context: [], keys: [1, 0] });
    expect(res.cached).toBe(true);
    expect(scorer.calls).toHaveLength(1);
    // A second prefetch with everything cached sends nothing.
    dec.prefetch({ context: [], keys: [1] });
    expect(scorer.calls).toHaveLength(1);
  });

  it('waits for an in-flight prefetch instead of re-requesting its words', async () => {
    const { scorer, dec } = setup();
    scorer.manual = true;
    dec.prefetch({ context: [], keys: [1] });
    const pending = dec.decode({ context: [], keys: [1, 0] });
    expect(scorer.calls).toHaveLength(1);
    scorer.calls[0].resolve();
    const res = await pending;
    expect(res.cached).toBe(false);
    expect(res.fallback).toBe(false);
    expect(res.candidates.map((c) => c.word)).toEqual(['of', 'if', 'he']);
    expect(scorer.calls).toHaveLength(1);
  });

  it('requests only the words that are neither cached nor in flight', async () => {
    const { scorer, dec } = setup();
    await dec.decode({ context: [], keys: [1, 0] }); // he, of, if now cached
    dec.prefetch({ context: [], keys: [1] });
    expect([...scorer.calls[1].candidates].sort()).toEqual(['in', 'is']);
  });

  it('falls back to the n-gram ranking when the scorer fails', async () => {
    const { scorer, dec } = setup();
    scorer.failWith = new Error('server down');
    const res = await dec.decode({ context: [], keys: [1, 0] });
    expect(res.fallback).toBe(true);
    expect(res.candidates).toEqual(ngram.decodeSync({ context: [], keys: [1, 0] }).candidates);
    expect(res.stem).toBe(ngram.decodeSync({ context: [], keys: [1, 0] }).stem);
    expect(dec.stats().fallbacks).toBe(1);
    expect(dec.stats().lastError).toBe('server down');
    // Failures are not cached: the next decode asks again and succeeds.
    scorer.failWith = null;
    const ok = await dec.decode({ context: [], keys: [1, 0] });
    expect(ok.fallback).toBe(false);
    expect(ok.candidates[0].word).toBe('of');
  });

  it('falls back after timeoutMs, and a late answer still fills the cache', async () => {
    const { scorer, dec } = setup({ timeoutMs: 20 });
    scorer.manual = true;
    const t0 = performance.now();
    const res = await dec.decode({ context: [], keys: [1, 0] });
    expect(performance.now() - t0).toBeGreaterThanOrEqual(15);
    expect(res.fallback).toBe(true);
    expect(res.candidates.map((c) => c.word)).toEqual(['he', 'of', 'if']);
    scorer.calls[0].resolve();
    await flush();
    const later = await dec.decode({ context: [], keys: [1, 0] });
    expect(later.cached).toBe(true);
    expect(later.fallback).toBe(false);
    expect(later.candidates[0].word).toBe('of');
  });

  it('keeps scores of different contexts apart, even when answers arrive out of order', async () => {
    const { scorer, dec } = setup();
    scorer.manual = true;
    const a = dec.decode({ context: ['the'], keys: [1, 0] });
    const b = dec.decode({ context: ['and'], keys: [1, 0] });
    expect(scorer.calls.map((c) => c.context)).toEqual([['the'], ['and']]);
    scorer.calls[1].resolve();
    scorer.calls[0].resolve();
    expect((await a).candidates[0].word).toBe('if');
    expect((await b).candidates[0].word).toBe('of');
    // Each context is cached under its own key.
    expect((await dec.decode({ context: ['the'], keys: [1, 0] })).candidates[0].word).toBe('if');
    expect((await dec.decode({ context: ['and'], keys: [1, 0] })).cached).toBe(true);
    expect(scorer.calls).toHaveLength(2);
  });

  it('never throws from prefetch or init, even if the scorer throws synchronously', async () => {
    const throwing: Scorer = {
      score: () => {
        throw new Error('boom');
      },
    };
    const dec = new LLMDecoder(ACD3, trie, lm, throwing, { timeoutMs: 50 });
    expect(() => dec.prefetch({ context: [], keys: [1] })).not.toThrow();
    await expect(dec.init()).resolves.toBeUndefined();
    const res = await dec.decode({ context: [], keys: [1, 0] });
    expect(res.fallback).toBe(true);
    expect(dec.stats().lastError).toBe('boom');
  });

  it('returns an empty, cached result without contacting the scorer for a dead-end code', async () => {
    const { scorer, dec } = setup();
    const res = await dec.decode({ context: [], keys: [2, 2, 2] });
    expect(res).toMatchObject({ candidates: [], stem: null, cached: true, fallback: false });
    expect(scorer.calls).toHaveLength(0);
  });

  it('evicts the oldest scores beyond cacheLimit', async () => {
    const { scorer, dec } = setup({ cacheLimit: 3 });
    await dec.decode({ context: [], keys: [1, 0] }); // he, of, if
    await dec.decode({ context: [], keys: [1, 1] }); // in -> evicts he
    expect(dec.stats().cacheSize).toBe(3);
    const res = await dec.decode({ context: [], keys: [1, 0] });
    expect(res.cached).toBe(false);
    expect(scorer.calls.at(-1)?.candidates).toEqual(['he']);
  });
});
