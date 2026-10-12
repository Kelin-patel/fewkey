import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import type { CSSProperties } from 'react';
import type { LetterLayout, Rect } from '../core/types.ts';
import type { DwellEngine } from '../dwell/DwellEngine.ts';
import { sounds as sharedSounds } from '../dwell/sounds.ts';
import type { Sounds } from '../dwell/sounds.ts';
import { useAnimationFrame } from '../dwell/useAnimationFrame.ts';
import type { Composer } from './Composer.ts';
import { controlAvailability, groupColor, keyFontSizes, nextLabel } from './display.ts';
import { CONTROL_NAMES, controlTargetId, letterTargetId } from './geometry.ts';
import type { ControlName, KeyboardGeometry } from './geometry.ts';
import { TextPanel } from './TextPanel.tsx';
import './keyboard.css';

export interface KeyboardViewProps {
  geometry: KeyboardGeometry;
  layout: LetterLayout;
  /** Read every frame for progress / active / lock-on, and subscribed to for selection feedback. */
  engine: Pick<DwellEngine, 'progress' | 'activeId' | 'lockOnId' | 'onEvent'>;
  composer: Composer;
  /** Target phrase shown on the first text-panel line (study trials). */
  phrase?: string | null;
  /** Click on selection and error tone on an invalid Accept (default true). */
  sound?: boolean;
  /** Sound player (default: the shared instance). */
  sounds?: Sounds;
}

const CONTROL_LABELS: Record<ControlName, { icon: string; label: string }> = {
  delete: { icon: '⌫', label: 'Delete' },
  accept: { icon: '␣', label: 'Accept' },
  next: { icon: '⟳', label: 'Next' },
  done: { icon: '✓', label: 'Done' },
};

/** Position of a viewport rect inside the keyboard root. */
function placed(r: Rect, origin: Rect): CSSProperties {
  return { left: r.x - origin.x, top: r.y - origin.y, width: r.w, height: r.h };
}

/** Restart the selection flash on a key. */
function flash(el: HTMLElement): void {
  if (typeof el.animate !== 'function') return;
  el.animate([{ opacity: 0.85 }, { opacity: 0 }], { duration: 300, easing: 'ease-out' });
}

/**
 * The dwell keyboard: absolutely positioned keys at the geometry's key rects (the dwell engine
 * hit-tests the geometry's hit rects, which add the visual gaps and margins), the text panel, and the
 * dwell feedback (ARCHITECTURE §6):
 *  - a fill rising from the bottom, driven by the CSS custom property `--progress`;
 *  - an outline while locking on (dashed) and while dwelling (solid);
 *  - a flash and a click on selection.
 * Feedback is written to the DOM from a requestAnimationFrame loop; React re-renders only when the
 * geometry, layout or composer state change. Controls that would currently no-op stay dwellable
 * (the composer logs the no-op) but are dimmed.
 */
export function KeyboardView({ geometry, layout, engine, composer, phrase, sound = true, sounds = sharedSounds }: KeyboardViewProps) {
  const subscribe = useCallback((onChange: () => void) => composer.subscribe(onChange), [composer]);
  const getState = useCallback(() => composer.state(), [composer]);
  const state = useSyncExternalStore(subscribe, getState);

  const keyEls = useRef(new Map<string, HTMLDivElement>());
  const flashEls = useRef(new Map<string, HTMLDivElement>());
  const keyRef = (id: string) => (el: HTMLDivElement | null) => {
    if (el) keyEls.current.set(id, el);
    else keyEls.current.delete(id);
  };
  const flashRef = (id: string) => (el: HTMLDivElement | null) => {
    if (el) flashEls.current.set(id, el);
    else flashEls.current.delete(id);
  };

  // Per-frame dwell feedback, written straight to the DOM (no React state).
  useAnimationFrame(() => {
    const active = engine.activeId();
    const lock = engine.lockOnId();
    for (const [id, el] of keyEls.current) {
      const p = engine.progress(id).toFixed(3);
      if (el.dataset.progress !== p) {
        el.dataset.progress = p;
        el.style.setProperty('--progress', p);
      }
      const dwell = id === active ? 'active' : id === lock ? 'lock' : 'idle';
      if (el.dataset.dwell !== dwell) el.dataset.dwell = dwell;
    }
  });

  // Selection feedback: flash + click for the keys rendered here.
  useEffect(
    () =>
      engine.onEvent((ev) => {
        if (ev.type !== 'select') return;
        const el = flashEls.current.get(ev.targetId);
        if (!el) return;
        flash(el);
        if (sound) sounds.click();
      }),
    [engine, sound, sounds],
  );

  // Error tone when Accept is rejected because the key code matches no word (ARCHITECTURE §7).
  useEffect(
    () =>
      composer.onNoop((n) => {
        if (sound && n.action === 'accept' && n.reason === 'no-candidates') sounds.error();
      }),
    [composer, sound, sounds],
  );

  const origin = geometry.viewport;
  const available = controlAvailability(state);
  const fonts = keyFontSizes(geometry, layout);
  const rootStyle = {
    ...placed(origin, { x: 0, y: 0, w: 0, h: 0 }),
    '--fk-letter-font': `${fonts.letter}px`,
    '--fk-control-font': `${fonts.control}px`,
    '--fk-control-sub-font': `${fonts.controlSub}px`,
  } as CSSProperties;

  return (
    <div className="fk-keyboard" style={rootStyle} data-keys={layout.groups.length}>
      {geometry.letters.map((rect, i) => {
        const id = letterTargetId(i);
        return (
          <div
            key={id}
            ref={keyRef(id)}
            className="fk-key fk-key--letter"
            data-id={id}
            data-dwell="idle"
            style={{ ...placed(rect, origin), '--accent': groupColor(i) } as CSSProperties}
          >
            <div className="fk-key__fill" />
            <div className="fk-key__label">{layout.groups[i]}</div>
            <div className="fk-key__flash" ref={flashRef(id)} />
          </div>
        );
      })}

      {CONTROL_NAMES.map((name) => {
        const id = controlTargetId(name);
        const { icon, label } = CONTROL_LABELS[name];
        const sub = name === 'next' ? nextLabel(state) : name === 'done' ? 'hold 2×' : '';
        return (
          <div
            key={id}
            ref={keyRef(id)}
            className={`fk-key fk-key--control fk-key--${name}`}
            data-id={id}
            data-dwell="idle"
            data-available={available[name] ? 'true' : 'false'}
            style={placed(geometry.controls[name], origin)}
          >
            <div className="fk-key__fill" />
            <div className="fk-key__label">
              <span className="fk-key__icon" aria-hidden="true">
                {icon}
              </span>
              <span className="fk-key__name">{label}</span>
              <span className="fk-key__sub">{sub}</span>
            </div>
            <div className="fk-key__flash" ref={flashRef(id)} />
          </div>
        );
      })}

      <TextPanel rect={{ ...geometry.textPanel, x: geometry.textPanel.x - origin.x, y: geometry.textPanel.y - origin.y }} state={state} layout={layout} phrase={phrase} />
    </div>
  );
}
