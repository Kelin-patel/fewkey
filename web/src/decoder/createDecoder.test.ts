import { describe, expect, it } from 'vitest';
import { createDecoder, getBigramLM, getTrie } from './createDecoder.ts';
import { Lexicon } from './lexicon.ts';
import { LLMDecoder } from './LLMDecoder.ts';
import { NgramDecoder } from './NgramDecoder.ts';
import type { Scorer } from './scorerClient.ts';
import { ACD3, makeLexiconJSON } from './fixtures.ts';

const ACD5 = { id: 'acd-5', name: 'ACD 5', groups: ['abcd', 'efghij', 'klmno', 'pqrs', 'tuvwxyz'] };

describe('createDecoder', () => {
  it('memoises one trie per layout and lexicon', () => {
    const lex = Lexicon.fromJSON(makeLexiconJSON());
    const t3 = getTrie(ACD3, lex);
    expect(getTrie({ ...ACD3 }, lex)).toBe(t3);
    expect(getTrie(ACD5, lex)).not.toBe(t3);
    expect(getTrie(ACD5, lex).k).toBe(5);
    // Same id, different grouping: never shares the trie.
    expect(getTrie({ ...ACD3, groups: ['abcdefghi', 'jklmnopq', 'rstuvwxyz'] }, lex)).not.toBe(t3);
    // Another lexicon gets its own tries.
    expect(getTrie(ACD3, Lexicon.fromJSON(makeLexiconJSON()))).not.toBe(t3);
    expect(getBigramLM(lex)).toBe(getBigramLM(lex));
  });

  it('builds both decoder kinds over the shared trie', async () => {
    const lex = Lexicon.fromJSON(makeLexiconJSON());
    const ngram = createDecoder('ngram', ACD3, lex, { maxCandidates: 2 });
    expect(ngram).toBeInstanceOf(NgramDecoder);
    expect(ngram.kind).toBe('ngram');
    expect(ngram.maxCandidates).toBe(2);

    const scorer: Scorer = { score: async (_ctx, words) => words.map((w) => (w === 'if' ? 0 : -1)) };
    const llm = createDecoder('llm', ACD3, lex, { scorer, poolSize: 50 });
    expect(llm).toBeInstanceOf(LLMDecoder);
    expect(llm.poolSize).toBe(50);
    const res = await llm.decode({ context: [], keys: [1, 0] });
    expect(res.candidates[0].word).toBe('if');
    expect(res.stem).toBe((await ngram.decode({ context: [], keys: [1, 0] })).stem);
  });

  it('gives the LLM decoder an HTTP ScorerClient by default, falling back when unreachable', async () => {
    const lex = Lexicon.fromJSON(makeLexiconJSON());
    // Port 9 (discard) on loopback: the connection is refused immediately.
    const llm = createDecoder('llm', ACD3, lex, { scorerBaseUrl: 'http://127.0.0.1:9' });
    const res = await llm.decode({ context: [], keys: [1, 0] });
    expect(res.fallback).toBe(true);
    expect(llm.stats().lastError).not.toBeNull();
  });

  it('rejects an unknown kind', () => {
    const lex = Lexicon.fromJSON(makeLexiconJSON());
    expect(() => createDecoder('gpt' as never, ACD3, lex)).toThrow(/unknown decoder kind/);
  });
});
