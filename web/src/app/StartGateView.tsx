import { useRef } from 'react';
import type { CSSProperties } from 'react';
import type { ChannelKind, Rect } from '../core/types.ts';
import type { DwellEngine } from '../dwell/DwellEngine.ts';
import { useAnimationFrame } from '../dwell/useAnimationFrame.ts';
import { START_TARGET_ID } from './startGate.ts';

/** How to select Start, per channel. */
const INSTRUCTIONS: Record<ChannelKind, string> = {
  mouse: 'Read the phrase, then move the pointer onto Start and hold it there.',
  head: 'Read the phrase, then point your nose at Start and hold still.',
  gaze: 'Read the phrase, then look at Start.',
};

export interface StartGateViewProps {
  /** The surface region (viewport px). */
  region: Rect;
  /** The Start target (viewport px). */
  target: Rect;
  phrase: string | null;
  channel: ChannelKind;
  /** The autopilot selects Start by itself. */
  autopilot: boolean;
  engine: Pick<DwellEngine, 'progress' | 'activeId' | 'lockOnId'>;
}

/**
 * The pre-trial screen: the phrase to memorise, the Start target with a centre dot to fixate,
 * and the instruction. Dwell progress fills a ring around the target; it is written to the
 * `--progress` custom property from the frame loop, like the keyboard keys.
 */
export function StartGateView({ region, target, phrase, channel, autopilot, engine }: StartGateViewProps) {
  const targetRef = useRef<HTMLDivElement>(null);

  useAnimationFrame(() => {
    const el = targetRef.current;
    if (!el) return;
    const p = engine.progress(START_TARGET_ID).toFixed(3);
    if (el.dataset.progress !== p) {
      el.dataset.progress = p;
      el.style.setProperty('--progress', p);
    }
    const dwell = engine.activeId() === START_TARGET_ID ? 'active' : engine.lockOnId() === START_TARGET_ID ? 'lock' : 'idle';
    if (el.dataset.dwell !== dwell) el.dataset.dwell = dwell;
  });

  const top = target.y - region.y;
  const style = { left: region.x, top: region.y, width: region.w, height: region.h } as CSSProperties;
  return (
    <div className="fk-gate" style={style}>
      {phrase && (
        <p className="fk-gate__phrase" style={{ top: top * 0.45 }}>
          {phrase}
        </p>
      )}
      <div
        ref={targetRef}
        className="fk-gate__target"
        data-dwell="idle"
        style={
          {
            left: target.x - region.x,
            top,
            width: target.w,
            height: target.h,
            '--fk-gate-label-font': `${Math.max(12, Math.round(target.h * 0.15))}px`,
          } as CSSProperties
        }
        aria-label="Start"
      >
        <span className="fk-gate__label">Start</span>
        <span className="fk-gate__dot" />
      </div>
      <p className="fk-gate__help" style={{ top: top + target.h + 28 }}>
        {autopilot ? 'Autopilot: the simulated typist selects Start by itself.' : INSTRUCTIONS[channel]}
      </p>
    </div>
  );
}
