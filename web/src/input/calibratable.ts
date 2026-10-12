/**
 * Calibration protocol shared by the camera pointer sources (head, gaze) and driven by
 * calibration/CalibrationScreen.tsx. The screen shows one target at a time:
 *
 *   beginCalibration()
 *   for each target (possibly repeated when it got too few samples):
 *     beginPoint(target) … dot visible for settle + collect ms … endPoint()
 *   finishCalibration()   (or cancelCalibration() to keep the previous mapping)
 *
 * Each source drops the samples of the first part of every point window (head 700 ms, gaze
 * 800 ms; ARCHITECTURE §5) and fits its own mapping in finishCalibration(). A repeated target
 * supersedes earlier attempts at the same target.
 */
import type { CalibrationPointResult, Point, PointerSource } from '../core/types.ts';

export interface CalibrationOutcome {
  ok: boolean;
  /** JSON-serialisable description of the fit, logged as the `calibration` event's summary. */
  summary: Record<string, unknown>;
}

export interface CalibratableSource extends PointerSource {
  /** Start a new calibration run (clears windows from any previous run). */
  beginCalibration(): void;
  /** A target (viewport CSS px) has just appeared; start its collection window. */
  beginPoint(target: Point): void;
  /**
   * Close the current window and return its statistics in px under the mapping active
   * BEFORE this calibration (n = valid samples after the discard period).
   */
  endPoint(): CalibrationPointResult;
  /** Fit and install the new mapping from all usable windows. Never rejects; failures give ok:false. */
  finishCalibration(): Promise<CalibrationOutcome>;
  /** Abandon the run; the previous mapping stays active. */
  cancelCalibration(): void;
  /** Drop any calibration and return to the uncalibrated default mapping. */
  resetCalibration(): void;
}

export function isCalibratable(s: PointerSource): s is CalibratableSource {
  const c = s as Partial<CalibratableSource>;
  return (
    typeof c.beginCalibration === 'function' &&
    typeof c.beginPoint === 'function' &&
    typeof c.endPoint === 'function' &&
    typeof c.finishCalibration === 'function' &&
    typeof c.cancelCalibration === 'function' &&
    typeof c.resetCalibration === 'function'
  );
}

/** Sources with a neutral-pose step (head pointing). */
export interface Recenterable {
  /**
   * Map the median pose of the last ~500 ms to the viewport centre and clear the drift offset.
   * Returns false (and changes nothing) when too few tracked frames are available.
   */
  recenter(): boolean;
}

export function canRecenter(s: PointerSource): s is PointerSource & Recenterable {
  return typeof (s as Partial<Recenterable>).recenter === 'function';
}
