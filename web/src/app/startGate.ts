/**
 * Pre-trial Start target and drift measurement (ARCHITECTURE §5 "Drift correction"). DOM-free.
 *
 * Before a study trial the participant dwells on a centred Start target. While the target is
 * being dwelled, the valid pointer samples are collected; on selection the median offset of the
 * pointer from the target centre is the drift estimate. For head and gaze it is applied as a
 * translation (`source.applyOffset(-dx, -dy)`) when it exceeds the threshold; mouse is never
 * corrected. Either way it is logged (`drift`) before `trial_start`.
 *
 * Placement. The target is centred horizontally and placed on the keyboard's text panel
 * vertically. The panel is not dwellable, so when the keyboard activates the pointer is resting
 * where no key is, instead of starting a dwell on the key that happens to lie under the
 * screen centre (with letters on top, that is the bottom edge of the letter band).
 */
import type { DisplayGeometry, DwellTargetSpec, Point, PointerSample, Rect } from '../core/types.ts';
import { degToPx, pxToDeg } from '../core/units.ts';
import { median } from '../input/calibrationMath.ts';

/** Dwell target id of the Start target (role 'ui': never logged or applied by the keyboard glue). */
export const START_TARGET_ID = 'ui-start';

/** Preferred side of the Start target in degrees of visual angle. */
export const START_TARGET_DEG = 4;
/** Smallest side in px, so the target stays easy to hit on small or uncalibrated displays. */
export const START_TARGET_MIN_PX = 120;

/**
 * The Start target's square: START_TARGET_DEG wide (at least START_TARGET_MIN_PX), but never
 * taller than the text panel it sits on, centred horizontally in `region` and vertically on `panel`.
 */
export function startTargetRect(region: Rect, panel: Rect, display: DisplayGeometry): Rect {
  const side = Math.max(0, Math.min(panel.h, region.w, Math.max(START_TARGET_MIN_PX, degToPx(START_TARGET_DEG, display))));
  return {
    x: region.x + (region.w - side) / 2,
    y: panel.y + (panel.h - side) / 2,
    w: side,
    h: side,
  };
}

/** The Start target as a dwell target: role 'ui', a normal (1×) dwell, no repeat. */
export function startTargetSpec(rect: Rect): DwellTargetSpec {
  return { id: START_TARGET_ID, role: 'ui', rect: { ...rect }, enabled: true, allowRepeat: false };
}

export function rectCenter(r: Rect): Point {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

/** Fields of the `drift` log event (ARCHITECTURE §10). */
export interface DriftMeasurement {
  /** Median pointer offset from the target centre, px (+x right, +y down), rounded to 0.1 px. */
  dx: number;
  dy: number;
  /** Visual angle of the offset, degrees (3 decimals). */
  distDeg: number;
  /** True when the correction was applied to the source. */
  applied: boolean;
}

const round = (v: number, decimals: number) => {
  const f = 10 ** decimals;
  return Math.round(v * f) / f || 0; // no -0 in logs
};

/**
 * Drift from the samples collected during the Start dwell. `canApply` is false for the mouse (and
 * the autopilot); with no samples the offset is 0 and nothing is applied.
 */
export function measureDrift(
  samples: readonly Point[],
  center: Point,
  display: DisplayGeometry,
  thresholdDeg: number,
  canApply: boolean,
): DriftMeasurement {
  if (samples.length === 0) return { dx: 0, dy: 0, distDeg: 0, applied: false };
  const dx = round(median(samples.map((s) => s.x)) - center.x, 1);
  const dy = round(median(samples.map((s) => s.y)) - center.y, 1);
  const distDeg = round(pxToDeg(Math.hypot(dx, dy), display), 3);
  return { dx, dy, distDeg, applied: canApply && distDeg > thresholdDeg };
}

/**
 * Collects the valid pointer samples of the Start dwell. Feed it the Start target's dwell
 * events and every pointer sample: samples count only while the target is active. A fresh
 * activation (no remembered progress) restarts the collection; a resume within the dwell
 * engine's resume window continues it, matching how the dwell progress itself behaves.
 */
export class DriftCollector {
  private points: Point[] = [];
  private collecting = false;

  /** The Start target became active; `resumed` when it kept progress from an earlier visit. */
  enter(resumed: boolean): void {
    if (!resumed) this.points = [];
    this.collecting = true;
  }

  /** The Start target stopped being active. */
  exit(): void {
    this.collecting = false;
  }

  add(sample: PointerSample): void {
    if (this.collecting && sample.valid) this.points.push({ x: sample.x, y: sample.y });
  }

  samples(): readonly Point[] {
    return this.points;
  }
}
