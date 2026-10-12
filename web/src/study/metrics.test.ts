import { describe, expect, it } from 'vitest';
import {
  editDistance,
  kspc,
  mean,
  msdErrorRate,
  normalizeText,
  percentile,
  sd,
  splitWords,
  wordErrorRate,
  wordsPerMinute,
} from './metrics.ts';

// Worked examples from Wobbrock (2007), "Measures of text entry performance", and
// MacKenzie (2002b), as checked in docs/research/methodology-data.md §3.
describe('editDistance (MSD)', () => {
  it("reproduces Wobbrock's examples", () => {
    expect(editDistance('quickly', 'qucehkly')).toBe(3);
    expect(editDistance('the quick brown fox', 'tha quck browzn fox')).toBe(3);
  });

  it('handles empty strings, symmetry and word sequences', () => {
    expect(editDistance('', '')).toBe(0);
    expect(editDistance('', 'abc')).toBe(3);
    expect(editDistance('abc', '')).toBe(3);
    expect(editDistance('kitten', 'sitting')).toBe(3);
    expect(editDistance('sitting', 'kitten')).toBe(3);
    expect(editDistance(['a', 'b', 'c'], ['a', 'c'])).toBe(1);
  });
});

describe('wordsPerMinute', () => {
  it('gives 25.2 WPM for 43 characters in 20 s', () => {
    expect(wordsPerMinute('the quick brown fox jumps over the lazy dog', 20)).toBeCloseTo(25.2);
  });

  it('uses (|T| − 1) and the normalised transcription', () => {
    expect(wordsPerMinute('  ab   c ', 1)).toBeCloseTo((4 - 1) * 12); // "ab c"
  });

  it('is 0 for degenerate input', () => {
    expect(wordsPerMinute('a', 10)).toBe(0);
    expect(wordsPerMinute('', 10)).toBe(0);
    expect(wordsPerMinute('hello', 0)).toBe(0);
  });
});

describe('msdErrorRate', () => {
  it('is MSD / max(|P|, |T|) in percent', () => {
    expect(msdErrorRate('quickly', 'qucehkly')).toBeCloseTo(37.5);
    expect(msdErrorRate('the cat', 'the cat')).toBe(0);
    expect(msdErrorRate('abc', '')).toBe(100);
    expect(msdErrorRate('', '')).toBe(0);
  });
});

describe('wordErrorRate', () => {
  it('is word-level edit distance over reference words, in percent', () => {
    expect(wordErrorRate('the quick brown fox', 'the quick brawn fox')).toBe(25);
    expect(wordErrorRate('the quick brown fox', 'the quick brown fox')).toBe(0);
    expect(wordErrorRate('the quick brown fox', 'quick brown fox')).toBe(25); // deletion
  });

  it('can exceed 100% with insertions', () => {
    expect(wordErrorRate('a b', 'x y z w')).toBe(200);
  });

  it('handles empty references', () => {
    expect(wordErrorRate('', '')).toBe(0);
    expect(wordErrorRate('', 'x')).toBe(100);
  });
});

describe('text normalisation, KSPC and statistics', () => {
  it('normalises case and whitespace', () => {
    expect(normalizeText('  The  Quick\tFox \n')).toBe('the quick fox');
    expect(splitWords('  a  b ')).toEqual(['a', 'b']);
    expect(splitWords('   ')).toEqual([]);
  });

  it('computes KSPC as selections per transcribed character', () => {
    expect(kspc(9, 'the cat')).toBeCloseTo(9 / 7);
    expect(kspc(5, '')).toBe(0);
  });

  it('computes mean and sample SD', () => {
    expect(mean([2, 4, 4, 4, 5, 5, 7, 9])).toBe(5);
    expect(sd([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(Math.sqrt(32 / 7));
    expect(mean([])).toBeNaN();
    expect(sd([1])).toBeNaN();
  });

  it('computes percentiles like numpy.percentile (linear)', () => {
    expect(percentile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(percentile([50, 15, 40, 20, 35], 0.4)).toBeCloseTo(29); // numpy: 29.0
    expect(percentile([10, 20, 30, 40, 100], 0.95)).toBeCloseTo(88);
    expect(percentile([7], 0.95)).toBe(7);
    expect(percentile([3, 1, 2], 0)).toBe(1);
    expect(percentile([3, 1, 2], 1)).toBe(3);
    expect(percentile([], 0.5)).toBeNaN();
  });
});
