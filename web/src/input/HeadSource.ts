/**
 * Head pointing with MediaPipe FaceLandmarker (`@mediapipe/tasks-vision@1.0.1`), ARCHITECTURE §5.
 *
 *  - WASM is self-hosted at `${BASE_URL}mediapipe/wasm` (copied from node_modules by
 *    scripts/copy-assets.mjs on `npm run dev` / `npm run build`). The model is at
 *    `${BASE_URL}models/face_landmarker.task`. Head pointing therefore works offline.
 *  - VIDEO running mode, 1 face, facial transformation matrix on, blendshapes off. The GPU
 *    delegate is tried first. If it cannot be created, or its first detectForVideo() throws,
 *    the landmarker is recreated on CPU.
 *  - Runs on the main thread, once per camera frame (requestVideoFrameCallback via CameraHub).
 *    detectForVideo() gets the raw, unmirrored <video> and strictly increasing integer
 *    timestamps (a repeated timestamp makes MediaPipe throw "Packet timestamp mismatch").
 *  - Pose → pointer (filtering, mapping, face-lost handling, calibration) lives in HeadPointer.
 *
 * Privacy note (docs/research/mediapipe-head.md §8.7): tasks-vision posts usage metrics (no
 * images) to Google; mention it in the consent form or block it with a CSP.
 */
import type { FaceLandmarker, FaceLandmarkerOptions } from '@mediapipe/tasks-vision';
import type { CalibrationPointResult, Point } from '../core/types.ts';
import type { CalibratableSource, CalibrationOutcome, Recenterable } from './calibratable.ts';
import { trimmedMean, type Viewport } from './calibrationMath.ts';
import { cameraHub, describeCameraError, type CameraFrameInfo } from './camera.ts';
import { poseFromMatrix } from './headPose.ts';
import { HeadPointer, type HeadPointerConfig, type HeadPoseSnapshot } from './headPointer.ts';
import { BaseSource } from './sourceBase.ts';

export type Delegate = 'GPU' | 'CPU';

export interface HeadSourceOptions {
  /** Directory holding vision_wasm_internal.{js,wasm}. Default `${BASE_URL}mediapipe/wasm`. */
  wasmBase?: string;
  /** FaceLandmarker model. Default `${BASE_URL}models/face_landmarker.task`. */
  modelPath?: string;
  /** Delegate to try first. Default 'GPU' (with CPU fallback). */
  preferDelegate?: Delegate;
  /** Pointer mapping / filter / calibration settings (see DEFAULT_HEAD_POINTER_CONFIG). */
  pointer?: Partial<HeadPointerConfig>;
  /** Report 'error' after this many consecutive failed detections. Default 30 (~1 s). */
  maxConsecutiveErrors?: number;
}

const BASE_URL = import.meta.env.BASE_URL;
export const DEFAULT_WASM_BASE = `${BASE_URL}mediapipe/wasm`;
export const DEFAULT_FACE_MODEL = `${BASE_URL}models/face_landmarker.task`;

type VisionModule = typeof import('@mediapipe/tasks-vision');
/** tasks-vision does not export its WasmFileset interface. */
type WasmFileset = Awaited<ReturnType<VisionModule['FilesetResolver']['forVisionTasks']>>;

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function viewport(): Viewport {
  return { w: window.innerWidth, h: window.innerHeight };
}

export class HeadSource extends BaseSource implements CalibratableSource, Recenterable {
  readonly kind = 'head' as const;

  private readonly wasmBase: string;
  private readonly modelPath: string;
  private readonly preferDelegate: Delegate;
  private readonly maxConsecutiveErrors: number;
  private readonly pointer: HeadPointer;

  /** Incremented by stop(); async work started under an older value abandons itself. */
  private gen = 0;
  private startPromise: Promise<void> | null = null;
  private running = false;
  private cameraLeased = false;
  private unsubFrame: (() => void) | null = null;
  private unsubCamera: (() => void) | null = null;

  private vision: VisionModule | null = null;
  private fileset: WasmFileset | null = null;
  private landmarker: FaceLandmarker | null = null;
  private delegate: Delegate | null = null;
  private gpuFailure: string | null = null;
  private switchingToCpu = false;
  private detectSucceeded = false;
  private consecutiveErrors = 0;
  private lastTs = -1;

  private frames = 0;
  private frameTimes: number[] = [];
  private inferenceMs: number[] = [];
  private inferenceSum = 0;
  private inferenceCount = 0;

  constructor(opts: HeadSourceOptions = {}) {
    super();
    this.wasmBase = opts.wasmBase ?? DEFAULT_WASM_BASE;
    this.modelPath = opts.modelPath ?? DEFAULT_FACE_MODEL;
    this.preferDelegate = opts.preferDelegate ?? 'GPU';
    this.maxConsecutiveErrors = opts.maxConsecutiveErrors ?? 30;
    this.pointer = new HeadPointer(opts.pointer);
  }

  // -- lifecycle --------------------------------------------------------------

  /**
   * Open the camera and load FaceLandmarker. Resolves when frames are being processed; rejects
   * (and sets status 'error' with a readable detail) when the camera or the model fails.
   * Concurrent calls share one start.
   */
  start(): Promise<void> {
    if (this.running) return Promise.resolve();
    if (!this.startPromise) {
      const p = this.doStart(this.gen);
      this.startPromise = p;
      p.catch(() => {
        if (this.startPromise === p) this.startPromise = null;
      });
    }
    return this.startPromise;
  }

  stop(): void {
    this.gen++;
    this.startPromise = null;
    this.teardown();
    this.setStatus('idle');
  }

  private async doStart(gen: number): Promise<void> {
    this.setStatus('starting');
    this.cameraLeased = true;
    let video: HTMLVideoElement;
    try {
      video = await cameraHub.acquire();
    } catch (err) {
      if (gen !== this.gen) return;
      throw this.fail(describeCameraError(err));
    }
    if (gen !== this.gen) return;

    let created: { lm: FaceLandmarker; delegate: Delegate };
    try {
      const vision = await import('@mediapipe/tasks-vision');
      if (gen !== this.gen) return;
      const fileset = await vision.FilesetResolver.forVisionTasks(this.wasmBase);
      if (gen !== this.gen) return;
      this.vision = vision;
      this.fileset = fileset;
      created = await this.createLandmarker(this.preferDelegate);
    } catch (err) {
      if (gen !== this.gen) return;
      throw this.fail(
        `MediaPipe FaceLandmarker could not be loaded (wasm: ${this.wasmBase}, model: ${this.modelPath}): ${errorText(err)}. ` +
          'Check that public/mediapipe/wasm/ exists (it is copied by `npm run dev` / `npm run build`) and that public/models/face_landmarker.task was downloaded.',
      );
    }
    if (gen !== this.gen) {
      created.lm.close();
      return;
    }
    // Camera failures are only watched from here on; one during the model load would otherwise
    // leave a 'needs-calibration' source that never receives a frame.
    if (cameraHub.state === 'error') {
      created.lm.close();
      throw this.fail(cameraHub.stateDetail ?? 'The camera failed while the face model was loading.');
    }
    this.landmarker = created.lm;
    this.delegate = created.delegate;
    // Per-landmarker state: a retry after an error gets a fresh error budget, and a new GPU
    // landmarker gets its own first-detection CPU fallback.
    this.detectSucceeded = false;
    this.consecutiveErrors = 0;
    console.info(`[head] FaceLandmarker ready on ${created.delegate}; camera ${video.videoWidth}×${video.videoHeight}`);
    this.unsubCamera = cameraHub.onState((state, detail) => {
      if (state === 'error') this.fail(detail ?? 'The camera failed.');
    });
    this.unsubFrame = cameraHub.onFrame(this.onFrame);
    this.running = true;
    this.setStatus(this.pointer.calibrated ? 'ready' : 'needs-calibration');
  }

  private landmarkerOptions(delegate: Delegate): FaceLandmarkerOptions {
    return {
      baseOptions: { modelAssetPath: this.modelPath, delegate },
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFacialTransformationMatrixes: true,
      outputFaceBlendshapes: false,
    };
  }

  private async createLandmarker(prefer: Delegate): Promise<{ lm: FaceLandmarker; delegate: Delegate }> {
    const vision = this.vision!;
    const fileset = this.fileset!;
    if (prefer === 'GPU') {
      try {
        return { lm: await vision.FaceLandmarker.createFromOptions(fileset, this.landmarkerOptions('GPU')), delegate: 'GPU' };
      } catch (err) {
        this.gpuFailure = errorText(err);
        console.warn('[head] GPU delegate unavailable, using CPU:', err);
      }
    }
    return { lm: await vision.FaceLandmarker.createFromOptions(fileset, this.landmarkerOptions('CPU')), delegate: 'CPU' };
  }

  /** Release everything this source holds; leaves status to the caller. */
  private teardown(): void {
    this.running = false;
    this.unsubFrame?.();
    this.unsubFrame = null;
    this.unsubCamera?.();
    this.unsubCamera = null;
    if (this.landmarker) {
      try {
        this.landmarker.close();
      } catch (err) {
        console.warn('[head] FaceLandmarker.close() threw', err);
      }
      this.landmarker = null;
    }
    if (this.cameraLeased) {
      this.cameraLeased = false;
      cameraHub.release();
    }
  }

  /** Enter the error state with a readable detail; returns an Error for start() to reject with. */
  private fail(detail: string): Error {
    this.gen++;
    this.startPromise = null;
    this.teardown();
    this.setStatus('error', detail);
    return new Error(detail);
  }

  // -- per frame ----------------------------------------------------------------

  private readonly onFrame = (video: HTMLVideoElement, info: CameraFrameInfo) => {
    if (!this.running) return;
    const lm = this.landmarker;
    let pose = null;
    if (lm) {
      const ts = Math.max(this.lastTs + 1, Math.round(info.captureTime));
      this.lastTs = ts;
      const t0 = performance.now();
      try {
        const result = lm.detectForVideo(video, ts);
        this.recordInference(performance.now() - t0);
        this.detectSucceeded = true;
        this.consecutiveErrors = 0;
        const m = result.facialTransformationMatrixes?.[0]?.data;
        if (m && m.length >= 16) pose = poseFromMatrix(m);
      } catch (err) {
        this.onDetectError(err);
        if (!this.running) return;
      }
    }
    // While the CPU landmarker is being created, frames still produce (eventually invalid)
    // samples, so consumers keep receiving data at the frame rate.
    this.frames++;
    this.frameTimes.push(info.captureTime);
    while (this.frameTimes.length > 0 && this.frameTimes[0] < info.captureTime - 2000) this.frameTimes.shift();
    this.emitSample(this.pointer.update(info.captureTime, pose, viewport()));
    this.refreshStatus();
  };

  private onDetectError(err: unknown): void {
    if (this.delegate === 'GPU' && !this.detectSucceeded) {
      void this.switchToCpu(err);
      return;
    }
    this.consecutiveErrors++;
    if (this.consecutiveErrors === 1) console.warn('[head] detectForVideo failed', err);
    if (this.consecutiveErrors >= this.maxConsecutiveErrors) {
      this.fail(`Face tracking failed ${this.consecutiveErrors} times in a row on ${this.delegate}: ${errorText(err)}`);
    }
  }

  private async switchToCpu(err: unknown): Promise<void> {
    if (this.switchingToCpu) return;
    this.switchingToCpu = true;
    const gen = this.gen;
    this.gpuFailure = `first detectForVideo() failed: ${errorText(err)}`;
    console.warn('[head] first GPU detection failed; recreating FaceLandmarker on CPU', err);
    try {
      this.landmarker?.close();
    } catch {
      // A GPU landmarker that failed to run may also fail to close; it is being replaced anyway.
    }
    this.landmarker = null;
    this.delegate = null;
    try {
      const { lm } = await this.createLandmarker('CPU');
      if (gen !== this.gen) {
        lm.close();
        return;
      }
      this.landmarker = lm;
      this.delegate = 'CPU';
    } catch (e) {
      if (gen === this.gen) this.fail(`FaceLandmarker failed on GPU (${errorText(err)}) and on CPU: ${errorText(e)}`);
    } finally {
      this.switchingToCpu = false;
    }
  }

  private recordInference(ms: number): void {
    this.inferenceSum += ms;
    this.inferenceCount++;
    this.inferenceMs.push(ms);
    if (this.inferenceMs.length > 300) this.inferenceMs.shift();
  }

  private refreshStatus(): void {
    if (!this.running) return;
    if (this.pointer.lost) this.setStatus('lost', 'Face not detected');
    else this.setStatus(this.pointer.calibrated ? 'ready' : 'needs-calibration');
  }

  // -- PointerSource ------------------------------------------------------------

  applyOffset(dx: number, dy: number): void {
    this.pointer.applyOffset(dx, dy);
  }

  /** Map the median pose of the last ~500 ms to the viewport centre (neutral step / re-zero). */
  recenter(): boolean {
    return this.pointer.recenter(viewport());
  }

  /** Latest head pose (degrees, raw and filtered) for setup and preview UIs. */
  getPose(): HeadPoseSnapshot | null {
    return this.pointer.pose();
  }

  info(): Record<string, unknown> {
    const ft = this.frameTimes;
    const fps = ft.length > 1 ? ((ft.length - 1) * 1000) / (ft[ft.length - 1] - ft[0]) : 0;
    return {
      kind: this.kind,
      tracker: 'mediapipe-face-landmarker',
      status: this.status(),
      statusDetail: this.statusMessage(),
      delegate: this.delegate,
      gpuFailure: this.gpuFailure,
      wasmBase: this.wasmBase,
      modelPath: this.modelPath,
      fps,
      frames: this.frames,
      inferenceMsMean: this.inferenceCount ? this.inferenceSum / this.inferenceCount : null,
      inferenceMsRecentTrimmed: this.inferenceMs.length ? trimmedMean(this.inferenceMs) : null,
      ...this.pointer.describe(viewport()),
      camera: cameraHub.info(),
    };
  }

  // -- CalibratableSource -------------------------------------------------------

  beginCalibration(): void {
    this.pointer.beginCalibration();
  }

  beginPoint(target: Point): void {
    this.pointer.beginPoint(target, performance.now());
  }

  endPoint(): CalibrationPointResult {
    return this.pointer.endPoint();
  }

  async finishCalibration(): Promise<CalibrationOutcome> {
    try {
      const out = this.pointer.finishCalibration(viewport());
      this.refreshStatus();
      return { ok: out.ok, summary: { ...out.summary, delegate: this.delegate } };
    } catch (err) {
      return { ok: false, summary: { reason: errorText(err) } };
    }
  }

  cancelCalibration(): void {
    this.pointer.cancelCalibration();
  }

  resetCalibration(): void {
    this.pointer.resetCalibration();
    this.refreshStatus();
  }
}
