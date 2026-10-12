/**
 * Small hand-checkable lexicon shared by the decoder unit tests (not used by the app).
 *
 * Codes under ACD-3 (a–g = 0, h–o = 1, p–z = 2):
 *   [1,0]     of 600, he 150, if 120        [1,1,1,0] home 80, hood 60
 *   [0,1,1,0] good 90, gone 70              [0,1]     go 100
 *   [2,1,0]   the 1000                      [0,1,0]   and 500
 */
import type { LetterLayout } from '../core/types.ts';
import { LEXICON_FORMAT_VERSION, START, type LexiconJSON } from './lexicon.ts';

export const ACD3: LetterLayout = { id: 'acd-3', name: 'ACD 3', groups: ['abcdefg', 'hijklmno', 'pqrstuvwxyz'] };

export const TINY_UNIGRAMS: [string, number][] = [
  ['the', 1000],
  ['of', 600],
  ['and', 500],
  ['to', 400],
  ['a', 300],
  ['in', 250],
  ['is', 200],
  ['he', 150],
  ['if', 120],
  ['go', 100],
  ['good', 90],
  ['home', 80],
  ['gone', 70],
  ['hood', 60],
];

/** (prev, next, count); prev '<s>' is the sentence start. */
export const TINY_BIGRAMS: [string, string, number][] = [
  ['<s>', 'he', 10],
  ['<s>', 'the', 20],
  ['if', 'he', 30],
  ['the', 'good', 40],
  ['he', 'is', 50],
];

export const TINY_TOTAL = 10_000;
export const TINY_START_TOTAL = 50;

/** Builds a valid LexiconJSON (bigrams sorted by (prev, next)) from word/count tables. */
export function makeLexiconJSON(
  unigrams: [string, number][] = TINY_UNIGRAMS,
  bigrams: [string, string, number][] = TINY_BIGRAMS,
  total: number = TINY_TOTAL,
  startTotal: number = TINY_START_TOTAL,
): LexiconJSON {
  const index = new Map(unigrams.map(([w], i) => [w, i]));
  const id = (w: string): number => {
    const i = w === '<s>' ? START : index.get(w);
    if (i === undefined) throw new Error(`fixture bigram word '${w}' is not a unigram`);
    return i;
  };
  const triples = bigrams.map(([p, w, c]) => [id(p), id(w), c]).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  return {
    version: LEXICON_FORMAT_VERSION,
    size: unigrams.length,
    total,
    startTotal,
    words: unigrams.map(([w]) => w),
    counts: unigrams.map(([, c]) => c),
    bigrams: {
      prev: triples.map((t) => t[0]),
      next: triples.map((t) => t[1]),
      count: triples.map((t) => t[2]),
    },
  };
}
