import { describe, expect, it } from 'vitest';
import { Lexicon, START } from '../../src/decoder/lexicon.ts';
import { buildLexicon, buildPhrases, isLexiconWord, parseCounts } from './buildData.ts';

// Miniature count_1w / count_2w with the quirks of the real files.
const UNIGRAMS = [
  'the\t1000',
  'of\t600',
  'b\t550', // one-letter word other than a/i: dropped
  'can\t400',
  'not\t300',
  'i\t200',
  'a\t100',
  'x1\t90', // not [a-z]+: dropped
  'cannot\t5', // raised to the "can not" bigram count
  'dog\t4', // falls outside the top 7
].join('\n');
const BIGRAMS = [
  '<S> The\t10', // case folded and summed with "<S> the"
  '<S> the\t5',
  '<S> Xyz\t7', // counts towards c(<s>) but is not kept
  'I can\t20',
  'i can\t30',
  'can not\t50',
  'CAN NOT\t10',
  'of the\t8',
  'the dog\t3', // dog is not in the lexicon
].join('\n');

describe('buildLexicon', () => {
  const { lexicon, stats } = buildLexicon(UNIGRAMS, BIGRAMS, 7);

  it('filters and ranks words, applying the cannot fix before the cut', () => {
    expect(lexicon.words).toEqual(['the', 'of', 'can', 'not', 'i', 'a', 'cannot']);
    expect(lexicon.counts).toEqual([1000, 600, 400, 300, 200, 100, 60]);
    expect(stats.cannot).toEqual({ count1w: 5, canNot: 60, count: 60, rank: 7 });
  });

  it('records N over the whole unigram file and c(<s>) over all start bigrams', () => {
    expect(lexicon.total).toBe(1000 + 600 + 550 + 400 + 300 + 200 + 100 + 90 + 5 + 4);
    expect(lexicon.startTotal).toBe(22);
  });

  it('case-folds bigrams, maps <S> to START and keeps in-lexicon pairs sorted', () => {
    expect(lexicon.bigrams).toEqual({
      prev: [START, 1, 2, 4],
      next: [0, 0, 3, 2],
      count: [15, 8, 60, 50],
    });
    expect(stats).toMatchObject({ bigramLines: 9, bigramsFolded: 6, bigramsKept: 4, startBigramsKept: 1 });
  });

  it('produces a file Lexicon.fromJSON accepts', () => {
    const lex = Lexicon.fromJSON(lexicon);
    expect(lex.bigramCount(lex.index('i'), lex.index('can'))).toBe(50);
  });

  it('rejects malformed lines', () => {
    expect(() => parseCounts('the 12', 'f')).toThrow(/f:1/);
    expect(() => parseCounts('the\t-3', 'f')).toThrow();
    expect(() => buildLexicon(UNIGRAMS, 'a b c\t5')).toThrow(/bad bigram key/);
  });
});

describe('isLexiconWord', () => {
  it('keeps a–z words and only the one-letter words a and i', () => {
    expect(['a', 'i', 'an', 'zebra'].map(isLexiconWord)).toEqual([true, true, true, true]);
    expect(['b', 'x', 'Hello', "don't", 'x1', ''].map(isLexiconWord)).toEqual([false, false, false, false, false, false]);
  });
});

describe('buildPhrases', () => {
  it('normalises lines and splits eligible from excluded phrases', () => {
    const text = 'The Cat\r\nof the can\r\n\r\n  a dog dog \r\n';
    const out = buildPhrases(text, new Set(['the', 'of', 'can', 'a']));
    expect(out.all).toEqual(['the cat', 'of the can', 'a dog dog']);
    expect(out.eligible).toEqual(['of the can']);
    expect(out.excluded).toEqual([
      { phrase: 'the cat', oov: ['cat'] },
      { phrase: 'a dog dog', oov: ['dog'] },
    ]);
  });
});
