/**
 * Pure view-model helpers for KeyboardView and TextPanel (ARCHITECTURE §7 "TextPanel display").
 * Kept free of React so they can be unit-tested in Node.
 */

import type { ComposerState, LetterLayout } from '../core/types.ts';
import type { KeyboardGeometry } from './geometry.ts';

/** Smallest font size allowed at a 1920×1080 viewport (dwell-keyboard build spec; display.test.ts). */
export const MIN_TEXT_PX_AT_1080P = 28;

/**
 * Approximate advance width of a bold upper-case letter plus the label's letter spacing, in em.
 * Used to fit the longest group on one line without measuring the DOM.
 */
const LETTER_ADVANCE_EM = 0.74;

/** Key label font sizes in CSS px, derived from the geometry so they scale with the viewport. */
export interface KeyFontSizes {
  /** Letter labels; shared by all keys of a layout so every key reads alike. */
  letter: number;
  /** Control icon and name. */
  control: number;
  /** Control sub-label (the Next position "2/5", "hold 2×"). */
  controlSub: number;
}

export function keyFontSizes(geometry: KeyboardGeometry, layout: LetterLayout): KeyFontSizes {
  const { letterW, letterH, controlW, controlH } = geometry.summary;
  const longest = Math.max(...layout.groups.map((g) => g.length));
  const letter = Math.max(10, Math.min((letterW * 0.86) / (longest * LETTER_ADVANCE_EM), letterH * 0.34));
  const control = Math.max(10, Math.min(controlH * 0.22, controlW * 0.12));
  return { letter, control, controlSub: control * 0.55 };
}

/** Text-panel font sizes in CSS px. */
export interface TextFontSizes {
  phrase: number;
  typed: number;
  nbest: number;
  /** Group chips shown for a pending or invalid code on the typed line. */
  glyph: number;
}

/**
 * Fractions of the panel height: 3 lines with a phrase (≈33 / 43 / 29 px at 1080p), 2 without
 * (≈59 / 38 px).
 */
export function textFontSizes(panelH: number, hasPhrase: boolean): TextFontSizes {
  const typed = panelH * (hasPhrase ? 0.25 : 0.34);
  return { phrase: panelH * 0.19, typed, nbest: panelH * (hasPhrase ? 0.17 : 0.22), glyph: typed * 0.66 };
}

/**
 * Okabe & Ito (2008) colour-blind-safe palette, one accent per letter group. The palette's eighth
 * colour is black, which is invisible on the dark theme, so a light grey takes its place.
 */
export const GROUP_COLORS: readonly string[] = [
  '#E69F00', // orange
  '#56B4E9', // sky blue
  '#009E73', // bluish green
  '#F0E442', // yellow
  '#0072B2', // blue
  '#D55E00', // vermillion
  '#CC79A7', // reddish purple
  '#BBBBBB', // light grey (stands in for black)
];

export function groupColor(index: number): string {
  return GROUP_COLORS[((index % GROUP_COLORS.length) + GROUP_COLORS.length) % GROUP_COLORS.length];
}

/** WCAG 2 relative luminance of a #rrggbb colour. */
function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** Black or white, whichever has the higher WCAG contrast on the group's accent colour. */
export function groupInkColor(index: number): string {
  const l = luminance(groupColor(index));
  return (l + 0.05) / 0.05 >= 1.05 / (l + 0.05) ? '#000000' : '#ffffff';
}

/** Compact label of a letter group: the letters for ≤ 3 letters, otherwise a range ("a–g"). */
export function groupGlyph(group: string): string {
  return group.length <= 3 ? group : `${group[0]}–${group[group.length - 1]}`;
}

/** How the word being composed is shown on the typed line. */
export type CurrentWordView =
  /** Nothing typed for the current word. */
  | { kind: 'none' }
  /** The highlighted candidate, underlined. */
  | { kind: 'candidate'; text: string }
  /** No exact match yet: the most probable prefix, grey italic. */
  | { kind: 'stem'; text: string }
  /** The code matches no word: a red "?" followed by the typed groups. */
  | { kind: 'invalid'; groups: number[] }
  /** First decode of the word still pending: the typed groups, neutral. */
  | { kind: 'pending'; groups: number[] };

export function currentWordView(state: ComposerState): CurrentWordView {
  const { keys, result, sel } = state;
  if (keys.length === 0) return { kind: 'none' };
  if (!result) return { kind: 'pending', groups: [...keys] };
  const n = result.candidates.length;
  if (n > 0) return { kind: 'candidate', text: result.candidates[Math.min(sel, n - 1)].word };
  if (result.stem !== null) return { kind: 'stem', text: result.stem };
  return { kind: 'invalid', groups: [...keys] };
}

export interface NbestView {
  items: { word: string; index: number; selected: boolean }[];
  /** Candidates hidden before the window (shown as "…"). */
  before: number;
  /** Candidates hidden after the window (shown as "+N"). */
  after: number;
}

/**
 * Up to `max` candidates around the selection: the first `max`, or, once Next has moved past them,
 * a window ending at the selected one.
 */
export function nbestView(state: ComposerState, max = 5): NbestView {
  const candidates = state.keys.length > 0 ? (state.result?.candidates ?? []) : [];
  const n = candidates.length;
  const sel = Math.min(state.sel, Math.max(0, n - 1));
  const start = sel < max ? 0 : sel - max + 1;
  const items = candidates.slice(start, start + max).map((c, i) => ({
    word: c.word,
    index: start + i,
    selected: start + i === sel,
  }));
  return { items, before: start, after: Math.max(0, n - start - items.length) };
}

/** Whether each control would currently do something (controls that would not are dimmed). */
export interface ControlAvailability {
  delete: boolean;
  accept: boolean;
  next: boolean;
  done: boolean;
}

/**
 * Uses the latest applied result, which may lag one key behind while a decode is pending; this
 * avoids flicker, and the composer itself waits for the decode before acting.
 */
export function controlAvailability(state: ComposerState): ControlAvailability {
  const typing = state.keys.length > 0;
  const n = typing ? (state.result?.candidates.length ?? 0) : 0;
  return {
    delete: typing || state.committed.length > 0,
    accept: n > 0,
    next: n > 1,
    done: true,
  };
}

/** Next-key position label "sel+1/n", or '' when there is nothing to cycle. */
export function nextLabel(state: ComposerState): string {
  const n = state.keys.length > 0 ? (state.result?.candidates.length ?? 0) : 0;
  return n > 0 ? `${Math.min(state.sel, n - 1) + 1}/${n}` : '';
}
