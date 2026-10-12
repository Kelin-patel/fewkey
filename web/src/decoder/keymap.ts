import type { LetterLayout } from '../core/types.ts';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz';
const CODE_A = 97;

/**
 * Letter -> key-group mapping for one layout. A word's key code is the list of group
 * indices of its letters (core/types.ts conventions).
 */
export interface Keymap {
  readonly layout: LetterLayout;
  /** Number of letter keys K. */
  readonly k: number;
  /** Group index (0..K-1) of a single lowercase letter; throws for anything outside a–z. */
  groupOf(letter: string): number;
  /** Key code of a lowercase a–z word; throws on any other character. */
  code(word: string): number[];
  /** Compact string form of `code(word)`, equal to `keysKey(code(word))`. */
  codeKey(word: string): string;
}

/**
 * Compact, collision-free string form of a key sequence (one character per key), for use as
 * a Map key. Valid for up to 26 groups, which covers every layout of the a–z alphabet.
 */
export function keysKey(keys: readonly number[]): string {
  return String.fromCharCode(...keys.map((g) => CODE_A + g));
}

/**
 * Builds the keymap for `layout` after checking that its groups cover a–z exactly once.
 * Throws a descriptive error for a malformed layout.
 */
export function createKeymap(layout: LetterLayout): Keymap {
  const table = new Int8Array(26).fill(-1);
  layout.groups.forEach((group, g) => {
    if (group.length === 0) throw new Error(`layout ${layout.id}: group ${g} is empty`);
    for (const ch of group) {
      const i = ch.charCodeAt(0) - CODE_A;
      if (ch.length !== 1 || i < 0 || i >= 26) {
        throw new Error(`layout ${layout.id}: '${ch}' in group ${g} is not a lowercase a–z letter`);
      }
      if (table[i] !== -1) throw new Error(`layout ${layout.id}: letter '${ch}' appears twice`);
      table[i] = g;
    }
  });
  const missing = [...ALPHABET].filter((_, i) => table[i] === -1);
  if (missing.length > 0) {
    throw new Error(`layout ${layout.id}: letters not covered: ${missing.join('')}`);
  }

  const groupOfCode = (c: number, word: string): number => {
    const i = c - CODE_A;
    if (i < 0 || i >= 26) {
      throw new Error(`cannot encode '${word}': only lowercase a–z letters have a key`);
    }
    return table[i];
  };

  const code = (word: string): number[] => {
    const out = new Array<number>(word.length);
    for (let j = 0; j < word.length; j++) out[j] = groupOfCode(word.charCodeAt(j), word);
    return out;
  };

  return {
    layout,
    k: layout.groups.length,
    groupOf(letter: string): number {
      if (letter.length !== 1) throw new Error(`groupOf expects one letter, got '${letter}'`);
      return groupOfCode(letter.charCodeAt(0), letter);
    },
    code,
    codeKey: (word: string) => keysKey(code(word)),
  };
}
