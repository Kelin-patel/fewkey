/**
 * WebEyeTrack result → screen pointer on the main thread, DOM-free so it can be unit-tested
 * (GazeSource wraps it with the worker and the camera). ARCHITECTURE §5:
 *
 *  - px = (n + 0.5) · viewport size.
 *  - valid = face found AND eyes open. Blinks and missing faces both report normPog (0, 0), so
 *    they would otherwise read as gaze on the centre key. Invalid samples hold the last valid
 *    position.
 *  - 1€ filter in px (minCutoff 0.7 Hz, beta 0.01, dCutoff 1 Hz; starting values from
 *    docs/research/webeyetrack.md §4, to be tuned in the pilot). It restarts after a gap of
 *    more than `filterResetGapMs` without valid samples, so a long blink does not smear.
 *  - "Lost" (status) means no FACE for > faceLostMs. A blink is invalid but not lost.
 *  - Drift offset is added after filtering; the result is clamped to the viewport.
 */
import type { CalibrationPointResult, Point, PointerSample } from '../../core/types.ts';
import {
  CALIBRATION_TIMING,
  clamp,
  latestUsablePerTarget,
  MIN_POINT_SAMPLES,
  SampleWindow,
  type Viewport,
} from '../calibrationMath.ts';
import { OneEuroFilter2D, type OneEuroParams } from '../oneEuro.ts';

export interface GazeObservation {
  /** performance.now() ms of the camera frame. */
  t: number;
  nx: number;
  ny: number;
  face: boolean;
  open: boolean;
}

export interface GazePointerConfig {
  /** 1€ parameters in px and Hz. */
  filter: OneEuroParams;
  faceLostMs: number;
  filterResetGapMs: number;
  /** Samples in the first part of each calibration point window are ignored (ms). */
  calibDiscardMs: number;
  minPointSamples: number;
}

export const DEFAULT_GAZE_POINTER_CONFIG: GazePointerConfig = {
  filter: { minCutoff: 0.7, beta: 0.01, dCutoff: 1.0 },
  faceLostMs: 200,
  filterResetGapMs: 300,
  calibDiscardMs: CALIBRATION_TIMING.gaze.settleMs,
  minPointSamples: MIN_POINT_SAMPLES,
};

/** One closed calibration window (main-thread view). */
export interface GazeWindow {
  id: number;
  target: Point;
  /** Statistics in px under the pre-calibration mapping. */
  result: CalibrationPointResult;
  /** Samples from tCollect to tEnd (performance.now() ms) count. */
  tCollect: number;
  tEnd: number;
}

export class GazePointer {
  readonly config: GazePointerConfig;

  private readonly filter: OneEuroFilter2D;
  private lastFaceT: number | null = null;
  private lastValidT: number | null = null;
  private isLost = true;
  private hold: Point | null = null;
  private holdRaw: Point | null = null;
  private offset: Point = { x: 0, y: 0 };

  private calibrating = false;
  private window: SampleWindow | null = null;
  private windowId = 0;
  private nextId = 1;
  private attempts: GazeWindow[] = [];

  constructor(config: Partial<GazePointerConfig> = {}) {
    this.config = { ...DEFAULT_GAZE_POINTER_CONFIG, ...config };
    this.filter = new OneEuroFilter2D(this.config.filter);
  }

  get lost(): boolean {
    return this.isLost;
  }

  update(o: GazeObservation, vp: Viewport): PointerSample {
    if (o.face) {
      this.lastFaceT = o.t;
      this.isLost = false;
    } else if (this.lastFaceT === null || o.t - this.lastFaceT > this.config.faceLostMs) {
      this.isLost = true;
    }

    if (!(o.face && o.open)) {
      const h = this.out(this.hold ?? { x: vp.w / 2, y: vp.h / 2 }, vp);
      const hr = this.holdRaw ? this.out(this.holdRaw, vp) : h;
      return { x: h.x, y: h.y, t: o.t, valid: false, rawX: hr.x, rawY: hr.y };
    }

    const raw = { x: (o.nx + 0.5) * vp.w, y: (o.ny + 0.5) * vp.h };
    if (this.lastValidT === null || o.t - this.lastValidT > this.config.filterResetGapMs) this.filter.reset();
    this.lastValidT = o.t;
    const f = this.filter.filter(raw.x, raw.y, o.t);
    this.hold = f;
    this.holdRaw = raw;
    const p = this.out(f, vp);
    const r = this.out(raw, vp);
    this.window?.add(p, o.t);
    return { x: p.x, y: p.y, t: o.t, valid: true, rawX: r.x, rawY: r.y };
  }

  applyOffset(dx: number, dy: number): void {
    this.offset = { x: this.offset.x + dx, y: this.offset.y + dy };
  }

  resetOffset(): void {
    this.offset = { x: 0, y: 0 };
  }

  // -- calibration windows --------------------------------------------------

  beginCalibration(): void {
    this.calibrating = true;
    this.attempts = [];
    this.window = null;
  }

  /** Open a window for `target` at time `t`; returns its id. */
  beginPoint(target: Point, t: number): number {
    if (!this.calibrating) throw new Error('beginPoint() called outside beginCalibration()/finishCalibration()');
    this.window = new SampleWindow(target, t, this.config.calibDiscardMs);
    this.windowId = this.nextId++;
    return this.windowId;
  }

  endPoint(t: number): GazeWindow {
    if (!this.window) throw new Error('endPoint() called without beginPoint()');
    const w: GazeWindow = {
      id: this.windowId,
      target: { ...this.window.target },
      result: this.window.result(),
      tCollect: this.window.tCollect,
      tEnd: t,
    };
    this.attempts.push(w);
    this.window = null;
    return w;
  }

  /** Close the run: all attempts, and the latest attempt per target with enough valid samples. */
  finishCalibration(): { attempts: number; usable: GazeWindow[] } {
    const usable = latestUsablePerTarget(
      this.attempts.map((a) => ({ ...a, n: a.result.n })),
      this.config.minPointSamples,
    );
    const attempts = this.attempts.length;
    this.cancelCalibration();
    return { attempts, usable };
  }

  cancelCalibration(): void {
    this.calibrating = false;
    this.window = null;
    this.attempts = [];
  }

  describe(): Record<string, unknown> {
    return {
      filter: { space: 'px', ...this.config.filter },
      faceLostMs: this.config.faceLostMs,
      filterResetGapMs: this.config.filterResetGapMs,
      offset: { ...this.offset },
      lost: this.isLost,
    };
  }

  private out(p: Point, vp: Viewport): Point {
    return { x: clamp(p.x + this.offset.x, 0, vp.w), y: clamp(p.y + this.offset.y, 0, vp.h) };
  }
}
