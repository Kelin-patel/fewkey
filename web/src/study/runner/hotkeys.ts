/**
 * Experimenter hotkeys during a session (ARCHITECTURE §10): Esc opens the pause menu, F toggles
 * fullscreen. They never reach the composer (which takes no key input anyway) and are ignored
 * while the focus is in a text field, with a modifier held (Ctrl+F stays the browser's find) and
 * for auto-repeated presses. DOM-free: the target is inspected by duck typing.
 */

export type StudyHotkey = 'pause' | 'fullscreen';

/** The parts of a KeyboardEvent the mapping looks at. */
export interface KeyPress {
  key: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  repeat?: boolean;
  target?: unknown;
}

/** Input types that take no typed text (a range slider, a checkbox): hotkeys still apply there. */
const NON_TEXT_INPUTS = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit']);

/** True when `target` is an element that receives typed text. */
export function isTextEntry(target: unknown): boolean {
  if (typeof target !== 'object' || target === null) return false;
  const el = target as { tagName?: unknown; type?: unknown; isContentEditable?: unknown };
  if (el.isContentEditable === true) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return tag === 'INPUT' && !NON_TEXT_INPUTS.has(String(el.type ?? 'text').toLowerCase());
}

/** The hotkey a key press stands for, or null. */
export function studyHotkey(e: KeyPress): StudyHotkey | null {
  if (e.ctrlKey || e.altKey || e.metaKey || e.repeat || isTextEntry(e.target)) return null;
  if (e.key === 'Escape') return 'pause';
  if (e.key === 'f' || e.key === 'F') return 'fullscreen';
  return null;
}
