import { describe, expect, it } from 'vitest';
import { createKeymap } from './keymap.ts';
import { Lexicon } from './lexicon.ts';
import { BigramLM } from './ngram.ts';
import { NgramDecoder } from './NgramDecoder.ts';
import { KeyTrie } from './trie.ts';
import { ACD3, makeLexiconJSON } from './fixtures.ts';

const lex = Lexicon.fromJSON(makeLexiconJSON());
const trie = KeyTrie.build(lex, createKeymap(ACD3));
const lm = new BigramLM(lex);
const dec = new NgramDecoder(ACD3, trie, lm);
const ranked = (context: string[], keys: number[]) => dec.decodeSync({ context, keys }).candidates.map((c) => c.word);

describe('NgramDecoder', () => {
  it('ranks exact matches by the bigram score given the previous word', () => {
    // <s> he is a seen start bigram; "of" and "if" back off to their unigrams.
    expect(ranked([], [1, 0])).toEqual(['he', 'of', 'if']);
    // After "if", c(if, he) = 30 makes "he" first again.
    expect(ranked(['if'], [1, 0])).toEqual(['he', 'of', 'if']);
    // No bigram after "and": unigram order.
    expect(ranked(['and'], [1, 0])).toEqual(['of', 'he', 'if']);
    // An out-of-lexicon previous word also falls back to unigram order.
    expect(ranked(['zebra'], [1, 0])).toEqual(['of', 'he', 'if']);
  });

  it('returns natural-log scores, best first', () => {
    const { candidates } = dec.decodeSync({ context: [], keys: [1, 0] });
    expect(candidates[0].score).toBeCloseTo(Math.log(10 / 50), 12);
    for (let j = 1; j < candidates.length; j++) {
      expect(candidates[j].score).toBeLessThanOrEqual(candidates[j - 1].score);
    }
  });

  it('caps the list at maxCandidates', async () => {
    const small = new NgramDecoder(ACD3, trie, lm, { maxCandidates: 2 });
    const res = await small.decode({ context: [], keys: [1, 0] });
    expect(res.candidates.map((c) => c.word)).toEqual(['he', 'of']);
    expect(res.fallback).toBe(false);
    expect(res.cached).toBe(false);
    expect(res.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('derives the stem from the best completion under the same n-gram score', () => {
    // Completions of [0,1]: and, go, good, gone; "and" wins on unigram counts.
    expect(dec.decodeSync({ context: [], keys: [0, 1] }).stem).toBe('an');
    // After "the", the bigram (the, good) beats every unigram backoff.
    expect(dec.decodeSync({ context: ['the'], keys: [0, 1] }).stem).toBe('go');
    expect(dec.decodeSync({ context: ['the'], keys: [0, 1, 1] }).stem).toBe('goo');
  });

  it('has no candidates for a prefix of longer words, and a null stem for a dead end', () => {
    const prefix = dec.decodeSync({ context: [], keys: [1, 1, 1] });
    expect(prefix.candidates).toEqual([]);
    expect(prefix.stem).toBe('hom');
    const dead = dec.decodeSync({ context: [], keys: [2, 2, 2] });
    expect(dead.candidates).toEqual([]);
    expect(dead.stem).toBeNull();
  });

  it('refuses a trie built for a different layout', () => {
    expect(() => new NgramDecoder({ ...ACD3, id: 'other' }, trie, lm)).toThrow(/layout/);
  });
});
