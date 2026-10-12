import { describe, expect, it } from 'vitest';
import { isTextEntry, studyHotkey } from './hotkeys.ts';

const input = (type: string) => ({ tagName: 'INPUT', type });

describe('studyHotkey', () => {
  it('maps Esc to the pause menu and F (either case) to fullscreen', () => {
    expect(studyHotkey({ key: 'Escape' })).toBe('pause');
    expect(studyHotkey({ key: 'f' })).toBe('fullscreen');
    expect(studyHotkey({ key: 'F' })).toBe('fullscreen');
    expect(studyHotkey({ key: 'Enter' })).toBeNull();
    expect(studyHotkey({ key: ' ' })).toBeNull();
  });

  it('is ignored with modifiers, on auto-repeat and while typing in a text field', () => {
    expect(studyHotkey({ key: 'f', ctrlKey: true })).toBeNull();
    expect(studyHotkey({ key: 'f', metaKey: true })).toBeNull();
    expect(studyHotkey({ key: 'Escape', altKey: true })).toBeNull();
    expect(studyHotkey({ key: 'Escape', repeat: true })).toBeNull();
    expect(studyHotkey({ key: 'f', target: input('text') })).toBeNull();
    expect(studyHotkey({ key: 'Escape', target: { tagName: 'TEXTAREA' } })).toBeNull();
  });

  it('still works on sliders, checkboxes and buttons', () => {
    expect(studyHotkey({ key: 'Escape', target: input('range') })).toBe('pause');
    expect(studyHotkey({ key: 'f', target: input('checkbox') })).toBe('fullscreen');
    expect(studyHotkey({ key: 'f', target: { tagName: 'BUTTON' } })).toBe('fullscreen');
  });
});

describe('isTextEntry', () => {
  it('recognises text fields by tag, input type and contenteditable', () => {
    expect(isTextEntry(input('number'))).toBe(true);
    expect(isTextEntry({ tagName: 'input' })).toBe(true); // no type: a text field
    expect(isTextEntry({ tagName: 'SELECT' })).toBe(true);
    expect(isTextEntry({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(isTextEntry({ tagName: 'DIV' })).toBe(false);
    expect(isTextEntry(null)).toBe(false);
    expect(isTextEntry(windowLike())).toBe(false);
  });
});

/** The window object as an event target: no tag name. */
function windowLike() {
  return { addEventListener: () => undefined };
}
