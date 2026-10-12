import { describe, expect, it } from 'vitest';
import type { Condition } from '../../core/types.ts';
import { hysteresisPxFor } from '../../dwell/DwellEngine.ts';
import { computeKeyboardGeometry } from '../../keyboard/geometry.ts';
import { DEFAULT_PROTOCOL } from '../protocol.ts';
import { TRIAL_BAR_PX, conditionDetails, conditionDwell, keyboardRegion } from './conditionConfig.ts';

const DISPLAY = { pxPerCm: 40, viewingDistanceCm: 60 };
const COND: Condition = { channel: 'gaze', keys: 8, decoder: 'llm', layoutId: 'acd-8' };
const VIEWPORT = { w: 1920, h: 1080 };

describe('conditionDetails', () => {
  it('logs the layout, the dwell the surface uses and the drawn key sizes below the status bar', () => {
    const d = conditionDetails(COND, VIEWPORT, { protocol: DEFAULT_PROTOCOL, display: DISPLAY, geometryOptions: {} });
    expect(d.layout).toEqual({ id: 'acd-8', groups: ['abcd', 'efg', 'hijkl', 'mn', 'o', 'pqrs', 'tuv', 'wxyz'] });
    expect(d.dwell).toMatchObject({ dwellMs: 800, lockOnMs: 150, hysteresisPx: hysteresisPxFor(DISPLAY) });
    const g = computeKeyboardGeometry({ x: 0, y: TRIAL_BAR_PX, w: 1920, h: 1080 - TRIAL_BAR_PX }, 8, {}, DISPLAY).summary;
    expect(d.geometry).toEqual({
      letterW: g.letterW,
      letterH: g.letterH,
      controlW: g.controlW,
      controlH: g.controlH,
      minLetterSidePx: g.minLetterSidePx,
      minLetterSideDeg: g.minLetterSideDeg,
    });
  });

  it('records the autopilot dwell time when the autopilot types', () => {
    const d = conditionDetails(COND, VIEWPORT, { protocol: DEFAULT_PROTOCOL, display: DISPLAY, geometryOptions: {}, autopilotDwellMs: 300 });
    expect(d.dwell.dwellMs).toBe(300);
  });

  it('takes the dwell time from the protocol, per channel', () => {
    const protocol = { ...DEFAULT_PROTOCOL, dwellMsByChannel: { mouse: 600, head: 700, gaze: 900 } };
    expect(conditionDwell(protocol, 'head').dwellMs).toBe(700);
    expect(keyboardRegion({ w: 100, h: 20 })).toEqual({ x: 0, y: TRIAL_BAR_PX, w: 100, h: 0 });
  });
});
