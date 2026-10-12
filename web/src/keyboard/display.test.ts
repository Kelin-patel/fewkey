import { describe, expect, it } from 'vitest';
import type { ComposerState, DecodeResult } from '../core/types.ts';
import {
  GROUP_COLORS,
  MIN_TEXT_PX_AT_1080P,
  controlAvailability,
  currentWordView,
  groupColor,
  groupGlyph,
  groupInkColor,
  keyFontSizes,
  nbestView,
  nextLabel,
  textFontSizes,
} from './display.ts';
import { computeKeyboardGeometry } from './geometry.ts';
import { LAYOUTS, keyCountOf } from './layouts.ts';

function result(words: string[], stem: string | null = words[0] ?? null): DecodeResult {
  return { candidates: words.map((word, i) => ({ word, score: -i })), stem, latencyMs: 1, cached: false, fallback: false };
}

function state(patch: Partial<ComposerState> = {}): ComposerState {
  return { committed: [], keys: [], result: null, sel: 0, pending: false, ...patch };
}

describe('group colours and glyphs', () => {
  it('has 8 distinct Okabe–Ito accents and wraps around', () => {
    expect(new Set(GROUP_COLORS).size).toBe(8);
    expect(groupColor(0)).toBe('#E69F00');
    expect(groupColor(8)).toBe(groupColor(0));
  });

  it('picks the higher-contrast ink for each accent', () => {
    expect(groupInkColor(0)).toBe('#000000'); // orange
    expect(groupInkColor(3)).toBe('#000000'); // yellow
    expect(groupInkColor(4)).toBe('#ffffff'); // blue
  });

  it('abbreviates long groups as ranges', () => {
    expect(groupGlyph('abcdefg')).toBe('a–g');
    expect(groupGlyph('pqrs')).toBe('p–s');
    expect(groupGlyph('mn')).toBe('mn');
    expect(groupGlyph('o')).toBe('o');
  });
});

describe('currentWordView', () => {
  it('covers none / pending / candidate / stem / invalid', () => {
    expect(currentWordView(state())).toEqual({ kind: 'none' });
    expect(currentWordView(state({ keys: [1, 2], pending: true }))).toEqual({ kind: 'pending', groups: [1, 2] });
    expect(currentWordView(state({ keys: [1, 2], result: result(['he', 'if']), sel: 1 }))).toEqual({
      kind: 'candidate',
      text: 'if',
    });
    expect(currentWordView(state({ keys: [1, 2], result: result([], 'he') }))).toEqual({ kind: 'stem', text: 'he' });
    expect(currentWordView(state({ keys: [1, 2], result: result([], null) }))).toEqual({ kind: 'invalid', groups: [1, 2] });
  });
});

describe('nbestView', () => {
  const words = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

  it('shows the first five with "+N" for the rest', () => {
    const v = nbestView(state({ keys: [0], result: result(words), sel: 2 }));
    expect(v.items.map((i) => i.word)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(v.items.find((i) => i.selected)?.word).toBe('c');
    expect(v.before).toBe(0);
    expect(v.after).toBe(3);
  });

  it('slides the window so the selection stays visible', () => {
    const v = nbestView(state({ keys: [0], result: result(words), sel: 6 }));
    expect(v.items.map((i) => i.word)).toEqual(['c', 'd', 'e', 'f', 'g']);
    expect(v.items.at(-1)).toEqual({ word: 'g', index: 6, selected: true });
    expect(v.before).toBe(2);
    expect(v.after).toBe(1);
  });

  it('is empty without keys or candidates', () => {
    expect(nbestView(state())).toEqual({ items: [], before: 0, after: 0 });
    expect(nbestView(state({ keys: [0], result: result([], null) }))).toEqual({ items: [], before: 0, after: 0 });
  });
});

describe('controlAvailability and nextLabel', () => {
  it('dims every editing control on an empty composer', () => {
    expect(controlAvailability(state())).toEqual({ delete: false, accept: false, next: false, done: true });
    expect(nextLabel(state())).toBe('');
  });

  it('delete is available with keys or committed words', () => {
    expect(controlAvailability(state({ committed: [{ word: 'a', keys: [0], rank: 0 }] })).delete).toBe(true);
    expect(controlAvailability(state({ keys: [0], pending: true })).delete).toBe(true);
  });

  it('accept needs a candidate; next needs two', () => {
    expect(controlAvailability(state({ keys: [0], result: result([], null) }))).toMatchObject({ accept: false, next: false });
    expect(controlAvailability(state({ keys: [0], result: result(['a']) }))).toMatchObject({ accept: true, next: false });
    expect(controlAvailability(state({ keys: [0], result: result(['a', 'b']) }))).toMatchObject({ accept: true, next: true });
  });

  it('nextLabel is "sel+1/n"', () => {
    expect(nextLabel(state({ keys: [0], result: result(['a', 'b', 'c']), sel: 1 }))).toBe('2/3');
  });
});

describe('font sizes', () => {
  it.each(Object.values(LAYOUTS))(`$id: every text is ≥ ${MIN_TEXT_PX_AT_1080P} px at 1920×1080`, (layout) => {
    const g = computeKeyboardGeometry({ w: 1920, h: 1080 }, keyCountOf(layout));
    const sizes = [
      ...Object.values(keyFontSizes(g, layout)),
      ...Object.values(textFontSizes(g.textPanel.h, true)),
      ...Object.values(textFontSizes(g.textPanel.h, false)),
    ];
    // Regression: the control sub-label ("1/2", "hold 2×") was 27.6 px and the group chips of an
    // invalid code 26.8 px while a phrase is shown.
    for (const px of sizes) expect(px).toBeGreaterThanOrEqual(MIN_TEXT_PX_AT_1080P);
  });

  it('scale with the viewport', () => {
    const layout = LAYOUTS['acd-5'];
    const big = computeKeyboardGeometry({ w: 1920, h: 1080 }, 5);
    const small = computeKeyboardGeometry({ w: 1280, h: 720 }, 5);
    expect(keyFontSizes(small, layout).letter).toBeLessThan(keyFontSizes(big, layout).letter);
    expect(textFontSizes(small.textPanel.h, true).typed).toBeLessThan(textFontSizes(big.textPanel.h, true).typed);
  });
});
