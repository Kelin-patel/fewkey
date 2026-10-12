/**
 * A large "Continue" target at the bottom centre of the screen that can be clicked or selected
 * hands-free by dwelling on it with the block's pointer source (its own DwellEngine; nothing is
 * logged). Used on the condition intro, so a participant can go on without the experimenter.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { DisplayGeometry, PointerSource, Rect } from '../../core/types.ts';
import { DEFAULT_DWELL_CONFIG, DwellEngine, hysteresisPxFor } from '../../dwell/DwellEngine.ts';
import { PointerCursor } from '../../dwell/PointerCursor.tsx';
import { sounds } from '../../dwell/sounds.ts';
import { useAnimationFrame } from '../../dwell/useAnimationFrame.ts';
import { useViewportSize } from '../../app/useViewportSize.ts';

const TARGET_ID = 'ui-continue';

/** The target: about a quarter of the width and a sixth of the height, 32 px above the bottom. */
function continueRect(viewport: { w: number; h: number }): Rect {
  const w = Math.min(480, Math.max(220, viewport.w * 0.28));
  const h = Math.min(200, Math.max(110, viewport.h * 0.16));
  return { x: (viewport.w - w) / 2, y: viewport.h - h - 32, w, h };
}

export interface DwellContinueProps {
  source: PointerSource;
  dwellMs: number;
  display: DisplayGeometry;
  label: string;
  /** Not selectable (e.g. while something is still loading). */
  disabled: boolean;
  showCursor: boolean;
  sound: boolean;
  onSelect(): void;
}

export function DwellContinue({ source, dwellMs, display, label, disabled, showCursor, sound, onSelect }: DwellContinueProps) {
  const viewport = useViewportSize();
  const rect = useMemo(() => continueRect(viewport), [viewport]);
  const [engine] = useState(() => new DwellEngine({ ...DEFAULT_DWELL_CONFIG, dwellMs, hysteresisPx: hysteresisPxFor(display) }));
  const ref = useRef<HTMLButtonElement>(null);
  const onSelectRef = useRef(onSelect);
  useEffect(() => {
    onSelectRef.current = onSelect;
  });

  useEffect(() => {
    engine.setTargets([{ id: TARGET_ID, role: 'ui', rect, enabled: !disabled, allowRepeat: false }]);
  }, [engine, rect, disabled]);

  useEffect(
    () =>
      engine.onEvent((ev) => {
        if (ev.type !== 'select') return;
        if (sound) sounds.click();
        onSelectRef.current();
      }),
    [engine, sound],
  );

  useAnimationFrame((now) => {
    const s = source.latest();
    if (s) engine.feed(s);
    engine.tick(now);
    const el = ref.current;
    if (!el) return;
    const p = engine.progress(TARGET_ID).toFixed(3);
    if (el.dataset.progress !== p) {
      el.dataset.progress = p;
      el.style.setProperty('--progress', p);
    }
  }, !disabled);

  const style = { left: rect.x, top: rect.y, width: rect.w, height: rect.h } as CSSProperties;
  return (
    <>
      <button ref={ref} type="button" className="fk-dwellbtn" style={style} disabled={disabled} onClick={onSelect}>
        <span className="fk-dwellbtn__label">{label}</span>
      </button>
      <PointerCursor getSample={() => source.latest()} visible={showCursor} />
    </>
  );
}
