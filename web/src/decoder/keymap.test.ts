import { describe, expect, it } from 'vitest';
import { createKeymap, keysKey } from './keymap.ts';
import { ACD3 } from './fixtures.ts';

const T9 = { id: 't9-8', name: 'T9', groups: ['abc', 'def', 'ghi', 'jkl', 'mno', 'pqrs', 'tuv', 'wxyz'] };

describe('createKeymap', () => {
  it('maps letters to their group index', () => {
    const km = createKeymap(ACD3);
    expect(km.k).toBe(3);
    expect(km.groupOf('a')).toBe(0);
    expect(km.groupOf('g')).toBe(0);
    expect(km.groupOf('h')).toBe(1);
    expect(km.groupOf('o')).toBe(1);
    expect(km.groupOf('p')).toBe(2);
    expect(km.groupOf('z')).toBe(2);
  });

  it('encodes words as group-index sequences', () => {
    const acd = createKeymap(ACD3);
    expect(acd.code('the')).toEqual([2, 1, 0]);
    expect(acd.code('home')).toEqual([1, 1, 1, 0]);
    expect(acd.code('')).toEqual([]);
    const t9 = createKeymap(T9);
    expect(t9.code('hello')).toEqual([2, 1, 3, 3, 4]);
    expect(t9.code('quiz')).toEqual([5, 6, 2, 7]);
  });

  it('codeKey is the compact string of code() and separates distinct codes', () => {
    const km = createKeymap(ACD3);
    expect(km.codeKey('the')).toBe(keysKey([2, 1, 0]));
    expect(km.codeKey('he')).toBe(km.codeKey('of'));
    expect(km.codeKey('he')).not.toBe(km.codeKey('in'));
    expect(keysKey([])).toBe('');
  });

  it('rejects characters without a key', () => {
    const km = createKeymap(ACD3);
    expect(() => km.code('The')).toThrow(/a–z/);
    expect(() => km.code("don't")).toThrow();
    expect(() => km.groupOf('ab')).toThrow();
  });

  it('rejects layouts that do not cover a–z exactly once', () => {
    expect(() => createKeymap({ id: 'x', name: 'x', groups: ['abc', 'def'] })).toThrow(/not covered/);
    expect(() => createKeymap({ ...ACD3, groups: ['abcdefgh', 'hijklmno', 'pqrstuvwxyz'] })).toThrow(/twice/);
    expect(() => createKeymap({ ...ACD3, groups: ['abcdefg', 'hijklmno', 'pqrstuvwxyz', ''] })).toThrow(/empty/);
    expect(() => createKeymap({ ...ACD3, groups: ['Abcdefg', 'hijklmno', 'pqrstuvwxyz'] })).toThrow();
  });
});
