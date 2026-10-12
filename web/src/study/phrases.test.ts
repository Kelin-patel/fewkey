import { describe, expect, it } from 'vitest';
import { loadPhrases, parsePhraseSet, participantPhraseOrder } from './phrases.ts';

const SET = {
  all: ['my watch fell in the water', 'prevailing wind from the east', 'a qwzx phrase'],
  eligible: ['my watch fell in the water', 'prevailing wind from the east'],
  excluded: [{ phrase: 'a qwzx phrase', oov: ['qwzx'] }],
};

const response = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('parsePhraseSet', () => {
  it('accepts the generated shape', () => {
    expect(parsePhraseSet(SET)).toEqual(SET);
  });

  it('rejects malformed input with a descriptive error', () => {
    expect(() => parsePhraseSet(null)).toThrow(/not a JSON object/);
    expect(() => parsePhraseSet({ ...SET, all: 'x' })).toThrow(/"all"/);
    expect(() => parsePhraseSet({ ...SET, eligible: [1] })).toThrow(/"eligible"/);
    expect(() => parsePhraseSet({ ...SET, excluded: [{ phrase: 'x' }] })).toThrow(/"excluded"/);
    expect(() => parsePhraseSet({ ...SET, eligible: [] })).toThrow(/no eligible/);
  });
});

describe('loadPhrases', () => {
  it('fetches /data/phrases.json by default', async () => {
    const urls: string[] = [];
    const set = await loadPhrases(undefined, async (url) => {
      urls.push(url);
      return response(SET);
    });
    expect(urls).toEqual(['/data/phrases.json']);
    expect(set.eligible).toHaveLength(2);
  });

  it('reports a missing file', async () => {
    await expect(loadPhrases('/x.json', async () => response({}, 404))).rejects.toThrow(/404/);
  });
});

describe('participantPhraseOrder', () => {
  const eligible = Array.from({ length: 100 }, (_, i) => `phrase ${i}`);

  it('is a permutation of the eligible phrases, fixed per participant', () => {
    const order = participantPhraseOrder(eligible, 4);
    expect([...order].sort()).toEqual([...eligible].sort());
    expect(order).toEqual(participantPhraseOrder(eligible, 4));
    expect(order).not.toEqual(participantPhraseOrder(eligible, 5));
  });

  it('rejects participant numbers that are not positive integers', () => {
    expect(() => participantPhraseOrder(eligible, 0)).toThrow();
    expect(() => participantPhraseOrder(eligible, 1.5)).toThrow();
  });
});
