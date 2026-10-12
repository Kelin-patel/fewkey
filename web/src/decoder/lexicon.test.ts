import { describe, expect, it } from 'vitest';
import { Lexicon, loadLexicon, START } from './lexicon.ts';
import { makeLexiconJSON, TINY_START_TOTAL, TINY_TOTAL } from './fixtures.ts';

describe('Lexicon', () => {
  const lex = Lexicon.fromJSON(makeLexiconJSON());

  it('indexes words in frequency order', () => {
    expect(lex.size).toBe(14);
    expect(lex.word(0)).toBe('the');
    expect(lex.index('the')).toBe(0);
    expect(lex.index('hood')).toBe(13);
    expect(lex.index('zebra')).toBe(-1);
    expect(lex.has('of')).toBe(true);
    expect(lex.count(lex.index('of'))).toBe(600);
    expect(lex.logUnigram(0)).toBeCloseTo(Math.log(1000 / TINY_TOTAL), 12);
  });

  it('looks up bigram counts, including <s>', () => {
    const i = (w: string) => lex.index(w);
    expect(lex.bigramCount(START, i('he'))).toBe(10);
    expect(lex.bigramCount(START, i('the'))).toBe(20);
    expect(lex.bigramCount(START, i('of'))).toBe(0);
    expect(lex.bigramCount(i('if'), i('he'))).toBe(30);
    expect(lex.bigramCount(i('he'), i('if'))).toBe(0);
    expect(lex.bigramCount(i('hood'), i('the'))).toBe(0); // last row, empty
    expect(lex.numBigrams).toBe(5);
  });

  it('uses startTotal as c(<s>) and the unigram count otherwise', () => {
    expect(lex.contextCount(START)).toBe(TINY_START_TOTAL);
    expect(lex.contextCount(lex.index('if'))).toBe(120);
  });

  it('rejects inconsistent files', () => {
    const good = makeLexiconJSON();
    expect(() => Lexicon.fromJSON({ ...good, version: 99 })).toThrow(/version/);
    expect(() => Lexicon.fromJSON({ ...good, size: 3 })).toThrow(/size/);
    expect(() => Lexicon.fromJSON({ ...good, counts: [...good.counts].reverse() })).toThrow(/non-increasing/);
    const unsorted = { ...good, bigrams: { ...good.bigrams, prev: [...good.bigrams.prev].reverse() } };
    expect(() => Lexicon.fromJSON(unsorted)).toThrow(/sorted/);
    const outOfRange = { ...good, bigrams: { prev: [0], next: [99], count: [1] } };
    expect(() => Lexicon.fromJSON(outOfRange)).toThrow(/invalid bigram/);
  });
});

describe('loadLexicon', () => {
  it('fetches and parses the JSON', async () => {
    const json = makeLexiconJSON();
    const fetchImpl = (async (url: string) => {
      expect(url).toBe('/data/lexicon.json');
      return new Response(JSON.stringify(json), { status: 200 });
    }) as typeof fetch;
    const lex = await loadLexicon(undefined, fetchImpl);
    expect(lex.index('gone')).toBe(12);
  });

  it('reports HTTP errors', async () => {
    const fetchImpl = (async () => new Response('nope', { status: 404 })) as typeof fetch;
    await expect(loadLexicon('/x.json', fetchImpl)).rejects.toThrow(/404/);
  });
});
