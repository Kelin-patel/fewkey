import { describe, expect, it } from 'vitest';
import { getLayout } from '../keyboard/layouts.ts';
import { FAKE_WORDS, createFakeDecoder } from './fakeDecoder.ts';

const T9 = getLayout('t9-8');
const code = (w: string) => [...w].map((ch) => T9.groups.findIndex((g) => g.includes(ch)));

describe('createFakeDecoder', () => {
  const decoder = createFakeDecoder(T9, { latencyMs: 0 });

  it('has a de-duplicated word list of a few hundred words', () => {
    expect(new Set(FAKE_WORDS).size).toBe(FAKE_WORDS.length);
    expect(FAKE_WORDS.length).toBeGreaterThan(300);
    expect(FAKE_WORDS.every((w) => /^[a-z]+$/.test(w))).toBe(true);
  });

  it('returns exact-length matches, most frequent first', async () => {
    const r = await decoder.decode({ context: [], keys: code('he') });
    const words = r.candidates.map((c) => c.word);
    expect(words).toContain('he');
    expect(words).toContain('if');
    expect(words.indexOf('he')).toBeLessThan(words.indexOf('if'));
    expect(words.every((w) => w.length === 2)).toBe(true);
    const scores = r.candidates.map((c) => c.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
  });

  it('gives a stem for a prefix and null for an impossible code', async () => {
    const prefix = await decoder.decode({ context: [], keys: code('hel') });
    expect(prefix.candidates).toEqual([]);
    expect(prefix.stem).toHaveLength(3);
    const none = await decoder.decode({ context: [], keys: [0, 0, 0, 0, 0, 0, 0, 0] });
    expect(none).toMatchObject({ candidates: [], stem: null, fallback: false });
  });

  it('resolves asynchronously and reports its latency', async () => {
    const slow = createFakeDecoder(T9, { latencyMs: 20 });
    let resolved = false;
    const p = slow.decode({ context: [], keys: [2] }).then((r) => {
      resolved = true;
      return r;
    });
    await Promise.resolve();
    expect(resolved).toBe(false);
    expect((await p).latencyMs).toBeGreaterThanOrEqual(15);
  });
});
