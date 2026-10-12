/**
 * Logic of the WebEyeTrack worker, kept free of the 2.7 MB library import so it can be unit-tested
 * with a fake tracker. gaze/wet.worker.ts wires it to the real `WebEyeTrack` and to postMessage.
 *
 * Messages must be handled strictly in arrival order (the worker serialises them). Then, when a
 * `calib-point` arrives, every frame captured inside its window has already been processed, and
 * `calibrate` sees every pick.
 *
 * Library internals touched (webeyetrack@0.0.2; docs/research/webeyetrack.md §1.6–1.7):
 *  - `kalmanFilter.step` is replaced by the identity. The library's filter overshoots by ~16 %,
 *    and GazeSource smooths with a 1€ filter instead.
 *  - Recalibration: `adapt()` stacks every batch it has seen (up to maxPoints). To make a new
 *    calibration REPLACE the previous one, the stored support set and affine matrix are disposed
 *    and the BlazeGaze weights are reloaded before adapting again. 0.0.2 has no public API for
 *    this. If the internals differ, an explicit error is reported; nothing is silently skipped.
 */
import type { Point } from '../../core/types.ts';
import { centralIndex } from '../calibrationMath.ts';
import type { CalibPointMsg, CalibrateMsg, FrameMsg, FromWorker, InitMsg, ResetMsg, ToWorker } from './messages.ts';

/** The subset of webeyetrack's GazeResult used here. */
export interface GazeResultLike {
  facialLandmarks: readonly unknown[];
  eyePatch: ImageData;
  headVector: number[];
  faceOrigin3D: number[];
  gazeState: 'open' | 'closed';
  normPog: number[];
  durations: Record<string, number>;
}

/** The subset of webeyetrack's WebEyeTrack class used here. */
export interface TrackerLike {
  initialize(): Promise<void>;
  step(frame: ImageData, timestamp: number): Promise<GazeResultLike>;
  /** Synchronous in 0.0.2, async on the library's main branch. */
  adapt(
    eyePatches: ImageData[],
    headVectors: number[][],
    faceOrigins3D: number[][],
    normPogs: number[][],
    stepsInner?: number,
    innerLR?: number,
    ptType?: 'calib' | 'click',
  ): void | Promise<void>;
}

interface Disposable {
  dispose(): void;
}

/** Private fields of WebEyeTrack 0.0.2 that we replace or reset. */
interface TrackerInternals {
  kalmanFilter?: { step(z: number[]): number[] };
  affineMatrix?: Disposable | null;
  calibData?: {
    supportX: { eyePatches: Disposable; headVectors: Disposable; faceOrigins3D: Disposable }[];
    supportY: Disposable[];
    timestamps: number[];
    ptType: string[];
  };
  blazeGaze?: { model?: Disposable | null; loadModel(): Promise<void> };
}

export interface WetCoreDeps {
  createTracker(maxPoints: number): TrackerLike;
  post(msg: FromWorker): void;
  /** Monotonic clock for durations (performance.now). */
  now(): number;
}

interface RingEntry {
  t: number;
  pred: Point;
  r: GazeResultLike;
}

interface Pick {
  target: [number, number];
  r: GazeResultLike;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class WetWorkerCore {
  private readonly deps: WetCoreDeps;
  private tracker: TrackerLike | null = null;
  private ringMs = 4000;
  private collecting = false;
  private ring: RingEntry[] = [];
  private readonly picks = new Map<number, Pick>();
  /** The model has been adapted since load or reset. */
  private adapted = false;

  constructor(deps: WetCoreDeps) {
    this.deps = deps;
  }

  async handle(msg: ToWorker): Promise<void> {
    switch (msg.type) {
      case 'init':
        return this.init(msg);
      case 'frame':
        return this.frame(msg);
      case 'calib-begin':
        this.collecting = true;
        this.ring = [];
        this.picks.clear();
        return;
      case 'calib-point':
        return this.pickPoint(msg);
      case 'calibrate':
        return this.calibrate(msg);
      case 'calib-cancel':
        this.endCollection();
        return;
      case 'reset':
        return this.reset(msg);
    }
  }

  private async init(msg: InitMsg): Promise<void> {
    const t0 = this.deps.now();
    try {
      const tracker = this.deps.createTracker(msg.maxPoints);
      await tracker.initialize();
      if (msg.disableKalman) {
        const internals = tracker as unknown as TrackerInternals;
        if (typeof internals.kalmanFilter?.step !== 'function') {
          throw new Error('cannot disable the Kalman filter: WebEyeTrack internals differ from webeyetrack@0.0.2');
        }
        internals.kalmanFilter = { step: (z: number[]) => z };
      }
      this.tracker = tracker;
      this.ringMs = msg.ringMs;
      this.deps.post({
        type: 'ready',
        initMs: this.deps.now() - t0,
        maxPoints: msg.maxPoints,
        kalmanDisabled: msg.disableKalman,
      });
    } catch (err) {
      this.deps.post({ type: 'error', stage: 'init', message: errorText(err) });
    }
  }

  private async frame(msg: FrameMsg): Promise<void> {
    if (!this.tracker) {
      this.deps.post({ type: 'frame-error', t: msg.t, message: 'tracker not initialised' });
      return;
    }
    const t0 = this.deps.now();
    try {
      const r = await this.tracker.step(msg.frame, msg.t);
      const face = r.facialLandmarks.length > 0;
      const open = r.gazeState === 'open';
      const [nx, ny] = r.normPog;
      if (this.collecting && face && open) {
        this.ring.push({ t: msg.t, pred: { x: nx, y: ny }, r });
        let drop = 0;
        while (drop < this.ring.length && this.ring[drop].t < msg.t - this.ringMs) drop++;
        if (drop > 0) this.ring.splice(0, drop);
      }
      this.deps.post({
        type: 'gaze',
        t: msg.t,
        nx,
        ny,
        face,
        open,
        distCm: face ? (r.faceOrigin3D[2] ?? null) : null,
        durations: r.durations,
        stepMs: this.deps.now() - t0,
      });
    } catch (err) {
      this.deps.post({ type: 'frame-error', t: msg.t, message: errorText(err) });
    }
  }

  /** Keep the window's sample closest to its mean prediction (WebEyeTrack demo procedure). */
  private pickPoint(msg: CalibPointMsg): void {
    const cands = this.ring.filter((e) => e.t >= msg.t0 && e.t <= msg.t1);
    const i = centralIndex(cands.map((c) => c.pred));
    let pred: [number, number] | null = null;
    if (i >= 0) {
      this.picks.set(msg.id, { target: msg.target, r: cands[i].r });
      pred = [cands[i].pred.x, cands[i].pred.y];
    } else {
      this.picks.delete(msg.id);
    }
    // Later windows start after this one ends; the eye patches are ~256 KB each.
    this.ring = this.ring.filter((e) => e.t > msg.t1);
    this.deps.post({ type: 'point-picked', id: msg.id, candidates: cands.length, pred });
  }

  private async calibrate(msg: CalibrateMsg): Promise<void> {
    const t0 = this.deps.now();
    const used = msg.ids.filter((id) => this.picks.has(id));
    const missing = msg.ids.filter((id) => !this.picks.has(id));
    const reply = (ok: boolean, resetFirst: boolean, error?: string) =>
      this.deps.post({
        type: 'calibrated',
        reqId: msg.reqId,
        ok,
        used: ok ? used.length : 0,
        missing,
        adaptMs: this.deps.now() - t0,
        resetFirst,
        ...(error !== undefined ? { error } : {}),
      });
    try {
      if (!this.tracker) return reply(false, false, 'tracker not initialised');
      if (used.length < msg.minPoints) {
        return reply(false, false, `only ${used.length} points had a usable sample (at least ${msg.minPoints} needed)`);
      }
      const resetFirst = this.adapted;
      if (resetFirst) await this.resetModel();
      const picks = used.map((id) => this.picks.get(id)!);
      // Set before adapting: a failed adapt() may already have stored the batch, so the next
      // calibration must start from clean weights either way.
      this.adapted = true;
      await this.tracker.adapt(
        picks.map((p) => p.r.eyePatch),
        picks.map((p) => p.r.headVector),
        picks.map((p) => p.r.faceOrigin3D),
        picks.map((p) => p.target),
        msg.stepsInner,
        msg.innerLR,
        'calib',
      );
      reply(true, resetFirst);
    } catch (err) {
      reply(false, false, errorText(err));
    } finally {
      this.endCollection();
    }
  }

  private async reset(msg: ResetMsg): Promise<void> {
    this.endCollection();
    try {
      if (this.adapted) await this.resetModel();
      this.deps.post({ type: 'reset-done', reqId: msg.reqId, ok: true });
    } catch (err) {
      this.deps.post({ type: 'reset-done', reqId: msg.reqId, ok: false, error: errorText(err) });
    }
  }

  /** Dispose the stored calibration batches and reload the pristine BlazeGaze weights. */
  private async resetModel(): Promise<void> {
    const t = this.tracker as unknown as TrackerInternals;
    if (!t.calibData || typeof t.blazeGaze?.loadModel !== 'function') {
      throw new Error('cannot reset the calibration: WebEyeTrack internals differ from webeyetrack@0.0.2');
    }
    for (const s of t.calibData.supportX) {
      s.eyePatches.dispose();
      s.headVectors.dispose();
      s.faceOrigins3D.dispose();
    }
    for (const y of t.calibData.supportY) y.dispose();
    t.calibData = { supportX: [], supportY: [], timestamps: [], ptType: [] };
    t.affineMatrix?.dispose();
    t.affineMatrix = null;
    const oldModel = t.blazeGaze.model;
    await t.blazeGaze.loadModel();
    // Only now are the weights pristine. If the reload failed, the adapted weights are still in
    // use, so the next calibration or reset must try again.
    this.adapted = false;
    oldModel?.dispose();
  }

  private endCollection(): void {
    this.collecting = false;
    this.ring = [];
    this.picks.clear();
  }
}
