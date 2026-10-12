/**
 * Letter-group layouts (ARCHITECTURE §3). DOM-free.
 *
 * The defaults are Gong & Tarasewich's (2005) alphabetically constrained designs (ACD), as
 * reproduced in Gong, Tarasewich & MacKenzie (NordiCHI 2008, Table 1): published, alphabetical
 * (learnable) and optimised by the same criterion for every K. Our exhaustive alphabetic search
 * reproduces them within 1 pp of top-1 disambiguation accuracy (docs/research/keyboard-design.md §1).
 */

import type { KeyCount, LetterLayout } from '../core/types.ts';

function layout(id: string, name: string, spec: string): LetterLayout {
  return Object.freeze({ id, name, groups: Object.freeze(spec.split(' ')) as string[] });
}

const ALL: readonly LetterLayout[] = [
  layout('acd-3', 'ACD-3 (Gong & Tarasewich 2005)', 'abcdefg hijklmno pqrstuvwxyz'),
  layout('acd-5', 'ACD-5 (Gong & Tarasewich 2005)', 'abcd efghij klmno pqrs tuvwxyz'),
  layout('acd-8', 'ACD-8 (Gong & Tarasewich 2005)', 'abcd efg hijkl mn o pqrs tuv wxyz'),
  layout('t9-8', 'Phone keypad (T9)', 'abc def ghi jkl mno pqrs tuv wxyz'),
  layout('even-3', 'Even split, 3 keys', 'abcdefghi jklmnopq rstuvwxyz'),
  layout('even-5', 'Even split, 5 keys', 'abcde fghij klmnop qrstu vwxyz'),
];

/** Every layout by id. */
export const LAYOUTS: Readonly<Record<string, LetterLayout>> = Object.freeze(
  Object.fromEntries(ALL.map((l) => [l.id, l])),
);

/** Default layout id per key count (the ACD designs). */
export const DEFAULT_LAYOUT: Readonly<Record<KeyCount, string>> = Object.freeze({ 3: 'acd-3', 5: 'acd-5', 8: 'acd-8' });

/** The layout with this id; throws for an unknown id. */
export function getLayout(id: string): LetterLayout {
  const l = LAYOUTS[id];
  if (!l) throw new Error(`unknown letter layout "${id}" (known: ${Object.keys(LAYOUTS).join(', ')})`);
  return l;
}

/** All layouts with K groups, the default first. */
export function layoutsForKeyCount(k: KeyCount): LetterLayout[] {
  const def = DEFAULT_LAYOUT[k];
  return ALL.filter((l) => l.groups.length === k).sort((a, b) => Number(b.id === def) - Number(a.id === def));
}

/** Number of keys of a layout, as a KeyCount; throws if the layout has an unsupported size. */
export function keyCountOf(layout: LetterLayout): KeyCount {
  const k = layout.groups.length;
  if (k !== 3 && k !== 5 && k !== 8) throw new Error(`layout "${layout.id}" has ${k} groups; expected 3, 5 or 8`);
  return k;
}
