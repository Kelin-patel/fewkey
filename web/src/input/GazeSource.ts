/**
 * Webcam gaze with WebEyeTrack (webeyetrack@0.0.2), ARCHITECTURE §5 and
 * docs/research/webeyetrack.md §1.6 / §4.
 *
 *  - The library runs in OUR module worker (gaze/wet.worker.ts; never WebEyeTrackProxy).
 *  - Frames: CameraHub → ImageData (≤ 640 px wide, unmirrored), stamped with the epoch clock
 *    `performance.timeOrigin + captureTime` that both threads share. A frame is sent only after
 *    the previous result came back (back-pressure), with its pixel buffer transferred. The output
 *    rate is therefore 1 / pipeline latency (≈14 Hz measured in the research build).
 *  - The library's Kalman filter is replaced by the identity; smoothing is a 1€ filter in px on
 *    this thread (gaze/gazePointer.ts).
 *  - The first `warmupFrames` results are dropped. The first frame takes 3–4 s while shaders
 *    compile. start() resolves once warm-up is done. Init plus warm-up must finish within
 *    initTimeoutMs, otherwise status 'error'.
 *  - Calibration: beginPoint/endPoint mark time windows. At each endPoint, the worker picks the
 *    window's central sample from its short ring buffer (eye patches are ~256 KB each, so samples
 *    are not kept for the whole run). finishCalibration() then makes ONE adapt() call with all
 *    usable points (stepsInner 10, innerLR 1e-4 by default). Every calibration replaces the
 *    previous one. The adapted model lives in the worker, so stop() (or an error) discards the
 *    calibration: after a restart the status is 'needs-calibration' again.
 *
 * Network: BlazeGaze weights come from `${origin}/web/model.json` (web/public/web/). MediaPipe's
 * WASM and face model come from cdn.jsdelivr.net and storage.googleapis.com, hardcoded in the
 * library. THE GAZE CHANNEL NEEDS INTERNET ACCESS.
 */
import type { CalibrationPointResult, Point } from '../core/types.ts';
import type { CalibratableSource, CalibrationOutcome } from './calibratable.ts';
import { median, trimmedMean, type Viewport } from './calibrationMath.ts';
import { cameraHub, describeCameraError, type CameraFrameInfo } from './camera.ts';
import { GazePointer, type GazePointerConfig } from './gaze/gazePointer.ts';
import type { CalibratedMsg, FromWorker, GazeMsg, ResetDoneMsg, ToWorker } from './gaze/messages.ts';
import { BaseSource } from './sourceBase.ts';

export interface GazeSourceOptions {
  /** Filter / validity / calibration-window settings (see DEFAULT_GAZE_POINTER_CONFIG). */
  pointer?: Partial<GazePointerConfig>;
  /** WebEyeTrack maxPoints (adapt() batches kept). Default 20. */
  maxPoints?: number;
  /** Adam steps per adapt(). Default 10 (WebEyeTrack demo; the paper uses 5). */
  stepsInner?: number;
  /** Adam learning rate for adapt(). Default 1e-4 (demo; the paper uses 1e-5). */
  innerLR?: number;
  /** Results dropped after start. Default 5. */
  warmupFrames?: number;
  /** Worker init + warm-up deadline (ms). Default 20 000. */
  initTimeoutMs?: number;
  /** A frame without a result for this long means the worker hung (ms). Default 10 000. */
  stallTimeoutMs?: number;
  /** Deadline for adapt() / reset in the worker (ms). Default 60 000. */
  requestTimeoutMs?: number;
  /** Calibration fails with fewer usable points. Default 5. */
  minCalibPoints?: number;
  /** Frames are downscaled to at most this width (px). Default 640. */
  frameWidth?: number;
  /** Bound on how far back the worker keeps calibration samples (ms). Default 4000. */
  ringMs?: number;
  /** Report 'error' after this many consecutive failed frames. Default 30. */
  maxConsecutiveErrors?: number;
}

/** Hardcoded asset locations inside webeyetrack@0.0.2 (for logs and error messages). */
const LIBRARY_ASSETS = {
  blazeGaze: '/web/model.json',
  mediapipeWasm: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.3/wasm',
  faceModel:
    'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
};

const NETWORK_HINT =
  'WebEyeTrack loads MediaPipe from cdn.jsdelivr.net and storage.googleapis.com (internet access needed) ' +
  `and the BlazeGaze weights from ${LIBRARY_ASSETS.blazeGaze} (web/public/web/).`;

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function viewport(): Viewport {
  return { w: window.innerWidth, h: window.innerHeight };
}

interface Pending {
  resolve(msg: CalibratedMsg | ResetDoneMsg): void;
  reject(err: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

export class GazeSource extends BaseSource implements CalibratableSource {
  readonly kind = 'gaze' as const;

  private readonly opts: Required<Omit<GazeSourceOptions, 'pointer'>>;
  private readonly pointer: GazePointer;

  private gen = 0;
  private startPromise: Promise<void> | null = null;
  private startWaiter: { resolve(): void; reject(err: Error): void } | null = null;
  private running = false;
  private cameraLeased = false;
  private worker: Worker | null = null;
  private unsubFrame: (() => void) | null = null;
  private unsubCamera: (() => void) | null = null;
  private initTimer: ReturnType<typeof setTimeout> | null = null;
  private stallTimer: ReturnType<typeof setInterval> | null = null;

  private workerReady = false;
  private warmupLeft = 0;
  private inFlight = false;
  private inFlightSince = 0;
  private consecutiveErrors = 0;
  private reqSeq = 0;
  private readonly pending = new Map<number, Pending>();
  private calibrated = false;
  private readonly picks = new Map<number, { candidates: number; pred: [number, number] | null }>();

  private initMs: number | null = null;
  private framesSent = 0;
  private framesDropped = 0;
  private results = 0;
  private resultTimes: number[] = [];
  private stepMs: number[] = [];
  private roundTripMs: number[] = [];
  private distCm: number[] = [];
  private lastDurations: Record<string, number> | null = null;

  constructor(opts: GazeSourceOptions = {}) {
    super();
    this.opts = {
      maxPoints: opts.maxPoints ?? 20,
      stepsInner: opts.stepsInner ?? 10,
      innerLR: opts.innerLR ?? 1e-4,
      warmupFrames: opts.warmupFrames ?? 5,
      initTimeoutMs: opts.initTimeoutMs ?? 20_000,
      stallTimeoutMs: opts.stallTimeoutMs ?? 10_000,
      requestTimeoutMs: opts.requestTimeoutMs ?? 60_000,
      minCalibPoints: opts.minCalibPoints ?? 5,
      frameWidth: opts.frameWidth ?? 640,
      ringMs: opts.ringMs ?? 4000,
      maxConsecutiveErrors: opts.maxConsecutiveErrors ?? 30,
    };
    this.pointer = new GazePointer(opts.pointer);
  }

  // -- lifecycle --------------------------------------------------------------

  /**
   * Open the camera, start the worker, load WebEyeTrack and process the warm-up frames.
   * Rejects (status 'error' with a readable detail) on camera, worker, model or timeout failure.
   */
  start(): Promise<void> {
    if (this.running) return Promise.resolve();
    if (!this.startPromise) {
      const p = this.doStart(this.gen);
      this.startPromise = p;
      const clear = () => {
        if (this.startPromise === p) this.startPromise = null;
      };
      p.then(clear, clear);
    }
    return this.startPromise;
  }

  stop(): void {
    this.gen++;
    this.startPromise = null; // a start() right after stop() (StrictMode) must start afresh
    this.teardown(new Error('gaze source stopped'));
    this.settleStart();
    this.setStatus('idle');
  }

  private async doStart(gen: number): Promise<void> {
    this.setStatus('starting');
    this.cameraLeased = true;
    try {
      await cameraHub.acquire();
    } catch (err) {
      if (gen !== this.gen) return;
      throw this.fail(describeCameraError(err));
    }
    if (gen !== this.gen) return;

    let worker: Worker;
    try {
      worker = new Worker(new URL('./gaze/wet.worker.ts', import.meta.url), { type: 'module' });
    } catch (err) {
      throw this.fail(`The gaze worker could not be created: ${errorText(err)}`);
    }
    this.worker = worker;
    worker.onmessage = (e: MessageEvent<FromWorker>) => this.onWorkerMessage(e.data);
    worker.onerror = (e: ErrorEvent) => {
      e.preventDefault();
      this.fail(`The gaze worker crashed: ${e.message || 'script error (see the browser console)'}`);
    };
    worker.onmessageerror = () => this.fail('A message from the gaze worker could not be decoded.');
    this.unsubCamera = cameraHub.onState((state, detail) => {
      if (state === 'error') this.fail(detail ?? 'The camera failed.');
    });

    this.workerReady = false;
    this.warmupLeft = this.opts.warmupFrames;
    this.consecutiveErrors = 0;
    const ready = new Promise<void>((resolve, reject) => {
      this.startWaiter = { resolve, reject };
    });
    this.initTimer = setTimeout(() => {
      const s = this.opts.initTimeoutMs / 1000;
      const warm = this.opts.warmupFrames - this.warmupLeft;
      this.fail(
        this.workerReady
          ? `WebEyeTrack loaded, but only ${warm} of ${this.opts.warmupFrames} warm-up frames were processed within ${s} s ` +
              `(${this.framesSent} camera frames sent). Check that the camera delivers video and that this tab is in the foreground.`
          : `WebEyeTrack did not finish loading within ${s} s. ${NETWORK_HINT}`,
      );
    }, this.opts.initTimeoutMs);
    this.post({ type: 'init', maxPoints: this.opts.maxPoints, disableKalman: true, ringMs: this.opts.ringMs });
    await ready;
  }

  /**
   * Release worker, camera, timers and listeners; reject outstanding requests with `reason`.
   * The calibration lives in the worker's adapted model, so it is lost with the worker: a
   * restarted source needs calibrating again, and the drift offset belonged to the old model.
   */
  private teardown(reason: Error): void {
    this.running = false;
    this.inFlight = false;
    this.calibrated = false;
    this.pointer.resetOffset();
    if (this.initTimer !== null) clearTimeout(this.initTimer);
    this.initTimer = null;
    if (this.stallTimer !== null) clearInterval(this.stallTimer);
    this.stallTimer = null;
    this.unsubFrame?.();
    this.unsubFrame = null;
    this.unsubCamera?.();
    this.unsubCamera = null;
    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker.onmessageerror = null;
      this.worker.terminate();
      this.worker = null;
    }
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(reason);
    }
    this.pending.clear();
    if (this.cameraLeased) {
      this.cameraLeased = false;
      cameraHub.release();
    }
  }

  private settleStart(err?: Error): void {
    const w = this.startWaiter;
    this.startWaiter = null;
    if (!w) return;
    if (err) w.reject(err);
    else w.resolve();
  }

  /** Enter the error state with a readable detail; returns an Error for start() to reject with. */
  private fail(detail: string): Error {
    const err = new Error(detail);
    this.gen++;
    this.startPromise = null;
    this.teardown(err);
    this.setStatus('error', detail);
    this.settleStart(err);
    return err;
  }

  private post(msg: ToWorker, transfer: Transferable[] = []): void {
    this.worker?.postMessage(msg, transfer);
  }

  // -- frames and results ---------------------------------------------------------

  private readonly onFrame = (_video: HTMLVideoElement, info: CameraFrameInfo) => {
    if (!this.worker) return;
    if (this.inFlight) {
      this.framesDropped++;
      return;
    }
    const img = cameraHub.grabImageData(this.opts.frameWidth);
    if (!img) return;
    this.inFlight = true;
    this.inFlightSince = performance.now();
    this.framesSent++;
    this.post({ type: 'frame', frame: img, t: performance.timeOrigin + info.captureTime }, [img.data.buffer]);
  };

  private onWorkerMessage(msg: FromWorker): void {
    switch (msg.type) {
      case 'ready':
        this.workerReady = true;
        this.initMs = msg.initMs;
        this.unsubFrame = cameraHub.onFrame(this.onFrame);
        break;
      case 'gaze':
        this.onResult(msg);
        break;
      case 'frame-error':
        this.onFrameError(msg.t, msg.message);
        break;
      case 'point-picked':
        this.picks.set(msg.id, { candidates: msg.candidates, pred: msg.pred });
        break;
      case 'calibrated':
      case 'reset-done': {
        const p = this.pending.get(msg.reqId);
        if (p) {
          clearTimeout(p.timer);
          this.pending.delete(msg.reqId);
          this.restartInFlightClock();
          p.resolve(msg);
        }
        break;
      }
      case 'error':
        this.fail(
          msg.stage === 'init'
            ? `WebEyeTrack failed to initialise: ${msg.message}. ${NETWORK_HINT}`
            : `The gaze worker failed: ${msg.message}`,
        );
        break;
    }
  }

  /**
   * The worker handles messages in order, so a frame posted during adapt()/reset waits behind
   * it. The stall watchdog pauses while a request is pending; when the request ends, the queued
   * frame's wait starts now, or a request longer than stallTimeoutMs would look like a hang.
   */
  private restartInFlightClock(): void {
    if (this.inFlight) this.inFlightSince = performance.now();
  }

  private frameDone(): void {
    if (this.inFlight) this.roundTripMs.push(performance.now() - this.inFlightSince);
    if (this.roundTripMs.length > 300) this.roundTripMs.shift();
    this.inFlight = false;
  }

  private onResult(msg: GazeMsg): void {
    this.frameDone();
    this.consecutiveErrors = 0;
    if (this.warmupLeft > 0) {
      this.warmupLeft--;
      if (this.warmupLeft === 0) this.onWarm();
      return;
    }
    const t = msg.t - performance.timeOrigin;
    this.results++;
    this.resultTimes.push(t);
    while (this.resultTimes.length > 0 && this.resultTimes[0] < t - 2000) this.resultTimes.shift();
    this.stepMs.push(msg.stepMs);
    if (this.stepMs.length > 300) this.stepMs.shift();
    if (msg.distCm !== null) {
      this.distCm.push(msg.distCm);
      if (this.distCm.length > 60) this.distCm.shift();
    }
    this.lastDurations = msg.durations;
    this.emitSample(this.pointer.update({ t, nx: msg.nx, ny: msg.ny, face: msg.face, open: msg.open }, viewport()));
    this.refreshStatus();
  }

  private onFrameError(tEpoch: number, message: string): void {
    this.frameDone();
    this.consecutiveErrors++;
    if (this.consecutiveErrors === 1) console.warn('[gaze] frame failed:', message);
    if (this.consecutiveErrors >= this.opts.maxConsecutiveErrors) {
      this.fail(`WebEyeTrack failed on ${this.consecutiveErrors} consecutive frames: ${message}`);
      return;
    }
    if (this.running) {
      const t = tEpoch - performance.timeOrigin;
      this.emitSample(this.pointer.update({ t, nx: 0, ny: 0, face: false, open: false }, viewport()));
      this.refreshStatus();
    }
  }

  private onWarm(): void {
    if (this.initTimer !== null) clearTimeout(this.initTimer);
    this.initTimer = null;
    this.running = true;
    this.stallTimer = setInterval(() => {
      const busy = this.pending.size > 0; // adapt()/reset block the worker
      if (this.inFlight && !busy && performance.now() - this.inFlightSince > this.opts.stallTimeoutMs) {
        this.fail(`The gaze worker stopped responding (no result for ${this.opts.stallTimeoutMs / 1000} s).`);
      }
    }, 1000);
    this.setStatus(this.calibrated ? 'ready' : 'needs-calibration');
    this.settleStart();
  }

  private refreshStatus(): void {
    if (!this.running) return;
    if (this.pointer.lost) this.setStatus('lost', 'Face not detected');
    else this.setStatus(this.calibrated ? 'ready' : 'needs-calibration');
  }

  private request(msg: ToWorker & { reqId: number }): Promise<CalibratedMsg | ResetDoneMsg> {
    return new Promise((resolve, reject) => {
      if (!this.worker) {
        reject(new Error('the gaze tracker is not running'));
        return;
      }
      const timer = setTimeout(() => {
        this.pending.delete(msg.reqId);
        this.restartInFlightClock();
        reject(new Error(`the gaze worker did not answer '${msg.type}' within ${this.opts.requestTimeoutMs / 1000} s`));
      }, this.opts.requestTimeoutMs);
      this.pending.set(msg.reqId, { resolve, reject, timer });
      this.post(msg);
    });
  }

  // -- PointerSource ------------------------------------------------------------

  applyOffset(dx: number, dy: number): void {
    this.pointer.applyOffset(dx, dy);
  }

  info(): Record<string, unknown> {
    const rt = this.resultTimes;
    const origin = typeof location !== 'undefined' ? location.origin : '';
    return {
      kind: this.kind,
      tracker: 'webeyetrack@0.0.2 (own module worker)',
      status: this.status(),
      statusDetail: this.statusMessage(),
      fps: rt.length > 1 ? ((rt.length - 1) * 1000) / (rt[rt.length - 1] - rt[0]) : 0,
      results: this.results,
      framesSent: this.framesSent,
      framesDroppedBackpressure: this.framesDropped,
      frameWidth: this.opts.frameWidth,
      initMs: this.initMs,
      workerStepMsTrimmed: this.stepMs.length ? trimmedMean(this.stepMs) : null,
      roundTripMsTrimmed: this.roundTripMs.length ? trimmedMean(this.roundTripMs) : null,
      lastStageMs: this.lastDurations,
      faceDistanceCmMedian: this.distCm.length ? median(this.distCm) : null,
      kalman: 'disabled (identity)',
      calibrated: this.calibrated,
      calibration: {
        stepsInner: this.opts.stepsInner,
        innerLR: this.opts.innerLR,
        maxPoints: this.opts.maxPoints,
        discardMs: this.pointer.config.calibDiscardMs,
        minPointSamples: this.pointer.config.minPointSamples,
        minCalibPoints: this.opts.minCalibPoints,
      },
      ...this.pointer.describe(),
      assets: { ...LIBRARY_ASSETS, blazeGaze: `${origin}${LIBRARY_ASSETS.blazeGaze}` },
      camera: cameraHub.info(),
    };
  }

  // -- CalibratableSource -------------------------------------------------------

  beginCalibration(): void {
    this.pointer.beginCalibration();
    this.picks.clear();
    this.post({ type: 'calib-begin' });
  }

  beginPoint(target: Point): void {
    this.pointer.beginPoint(target, performance.now());
  }

  endPoint(): CalibrationPointResult {
    const w = this.pointer.endPoint(performance.now());
    const vp = viewport();
    this.post({
      type: 'calib-point',
      id: w.id,
      t0: performance.timeOrigin + w.tCollect,
      t1: performance.timeOrigin + w.tEnd,
      target: [w.target.x / vp.w - 0.5, w.target.y / vp.h - 0.5],
    });
    return w.result;
  }

  async finishCalibration(): Promise<CalibrationOutcome> {
    const { attempts, usable } = this.pointer.finishCalibration();
    const base = {
      method: 'webeyetrack-adapt',
      selection: 'per point, the sample closest to the mean prediction',
      stepsInner: this.opts.stepsInner,
      innerLR: this.opts.innerLR,
      maxPoints: this.opts.maxPoints,
      discardMs: this.pointer.config.calibDiscardMs,
      minPointSamples: this.pointer.config.minPointSamples,
      attempts,
      usablePoints: usable.length,
      viewport: viewport(),
    };
    const points = () =>
      usable.map((w) => ({ target: w.target, n: w.result.n, preCalErrPx: w.result.errPx, ...this.picks.get(w.id) }));
    if (!this.running) {
      this.post({ type: 'calib-cancel' });
      return { ok: false, summary: { ...base, reason: 'the gaze tracker is not running' } };
    }
    if (usable.length < this.opts.minCalibPoints) {
      this.post({ type: 'calib-cancel' });
      return {
        ok: false,
        summary: {
          ...base,
          points: points(),
          reason: `only ${usable.length} of the required ${this.opts.minCalibPoints} points had at least ${this.pointer.config.minPointSamples} valid samples`,
        },
      };
    }
    try {
      const reqId = ++this.reqSeq;
      const reply = (await this.request({
        type: 'calibrate',
        reqId,
        ids: usable.map((w) => w.id),
        stepsInner: this.opts.stepsInner,
        innerLR: this.opts.innerLR,
        minPoints: this.opts.minCalibPoints,
      })) as CalibratedMsg;
      const summary = {
        ...base,
        points: points(),
        used: reply.used,
        missing: reply.missing,
        adaptMs: reply.adaptMs,
        replacedPrevious: reply.resetFirst,
      };
      if (!reply.ok) return { ok: false, summary: { ...summary, reason: reply.error ?? 'adapt() failed' } };
      this.calibrated = true;
      this.pointer.resetOffset();
      this.refreshStatus();
      return { ok: true, summary };
    } catch (err) {
      return { ok: false, summary: { ...base, points: points(), reason: errorText(err) } };
    }
  }

  cancelCalibration(): void {
    this.pointer.cancelCalibration();
    this.post({ type: 'calib-cancel' });
  }

  /** Return to the uncalibrated model. Runs asynchronously in the worker; failure → status 'error'. */
  resetCalibration(): void {
    this.pointer.cancelCalibration();
    this.pointer.resetOffset();
    this.calibrated = false;
    this.refreshStatus();
    if (!this.worker) return;
    const reqId = ++this.reqSeq;
    this.request({ type: 'reset', reqId }).then(
      (reply) => {
        if (!reply.ok) this.fail(`Resetting the gaze calibration failed: ${reply.error ?? 'unknown error'}`);
      },
      (err: unknown) => {
        if (this.worker) this.fail(`Resetting the gaze calibration failed: ${errorText(err)}`);
      },
    );
  }
}
