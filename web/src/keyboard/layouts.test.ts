import { describe, expect, it } from 'vitest';
import { KEY_COUNTS } from '../core/types.ts';
import { DEFAULT_LAYOUT, LAYOUTS, getLayout, keyCountOf, layoutsForKeyCount } from './layouts.ts';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz';

describe('layouts', () => {
  it('has exactly the ids and groups of ARCHITECTURE §3', () => {
    const groups = Object.fromEntries(Object.values(LAYOUTS).map((l) => [l.id, l.groups.join(' ')]));
    expect(groups).toEqual({
      'acd-3': 'abcdefg hijklmno pqrstuvwxyz',
      'acd-5': 'abcd efghij klmno pqrs tuvwxyz',
      'acd-8': 'abcd efg hijkl mn o pqrs tuv wxyz',
      't9-8': 'abc def ghi jkl mno pqrs tuv wxyz',
      'even-3': 'abcdefghi jklmnopq rstuvwxyz',
      'even-5': 'abcde fghij klmnop qrstu vwxyz',
    });
  });

  it.each(Object.values(LAYOUTS))('$id covers a–z exactly once, in alphabetical order', (layout) => {
    expect(layout.groups.join('')).toBe(ALPHABET);
    expect(layout.groups.every((g) => g.length > 0)).toBe(true);
    expect(LAYOUTS[layout.id]).toBe(layout);
    expect(layout.name.length).toBeGreaterThan(0);
  });

  it('defaults are the ACD layouts with the right key count', () => {
    expect(DEFAULT_LAYOUT).toEqual({ 3: 'acd-3', 5: 'acd-5', 8: 'acd-8' });
    for (const k of KEY_COUNTS) expect(keyCountOf(getLayout(DEFAULT_LAYOUT[k]))).toBe(k);
  });

  it('getLayout throws for unknown ids', () => {
    expect(() => getLayout('qwerty')).toThrow(/unknown letter layout/);
  });

  it('layoutsForKeyCount lists the default first', () => {
    expect(layoutsForKeyCount(3).map((l) => l.id)).toEqual(['acd-3', 'even-3']);
    expect(layoutsForKeyCount(5).map((l) => l.id)).toEqual(['acd-5', 'even-5']);
    expect(layoutsForKeyCount(8).map((l) => l.id)).toEqual(['acd-8', 't9-8']);
  });

  it('layouts are immutable', () => {
    const l = getLayout('acd-3');
    expect(Object.isFrozen(l)).toBe(true);
    expect(Object.isFrozen(l.groups)).toBe(true);
  });
});
