import type { PointerSource } from '../../core/types.ts';
import { PointerCursor } from '../../dwell/PointerCursor.tsx';
import { gridTargets } from '../../input/calibrationMath.ts';
import { useViewportSize } from '../useViewportSize.ts';

/**
 * A full-window layer behind the channel-check controls: a faint 3×3 grid of targets at the
 * calibration positions (10/50/90 %) and the live pointer, to judge accuracy and jitter by eye.
 */
export function CursorSandbox({ source }: { source: PointerSource | null }) {
  const viewport = useViewportSize();
  // The cursor stays outside the layer, whose stacking context sits below the page content.
  return (
    <>
      <div className="fk-sandbox" aria-hidden="true">
        {gridTargets(viewport.w, viewport.h).map((p, i) => (
          <span key={i} className="fk-sandbox__target" style={{ left: p.x, top: p.y }} />
        ))}
      </div>
      {source && <PointerCursor getSample={() => source.latest()} />}
    </>
  );
}
