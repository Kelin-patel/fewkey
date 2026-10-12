/**
 * Message protocol between GazeSource (main thread) and gaze/wet.worker.ts.
 *
 * Clock: every `t`, `t0`, `t1` here is EPOCH ms, i.e. `performance.timeOrigin + performance.now()`
 * taken on the main thread. A worker's performance.now() has a different origin, so only the
 * main thread stamps times; the worker just compares them.
 *
 * Normalised screen coordinates follow WebEyeTrack's `normPog`: [-0.5, 0.5]², (0, 0) = viewport
 * centre, +x right, +y down; px = (n + 0.5) · innerWidth|innerHeight.
 */

// ---- main → worker --------------------------------------------------------

export interface InitMsg {
  type: 'init';
  /** WebEyeTrack maxPoints: number of adapt() batches kept. */
  maxPoints: number;
  /** Replace the library's Kalman filter (overshoots ~16 %) with the identity. */
  disableKalman: boolean;
  /** Upper bound on how far back calibration samples are kept (ms). */
  ringMs: number;
}

/** One camera frame; `frame.data.buffer` is transferred. */
export interface FrameMsg {
  type: 'frame';
  frame: ImageData;
  t: number;
}

/** Start keeping valid results (with their eye patches) for calibration. */
export interface CalibBeginMsg {
  type: 'calib-begin';
}

/** A calibration window closed: pick its central sample from results with t0 ≤ t ≤ t1. */
export interface CalibPointMsg {
  type: 'calib-point';
  id: number;
  t0: number;
  t1: number;
  /** Target in normalised coordinates. */
  target: [number, number];
}

/** Run ONE adapt() with the picked samples of `ids` (previous calibration is discarded first). */
export interface CalibrateMsg {
  type: 'calibrate';
  reqId: number;
  ids: number[];
  stepsInner: number;
  innerLR: number;
  /** Fail instead of adapting when fewer points have a picked sample. */
  minPoints: number;
}

export interface CalibCancelMsg {
  type: 'calib-cancel';
}

/** Return the model to its uncalibrated state. */
export interface ResetMsg {
  type: 'reset';
  reqId: number;
}

export type ToWorker = InitMsg | FrameMsg | CalibBeginMsg | CalibPointMsg | CalibrateMsg | CalibCancelMsg | ResetMsg;

// ---- worker → main --------------------------------------------------------

export interface ReadyMsg {
  type: 'ready';
  initMs: number;
  maxPoints: number;
  kalmanDisabled: boolean;
}

/** Result for one frame (exactly one GazeMsg or FrameErrorMsg is sent per FrameMsg). */
export interface GazeMsg {
  type: 'gaze';
  /** The frame's epoch timestamp, echoed. */
  t: number;
  nx: number;
  ny: number;
  /** A face was found. */
  face: boolean;
  /** Both eyes open (eye aspect ratio ≥ 0.2). Blinks and missing faces both report (0, 0). */
  open: boolean;
  /** faceOrigin3D z (cm, units UNVERIFIED; docs/research/webeyetrack.md §1.3), null without a face. */
  distCm: number | null;
  /** WebEyeTrack stage timings (ms). */
  durations: Record<string, number>;
  /** Wall time of step() inside the worker (ms). */
  stepMs: number;
}

export interface FrameErrorMsg {
  type: 'frame-error';
  t: number;
  message: string;
}

export interface PointPickedMsg {
  type: 'point-picked';
  id: number;
  /** Valid results inside the window. */
  candidates: number;
  /** Prediction of the picked sample (normalised), or null when nothing was usable. */
  pred: [number, number] | null;
}

export interface CalibratedMsg {
  type: 'calibrated';
  reqId: number;
  ok: boolean;
  /** Points passed to adapt(). */
  used: number;
  /** Requested ids without a picked sample. */
  missing: number[];
  adaptMs: number;
  /** A previous calibration was discarded before adapting. */
  resetFirst: boolean;
  error?: string;
}

export interface ResetDoneMsg {
  type: 'reset-done';
  reqId: number;
  ok: boolean;
  error?: string;
}

export interface WorkerErrorMsg {
  type: 'error';
  stage: 'init' | 'runtime';
  message: string;
}

export type FromWorker =
  | ReadyMsg
  | GazeMsg
  | FrameErrorMsg
  | PointPickedMsg
  | CalibratedMsg
  | ResetDoneMsg
  | WorkerErrorMsg;
