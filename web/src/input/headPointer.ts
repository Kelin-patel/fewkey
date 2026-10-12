/**
 * Head pose → screen pointer, DOM-free so it can be unit-tested (HeadSource wraps it with the
 * camera and MediaPipe). Design from ARCHITECTURE §5 and docs/research/mediapipe-head.md §6–7:
 *
 *  - 1€ filter on yaw and pitch in DEGREES (minCutoff 0.5 Hz, beta 0.1, dCutoff 1 Hz), so beta
 *    does not depend on screen size or gain.
 *  - Absolute affine mapping x = a0 + a1·yaw + a2·pitch, y = b0 + b1·yaw + b2·pitch, then the
 *    drift offset, then clamping to the viewport.
 *  - Before calibration: centre at the neutral pose, x = cx − (W/32°)·(yaw − yaw0),
 *    y = cy − (H/19°)·(pitch − pitch0). Turning to one's own left gives yaw > 0, so the minus
 *    sign moves the cursor left; this holds because MediaPipe receives unmirrored frames.
 *  - Calibration: least-squares fit of the six coefficients to the per-point MEDIAN raw yaw and
 *    pitch (first 700 ms of each point discarded), which also absorbs sign, gain, axis coupling
 *    and camera offset.
 *  - Face missing for > faceLostMs: valid:false, position held; the filter restarts on recovery.
 *    Shorter dropouts are bridged with the held position.
 */
import type { CalibrationPointResult, Point, PointerSample } from '../core/types.ts';
import type { CalibrationOutcome } from './calibratable.ts';
import {
  applyAffine,
  CALIBRATION_TIMING,
  clamp,
  fitAffine,
  latestUsablePerTarget,
  median,
  MIN_POINT_SAMPLES,
  SampleWindow,
  type AffineCoeffs,
  type Viewport,
} from './calibrationMath.ts';
import type { HeadPose } from './headPose.ts';
import { OneEuroFilter, type OneEuroParams } from './oneEuro.ts';

export interface HeadPointerConfig {
  /** 1€ parameters for yaw and pitch, in degrees and Hz. */
  filter: OneEuroParams;
  /**
   * Head rotation that spans the whole viewport before calibration. 32° × 19° is roughly
   * natural nose-ray pointing on a 15.6" 16:9 screen at 60 cm (research §6.3).
   */
  spanDeg: { yaw: number; pitch: number };
  /** Face missing for longer than this → invalid samples (ms). */
  faceLostMs: number;
  /** recenter() uses the median pose over this trailing window (ms). */
  recenterWindowMs: number;
  /**
   * When neither recenter() nor a calibration has set a neutral pose, take the median of the
   * first `autoNeutralMs` of tracking as neutral (so an uncalibrated source is usable). 0 = off.
   */
  autoNeutralMs: number;
  /** Samples in the first part of every calibration point window are ignored (ms). */
  calibDiscardMs: number;
  /** A calibration point needs this many tracked frames to be used. */
  minPointSamples: number;
  /** Calibration fails with fewer usable points than this. */
  minCalibPoints: number;
}

export const DEFAULT_HEAD_POINTER_CONFIG: HeadPointerConfig = {
  filter: { minCutoff: 0.5, beta: 0.1, dCutoff: 1.0 },
  spanDeg: { yaw: 32, pitch: 19 },
  faceLostMs: 200,
  recenterWindowMs: 500,
  autoNeutralMs: 500,
  calibDiscardMs: CALIBRATION_TIMING.head.settleMs,
  minPointSamples: MIN_POINT_SAMPLES,
  minCalibPoints: 5,
};

export type NeutralSource = 'none' | 'auto' | 'recenter';

/** Latest measured pose plus filter state, for setup/preview UIs. */
export interface HeadPoseSnapshot {
  t: number;
  yawDeg: number;
  pitchUpDeg: number;
  rollDeg: number;
  filteredYawDeg: number;
  filteredPitchDeg: number;
  /** −t_z of the face origin in cm. Approximate: MediaPipe assumes a 63° vertical camera FOV. */
  distanceCm: number;
}

interface PointAttempt {
  target: Point;
  n: number;
  yawDeg: number;
  pitchDeg: number;
}

interface PoseRecord {
  t: number;
  yaw: number;
  pitch: number;
}

export class HeadPointer {
  readonly config: HeadPointerConfig;

  private readonly fYaw: OneEuroFilter;
  private readonly fPitch: OneEuroFilter;
  private lastFaceT: number | null = null;
  private trackingSince = 0;
  private isLost = true;
  private history: PoseRecord[] = [];
  private snapshot: HeadPoseSnapshot | null = null;
  private hold: Point | null = null;
  private holdRaw: Point | null = null;

  private neutral: { yaw: number; pitch: number } | null = null;
  private neutralSource: NeutralSource = 'none';
  private calib: AffineCoeffs | null = null;
  private calibViewport: Viewport | null = null;
  private offset: Point = { x: 0, y: 0 };

  private calibrating = false;
  private window: SampleWindow | null = null;
  private windowYaw: number[] = [];
  private windowPitch: number[] = [];
  private attempts: PointAttempt[] = [];

  constructor(config: Partial<HeadPointerConfig> = {}) {
    this.config = { ...DEFAULT_HEAD_POINTER_CONFIG, ...config };
    this.fYaw = new OneEuroFilter(this.config.filter);
    this.fPitch = new OneEuroFilter(this.config.filter);
  }

  /** True while the face has been missing for longer than faceLostMs (or was never seen). */
  get lost(): boolean {
    return this.isLost;
  }

  get calibrated(): boolean {
    return this.calib !== null;
  }

  /** Process one camera frame (`pose` null = no face) captured at `t` (performance.now() ms). */
  update(t: number, pose: HeadPose | null, vp: Viewport): PointerSample {
    if (!pose) {
      if (this.lastFaceT === null || t - this.lastFaceT > this.config.faceLostMs) this.isLost = true;
      const h = this.hold ?? { x: vp.w / 2, y: vp.h / 2 };
      const hr = this.holdRaw ?? h;
      return { x: h.x, y: h.y, t, valid: !this.isLost, rawX: hr.x, rawY: hr.y };
    }

    const gap = this.lastFaceT === null ? Infinity : t - this.lastFaceT;
    if (this.isLost || gap > this.config.faceLostMs) {
      // New tracking episode: restart the filters and forget poses from before the loss.
      this.fYaw.reset();
      this.fPitch.reset();
      this.history = [];
      this.trackingSince = t;
    }
    this.isLost = false;
    this.lastFaceT = t;

    const yaw = pose.yawDeg;
    const pitch = pose.pitchUpDeg;
    const fy = this.fYaw.filter(yaw, t);
    const fp = this.fPitch.filter(pitch, t);
    this.snapshot = {
      t,
      yawDeg: yaw,
      pitchUpDeg: pitch,
      rollDeg: pose.rollDeg,
      filteredYawDeg: fy,
      filteredPitchDeg: fp,
      distanceCm: -pose.t[2],
    };
    this.pushHistory({ t, yaw, pitch });

    const c = this.config;
    if (
      c.autoNeutralMs > 0 &&
      this.neutralSource === 'none' &&
      !this.calib &&
      t - this.trackingSince >= c.autoNeutralMs
    ) {
      const m = this.medianPose(t, c.autoNeutralMs);
      if (m) this.setNeutral(m, 'auto');
    }

    const map = this.mapping(vp);
    const p = this.toScreen(map, fy, fp, vp);
    const r = this.toScreen(map, yaw, pitch, vp);
    this.hold = p;
    this.holdRaw = r;
    if (this.window && this.window.add(p, t)) {
      this.windowYaw.push(yaw);
      this.windowPitch.push(pitch);
    }
    return { x: p.x, y: p.y, t, valid: true, rawX: r.x, rawY: r.y };
  }

  /** The affine map currently in use (calibrated, or the default around the neutral pose). */
  mapping(vp: Viewport): AffineCoeffs {
    if (this.calib) return this.calib;
    const gx = vp.w / this.config.spanDeg.yaw;
    const gy = vp.h / this.config.spanDeg.pitch;
    const n = this.neutral ?? { yaw: 0, pitch: 0 };
    return { a: [vp.w / 2 + gx * n.yaw, -gx, 0], b: [vp.h / 2 + gy * n.pitch, 0, -gy] };
  }

  /**
   * Make the median pose of the last recenterWindowMs map to the viewport centre and clear the
   * drift offset. With a calibration, only its translation terms (a0, b0) change, so the fitted
   * gains survive posture drift. Returns false while the face is lost or too few frames exist.
   */
  recenter(vp: Viewport): boolean {
    if (this.isLost || this.lastFaceT === null) return false;
    const m = this.medianPose(this.lastFaceT, this.config.recenterWindowMs);
    if (!m) return false;
    if (this.calib) {
      const q = applyAffine(this.calib, m.yaw, m.pitch);
      this.calib = {
        a: [this.calib.a[0] + vp.w / 2 - q.x, this.calib.a[1], this.calib.a[2]],
        b: [this.calib.b[0] + vp.h / 2 - q.y, this.calib.b[1], this.calib.b[2]],
      };
    }
    this.setNeutral(m, 'recenter');
    this.offset = { x: 0, y: 0 };
    return true;
  }

  applyOffset(dx: number, dy: number): void {
    this.offset = { x: this.offset.x + dx, y: this.offset.y + dy };
  }

  // -- calibration ----------------------------------------------------------

  beginCalibration(): void {
    this.calibrating = true;
    this.attempts = [];
    this.window = null;
  }

  beginPoint(target: Point, t: number): void {
    if (!this.calibrating) throw new Error('beginPoint() called outside beginCalibration()/finishCalibration()');
    this.window = new SampleWindow(target, t, this.config.calibDiscardMs);
    this.windowYaw = [];
    this.windowPitch = [];
  }

  endPoint(): CalibrationPointResult {
    if (!this.window) throw new Error('endPoint() called without beginPoint()');
    const result = this.window.result();
    this.attempts.push({
      target: { ...this.window.target },
      n: result.n,
      yawDeg: median(this.windowYaw),
      pitchDeg: median(this.windowPitch),
    });
    this.window = null;
    return result;
  }

  finishCalibration(vp: Viewport): CalibrationOutcome {
    const c = this.config;
    const usable = latestUsablePerTarget(this.attempts, c.minPointSamples);
    const attempts = this.attempts.length;
    this.calibrating = false;
    this.window = null;
    this.attempts = [];
    const base = {
      method: 'affine-least-squares',
      input: 'per-point median raw yaw/pitch (deg)',
      attempts,
      usablePoints: usable.length,
      discardMs: c.calibDiscardMs,
      minPointSamples: c.minPointSamples,
      viewport: { ...vp },
    };
    const points = usable.map((a) => ({ target: a.target, yawDeg: a.yawDeg, pitchDeg: a.pitchDeg, n: a.n }));
    if (usable.length < c.minCalibPoints) {
      return {
        ok: false,
        summary: {
          ...base,
          points,
          reason: `only ${usable.length} of the required ${c.minCalibPoints} points had at least ${c.minPointSamples} tracked frames`,
        },
      };
    }
    const fit = fitAffine(usable.map((a) => ({ u: a.yawDeg, v: a.pitchDeg, x: a.target.x, y: a.target.y })));
    if (!fit) {
      return {
        ok: false,
        summary: { ...base, points, reason: 'the head poses did not vary along both axes (degenerate fit)' },
      };
    }
    const { a, b } = fit.coeffs;
    this.calib = { a: [...a], b: [...b] };
    this.calibViewport = { ...vp };
    this.offset = { x: 0, y: 0 };
    return {
      ok: true,
      summary: {
        ...base,
        coefficients: { a: [...a], b: [...b] },
        rmsResidualPx: fit.rmsResidual,
        points: points.map((p, i) => ({ ...p, residualPx: fit.residuals[i] })),
        gainPxPerDeg: { x: -a[1], y: -b[2] },
        // Expected: turning left (yaw+) moves left, looking up (pitch+) moves up.
        signsAsExpected: a[1] < 0 && b[2] < 0,
      },
    };
  }

  cancelCalibration(): void {
    this.calibrating = false;
    this.window = null;
    this.attempts = [];
  }

  resetCalibration(): void {
    this.cancelCalibration();
    this.calib = null;
    this.calibViewport = null;
    this.offset = { x: 0, y: 0 };
  }

  // -- diagnostics ----------------------------------------------------------

  pose(): HeadPoseSnapshot | null {
    return this.snapshot ? { ...this.snapshot } : null;
  }

  describe(vp: Viewport): Record<string, unknown> {
    const m = this.mapping(vp);
    return {
      calibrated: this.calibrated,
      coefficients: { a: [...m.a], b: [...m.b] },
      calibViewport: this.calibViewport,
      neutral: this.neutral,
      neutralSource: this.neutralSource,
      offset: { ...this.offset },
      defaultSpanDeg: { ...this.config.spanDeg },
      filter: { space: 'deg', ...this.config.filter },
      faceLostMs: this.config.faceLostMs,
      lost: this.isLost,
    };
  }

  // -- internals ------------------------------------------------------------

  private toScreen(map: AffineCoeffs, yaw: number, pitch: number, vp: Viewport): Point {
    const q = applyAffine(map, yaw, pitch);
    return { x: clamp(q.x + this.offset.x, 0, vp.w), y: clamp(q.y + this.offset.y, 0, vp.h) };
  }

  private pushHistory(rec: PoseRecord): void {
    this.history.push(rec);
    const keepMs = Math.max(this.config.recenterWindowMs, this.config.autoNeutralMs) + 250;
    let drop = 0;
    while (drop < this.history.length && this.history[drop].t < rec.t - keepMs) drop++;
    if (drop > 0) this.history.splice(0, drop);
  }

  private medianPose(tEnd: number, windowMs: number): { yaw: number; pitch: number } | null {
    const xs = this.history.filter((h) => h.t >= tEnd - windowMs && h.t <= tEnd);
    if (xs.length < this.config.minPointSamples) return null;
    return { yaw: median(xs.map((h) => h.yaw)), pitch: median(xs.map((h) => h.pitch)) };
  }

  private setNeutral(n: { yaw: number; pitch: number }, source: NeutralSource): void {
    this.neutral = { ...n };
    this.neutralSource = source;
  }
}
