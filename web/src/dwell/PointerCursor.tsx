import { useRef } from 'react';
import type { CSSProperties } from 'react';
import type { PointerSample } from '../core/types.ts';
import { useAnimationFrame } from './useAnimationFrame.ts';

export interface PointerCursorProps {
  /** Returns the latest (smoothed) pointer sample, or null before the first one. Polled every frame. */
  getSample: () => PointerSample | null;
  /** Hidden cursors render nothing and stop polling (ARCHITECTURE §6: hidden for gaze by default). */
  visible?: boolean;
  /** Diameter in CSS px. */
  size?: number;
}

const BASE_STYLE: CSSProperties = {
  position: 'fixed',
  left: 0,
  top: 0,
  borderRadius: '50%',
  boxSizing: 'border-box',
  pointerEvents: 'none',
  zIndex: 1000,
  willChange: 'transform',
  display: 'none',
};

const VALID = { border: '4px solid #ffd400', background: 'rgba(255, 212, 0, 0.18)' };
const INVALID = { border: '4px dashed #8a8f98', background: 'transparent' };

/**
 * On-screen pointer for head and mouse input. Its position is written to the element's transform
 * from a requestAnimationFrame loop, so pointer updates never re-render React. While the source
 * reports invalid samples (tracking lost) the ring turns grey and dashed at the last valid position.
 */
export function PointerCursor({ getSample, visible = true, size = 32 }: PointerCursorProps) {
  const ref = useRef<HTMLDivElement>(null);

  useAnimationFrame(() => {
    const el = ref.current;
    if (!el) return;
    const s = getSample();
    if (!s) {
      el.style.display = 'none';
      return;
    }
    el.style.display = 'block';
    el.style.transform = `translate3d(${s.x - size / 2}px, ${s.y - size / 2}px, 0)`;
    const valid = s.valid ? '1' : '0';
    if (el.dataset.valid !== valid) {
      el.dataset.valid = valid;
      Object.assign(el.style, s.valid ? VALID : INVALID);
    }
  }, visible);

  if (!visible) return null;
  return <div ref={ref} aria-hidden="true" data-testid="pointer-cursor" style={{ ...BASE_STYLE, width: size, height: size }} />;
}
