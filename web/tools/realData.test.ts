/**
 * Sanity checks on the generated web/public/data files (run `npm run data` first; the suite
 * is skipped when they are missing).
 */
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createDecoder } from '../src/decoder/createDecoder.ts';
import { createKeymap } from '../src/decoder/keymap.ts';
import { getLayout } from '../src/keyboard/layouts.ts';
import { LEXICON_PATH, PHRASES_PATH, readLexicon, readPhrases } from './lib/io.ts';

const built = existsSync(LEXICON_PATH) && existsSync(PHRASES_PATH);

describe.skipIf(!built)('generated data', () => {
  const lex = built ? readLexicon() : null!;
  const phrases = built ? readPhrases() : null!;
  const acd3 = getLayout('acd-3');

  it('has the 50k-word lexicon with only a and i as one-letter words', () => {
    expect(lex.size).toBe(50_000);
    expect(lex.word(0)).toBe('the');
    const singles = Array.from({ length: lex.size }, (_, i) => lex.word(i)).filter((w) => w.length === 1);
    expect(singles.sort()).toEqual(['a', 'i']);
    expect(lex.has('cannot')).toBe(true);
    expect(lex.numBigrams).toBeGreaterThan(200_000);
  });

  it('covers every eligible phrase word, and none of the excluded ones', () => {
    expect(phrases.all).toHaveLength(500);
    expect(phrases.eligible.length + phrases.excluded.length).toBe(500);
    for (const p of phrases.eligible) for (const w of p.split(' ')) expect(lex.has(w)).toBe(true);
    for (const e of phrases.excluded) {
      expect(e.oov.length).toBeGreaterThan(0);
      for (const w of e.oov) expect(lex.has(w)).toBe(false);
    }
  });

  it('decodes the code of "the" as "the" with ACD-3 at the start of a sentence', async () => {
    const dec = createDecoder('ngram', acd3, lex);
    const keys = createKeymap(acd3).code('the');
    const res = await dec.decode({ context: [], keys });
    expect(res.candidates[0].word).toBe('the');
    expect(res.candidates.length).toBeGreaterThan(1);
    expect((await dec.decode({ context: ['of'], keys })).candidates[0].word).toBe('the');
    expect((await dec.decode({ context: [], keys: keys.slice(0, 2) })).stem).toBe('th');
  });
});
