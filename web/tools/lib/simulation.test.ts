import { describe, expect, it } from 'vitest';
import { createDecoder } from '../../src/decoder/createDecoder.ts';
import { createKeymap } from '../../src/decoder/keymap.ts';
import { Lexicon } from '../../src/decoder/lexicon.ts';
import { ACD3, makeLexiconJSON } from '../../src/decoder/fixtures.ts';
import { mapPool, replayPhrase, softmaxStats, summarize } from './simulation.ts';

const lex = Lexicon.fromJSON(makeLexiconJSON());
const km = createKeymap(ACD3);
const dec = createDecoder('ngram', ACD3, lex);

describe('softmaxStats', () => {
  it('computes entropy and surprisal in bits', () => {
    expect(softmaxStats([0, 0], 0)).toEqual({ entropyBits: 1, surprisalBits: 1 });
    expect(softmaxStats([7], 0)).toEqual({ entropyBits: 0, surprisalBits: 0 });
    const s = softmaxStats([Math.log(3), 0], 1);
    expect(s.entropyBits).toBeCloseTo(-(0.75 * Math.log2(0.75) + 0.25 * Math.log2(0.25)), 12);
    expect(s.surprisalBits).toBeCloseTo(2, 12);
    expect(softmaxStats([0, 0], -1).surprisalBits).toBe(Infinity);
    expect(softmaxStats([], -1)).toEqual({ entropyBits: 0, surprisalBits: Infinity });
  });

  it('is invariant to a constant shift of the scores', () => {
    const a = softmaxStats([-1000, -1001, -1003], 2);
    const b = softmaxStats([0, -1, -3], 2);
    expect(a.entropyBits).toBeCloseTo(b.entropyBits, 9);
    expect(a.surprisalBits).toBeCloseTo(b.surprisalBits, 9);
  });
});

describe('mapPool', () => {
  it('keeps input order and bounds concurrency', async () => {
    let active = 0;
    let peak = 0;
    const out = await mapPool([5, 1, 4, 2, 3], 2, async (x, i) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, x));
      active--;
      return x * 10 + i;
    });
    expect(out).toEqual([50, 11, 42, 23, 34]);
    expect(peak).toBe(2);
  });
});

describe('replayPhrase and summarize', () => {
  // "if he": "if" ranks 3rd at <s> (he, of, if). With the oracle history, c(if, he) makes "he"
  // first; with the decoded history the context is "he", after which "of" outranks "he".
  const words = ['if', 'he'];

  it('replays with oracle and decoded history', async () => {
    const oracle = await replayPhrase(dec, km, words, 7, 'oracle');
    expect(oracle.outcomes.map((o) => [o.phraseIndex, o.wordIndex, o.rank, o.top])).toEqual([
      [7, 0, 2, 'he'],
      [7, 1, 0, 'he'],
    ]);
    expect(oracle.transcript).toEqual(['he', 'he']);
    expect(oracle.outcomes[0].nCandidates).toBe(3);

    const decoded = await replayPhrase(dec, km, words, 7, 'decoded');
    expect(decoded.outcomes.map((o) => [o.rank, o.top])).toEqual([
      [2, 'he'],
      [1, 'of'],
    ]);
    expect(decoded.transcript).toEqual(['he', 'of']);
  });

  it('aggregates rank statistics and both WERs', async () => {
    const oracle = [await replayPhrase(dec, km, words, 0, 'oracle')];
    const decoded = [await replayPhrase(dec, km, words, 0, 'decoded')];
    const s = summarize([words], oracle, decoded);
    expect(s).toMatchObject({ phrases: 1, words: 2, misses: 0, top1: 0.5, top3: 1, meanRank: 1, phraseAcc: 0 });
    expect(s.mrr).toBeCloseTo((1 / 3 + 1) / 2, 12);
    expect(s.werOraclePct).toBe(50);
    expect(s.werDecodedPct).toBe(100);
    expect(s.fallbacks).toBe(0);
  });
});
