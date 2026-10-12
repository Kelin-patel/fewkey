import type { CSSProperties } from 'react';
import type { ComposerState, LetterLayout, Rect } from '../core/types.ts';
import { currentWordView, groupColor, groupGlyph, groupInkColor, nbestView, textFontSizes } from './display.ts';
import type { CurrentWordView } from './display.ts';

export interface TextPanelProps {
  /** Panel rect relative to the keyboard root. */
  rect: Rect;
  state: ComposerState;
  layout: LetterLayout;
  /** Target phrase (study trials); omitted in free typing. */
  phrase?: string | null;
}

/**
 * Non-dwellable text panel between the letters and the controls (ARCHITECTURE §7):
 *   line 1: the target phrase (study only);
 *   line 2: committed text, then the current word (underlined candidate / grey italic stem /
 *           red "?" + group glyphs for an invalid code), and a blinking caret;
 *   line 3: up to 5 candidates with the selected one highlighted, plus "+N".
 * Font sizes are fractions of the panel height, so the text scales with the viewport.
 */
export function TextPanel({ rect, state, layout, phrase }: TextPanelProps) {
  const hasPhrase = phrase != null && phrase !== '';
  const fonts = textFontSizes(rect.h, hasPhrase);
  const style = {
    left: rect.x,
    top: rect.y,
    width: rect.w,
    height: rect.h,
    '--fk-phrase-font': `${fonts.phrase}px`,
    '--fk-typed-font': `${fonts.typed}px`,
    '--fk-nbest-font': `${fonts.nbest}px`,
    '--fk-glyph-font': `${fonts.glyph}px`,
  } as CSSProperties;

  const committed = state.committed.map((c) => c.word).join(' ');
  const current = currentWordView(state);
  const nbest = nbestView(state);

  return (
    <div className="fk-text" style={style} aria-live="polite">
      {hasPhrase && <div className="fk-text__phrase">{phrase}</div>}
      <div className="fk-text__typed">
        <span className="fk-text__line">
          {committed}
          {committed && current.kind !== 'none' ? ' ' : ''}
          <CurrentWord view={current} layout={layout} pending={state.pending} />
          {committed && current.kind === 'none' ? ' ' : ''}
          <span className="fk-caret" />
        </span>
        <span className="fk-text__spacer" />
      </div>
      <div className="fk-text__nbest">
        {nbest.before > 0 && <span className="fk-nbest__more">…</span>}
        {nbest.items.map((item) => (
          <span key={item.index} className={item.selected ? 'fk-nbest__item fk-nbest__item--sel' : 'fk-nbest__item'}>
            {item.word}
          </span>
        ))}
        {nbest.after > 0 && <span className="fk-nbest__more">+{nbest.after}</span>}
        {state.result?.fallback && (
          <span className="fk-text__badge" title="The LLM scorer is unavailable; candidates are ranked by the n-gram model">
            ⚠ LM offline
          </span>
        )}
      </div>
    </div>
  );
}

function CurrentWord({ view, layout, pending }: { view: CurrentWordView; layout: LetterLayout; pending: boolean }) {
  const cls = pending ? ' fk-word--pending' : '';
  switch (view.kind) {
    case 'none':
      return null;
    case 'candidate':
      return <span className={`fk-word fk-word--cand${cls}`}>{view.text}</span>;
    case 'stem':
      return <span className={`fk-word fk-word--stem${cls}`}>{view.text}</span>;
    case 'invalid':
    case 'pending':
      return (
        <span className={`fk-word fk-word--${view.kind}`}>
          {view.kind === 'invalid' && <span className="fk-word__q">?</span>}
          {view.groups.map((g, i) => (
            <span
              key={i}
              className="fk-glyph"
              style={{ '--accent': groupColor(g), '--accent-ink': groupInkColor(g) } as CSSProperties}
            >
              {groupGlyph(layout.groups[g] ?? '?')}
            </span>
          ))}
        </span>
      );
  }
}
