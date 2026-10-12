import { describe, expect, it } from 'vitest';
import { createKeymap } from '../../src/decoder/keymap.ts';
import { Lexicon } from '../../src/decoder/lexicon.ts';
import { KeyTrie } from '../../src/decoder/trie.ts';
import { ACD3, makeLexiconJSON } from '../../src/decoder/fixtures.ts';
import { codeGroups, lexiconAmbiguity, sameKeyPairs, tokenAmbiguity } from './ambiguityMetrics.ts';

const lex = Lexicon.fromJSON(makeLexiconJSON());
const km = createKeymap(ACD3);
const groups = codeGroups(lex, km, KeyTrie.build(lex, km));
const i = (w: string) => lex.index(w);

describe('codeGroups', () => {
  it('ranks words within their code by frequency', () => {
    expect([groups.rank[i('of')], groups.rank[i('he')], groups.rank[i('if')]]).toEqual([1, 2, 3]);
    expect(groups.groupCount[i('he')]).toBe(600 + 150 + 120);
    expect(groups.groupSize[i('hood')]).toBe(2);
    expect(groups.groupSize[i('the')]).toBe(1);
    expect(groups.codes).toBe(10);
  });
});

describe('ambiguity metrics', () => {
  it('counts same-key letter pairs', () => {
    expect(sameKeyPairs('home', km)).toBe(2);
    expect(sameKeyPairs('the', km)).toBe(0);
    expect(sameKeyPairs('a', km)).toBe(0);
  });

  it('computes token metrics from the definitions', () => {
    const m = tokenAmbiguity(lex, km, groups, ['he', 'of', 'home']);
    expect(m.weight).toBe(3);
    expect(m.da1).toBeCloseTo(2 / 3, 12);
    expect(m.da3).toBe(1);
    expect(m.eRank).toBeCloseTo(4 / 3, 12);
    const h = -(Math.log2(150 / 870) + Math.log2(600 / 870) + Math.log2(80 / 140)) / 3;
    expect(m.hBits).toBeCloseTo(h, 12);
    expect(m.kspc).toBeCloseTo((2 + 2 + (2 + 1) + (4 + 1)) / (3 + 3 + 5), 12);
    expect(m.sameKeyRate).toBeCloseTo(2 / 5, 12);
  });

  it('weights lexicon words by their counts', () => {
    const m = lexiconAmbiguity(lex, km, groups);
    // Rank-2+ words: he 150, if 120, gone 70, hood 60 (total mass 3920).
    expect(m.weight).toBe(3920);
    expect(m.da1).toBeCloseTo((3920 - 150 - 120 - 70 - 60) / 3920, 12);
    expect(m.eRank).toBeCloseTo((3920 + 150 + 2 * 120 + 70 + 60) / 3920, 12);
  });

  it('rejects tokens outside the lexicon', () => {
    expect(() => tokenAmbiguity(lex, km, groups, ['zebra'])).toThrow(/zebra/);
  });
});
