import { describe, expect, it } from 'vitest';
import { Lexicon, START } from './lexicon.ts';
import { BigramLM, STUPID_BACKOFF_ALPHA, UNKNOWN_PREV } from './ngram.ts';
import { makeLexiconJSON, TINY_START_TOTAL, TINY_TOTAL } from './fixtures.ts';

const lex = Lexicon.fromJSON(makeLexiconJSON());
const lm = new BigramLM(lex);
const i = (w: string) => lex.index(w);

describe('BigramLM (stupid backoff)', () => {
  it('uses alpha = 0.4 by default (Brants et al. 2007)', () => {
    expect(STUPID_BACKOFF_ALPHA).toBe(0.4);
    expect(lm.alpha).toBe(0.4);
  });

  it('scores a seen bigram as ln(c(p,w) / c(p))', () => {
    expect(lm.logScore(i('if'), i('he'))).toBeCloseTo(Math.log(30 / 120), 12);
    expect(lm.logScore(i('the'), i('good'))).toBeCloseTo(Math.log(40 / 1000), 12);
  });

  it('uses c(<s>) = startTotal at the start of a sentence', () => {
    expect(lm.logScore(START, i('he'))).toBeCloseTo(Math.log(10 / TINY_START_TOTAL), 12);
    expect(lm.logScore(START, i('the'))).toBeCloseTo(Math.log(20 / TINY_START_TOTAL), 12);
  });

  it('backs off to ln(alpha · c(w) / N) for an unseen bigram', () => {
    expect(lm.logScore(START, i('of'))).toBeCloseTo(Math.log((0.4 * 600) / TINY_TOTAL), 12);
    expect(lm.logScore(i('he'), i('if'))).toBeCloseTo(Math.log((0.4 * 120) / TINY_TOTAL), 12);
    expect(lm.logScore(UNKNOWN_PREV, i('he'))).toBeCloseTo(Math.log((0.4 * 150) / TINY_TOTAL), 12);
  });

  it('honours a custom alpha and rejects invalid ones', () => {
    const lm2 = new BigramLM(lex, 0.1);
    expect(lm2.logScore(START, i('of'))).toBeCloseTo(Math.log((0.1 * 600) / TINY_TOTAL), 12);
    expect(() => new BigramLM(lex, 0)).toThrow();
    expect(() => new BigramLM(lex, 1.5)).toThrow();
  });

  it('maps a context to the previous-word id', () => {
    expect(lm.prevOf([])).toBe(START);
    expect(lm.prevOf(['he', 'is'])).toBe(i('is'));
    expect(lm.prevOf(['the', 'zebra'])).toBe(UNKNOWN_PREV);
  });
});
