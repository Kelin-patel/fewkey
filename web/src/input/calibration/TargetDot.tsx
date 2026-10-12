import type { CSSProperties } from 'react';
import type { Point } from '../../core/types.ts';

/**
 * A fixation target at `at` (viewport px). The disc shrinks from 40 px to 8 px over `shrinkMs`;
 * the 4 px centre stays fixed. Give each presentation a new React key to restart the animation.
 */
export function TargetDot({ at, shrinkMs }: { at: Point; shrinkMs: number }) {
  const dotStyle = { left: at.x, top: at.y, '--fk-cal-shrink-ms': `${shrinkMs}ms` } as CSSProperties;
  return (
    <>
      <div className="fk-cal-dot" style={dotStyle} />
      <div className="fk-cal-dot-core" style={{ left: at.x, top: at.y }} />
    </>
  );
}
