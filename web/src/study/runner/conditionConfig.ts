/**
 * Keyboard and dwell configuration of a study condition, shared by the condition intro (which
 * logs it in `condition_start`) and the trial screens (which use it), so the log describes exactly
 * what the participant saw. DOM-free.
 */
import { surfaceDwellConfig } from '../../app/typingSession.ts';
import type { ChannelKind, Condition, DisplayGeometry, DwellConfig, Rect } from '../../core/types.ts';
import { DEFAULT_DWELL_CONFIG } from '../../dwell/DwellEngine.ts';
import { computeKeyboardGeometry, geometryLogSummary, type KeyboardGeometryOptions } from '../../keyboard/geometry.ts';
import { getLayout } from '../../keyboard/layouts.ts';
import type { ProtocolConfig } from '../protocol.ts';
import type { ConditionDetails } from './session.ts';

/** Height of the status bar above the keyboard during trials (outside every dwell target), px. */
export const TRIAL_BAR_PX = 40;

/** The dwell configuration of a channel: the engine defaults with the protocol's dwell time. */
export function conditionDwell(protocol: ProtocolConfig, channel: ChannelKind): DwellConfig {
  return { ...DEFAULT_DWELL_CONFIG, dwellMs: protocol.dwellMsByChannel[channel] };
}

/** The region the trial keyboard is laid out in: the viewport below the status bar. */
export function keyboardRegion(viewport: { w: number; h: number }): Rect {
  return { x: 0, y: TRIAL_BAR_PX, w: viewport.w, h: Math.max(0, viewport.h - TRIAL_BAR_PX) };
}

export interface ConditionContext {
  protocol: ProtocolConfig;
  display: DisplayGeometry;
  geometryOptions: Partial<KeyboardGeometryOptions>;
  /** The dwell time while the autopilot types, when it does. */
  autopilotDwellMs?: number;
}

/**
 * The `condition_start` details for `condition` on a `viewport`-sized window: the layout, the
 * engine configuration the typing surface will use (hysteresis for the display included) and the
 * drawn key sizes.
 */
export function conditionDetails(condition: Condition, viewport: { w: number; h: number }, ctx: ConditionContext): ConditionDetails {
  const layout = getLayout(condition.layoutId);
  const geometry = computeKeyboardGeometry(keyboardRegion(viewport), condition.keys, ctx.geometryOptions, ctx.display);
  return {
    layout: { id: layout.id, groups: [...layout.groups] },
    dwell: surfaceDwellConfig(conditionDwell(ctx.protocol, condition.channel), ctx.display, ctx.autopilotDwellMs),
    geometry: geometryLogSummary(geometry),
  };
}
