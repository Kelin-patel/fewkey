/**
 * CameraHub: the single owner of the webcam (ARCHITECTURE §5).
 *
 *  - One getUserMedia stream, attached to one hidden `<video muted playsInline>`. Head and gaze
 *    sources and any preview share it; previews mirror with CSS only, frames given to trackers
 *    are never mirrored.
 *  - Reference counted: every `acquire()` must be paired with exactly one `release()`, whether
 *    or not the acquire promise resolved. The camera closes RELEASE_GRACE_MS after the last
 *    release, so React StrictMode's mount → unmount → mount (and screen-to-screen hand-overs)
 *    reuse the open stream instead of re-prompting or flashing the camera light.
 *  - Frames are pumped with requestVideoFrameCallback (one callback per new camera frame),
 *    falling back to requestAnimationFrame when it is unavailable or never fires on a visible page.
 *  - A camera that breaks while running (track ended, no frames) is closed at once and reported
 *    as state 'error'; the next acquire() opens a fresh stream, so a retry works even while
 *    other leases (e.g. a mounted preview) are still held.
 */
import { Emitter } from '../core/emitter.ts';

export const CAMERA_CONSTRAINTS: MediaStreamConstraints = {
  audio: false,
  video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
};

/** Keep the stream open this long after the last release(). */
export const RELEASE_GRACE_MS = 1000;
/** requestVideoFrameCallback must fire within this time (while the page is visible), else rAF is used. */
export const RVFC_WATCHDOG_MS = 1500;
/** Time allowed for an opened stream to start playing and report its frame size. */
export const PLAY_TIMEOUT_MS = 10_000;
/** A visible page that receives no camera frame for this long reports a camera error. */
export const FRAME_STALL_MS = 5000;

export type CameraState = 'idle' | 'starting' | 'running' | 'error';

export interface CameraFrameInfo {
  /** performance.now() clock: when the frame callback ran. */
  now: number;
  /** performance.now() clock: when the camera captured the frame (falls back to `now`). */
  captureTime: number;
  /** Media timeline position of the frame in seconds, when known. */
  mediaTime: number | null;
  /** requestVideoFrameCallback's running frame counter (null under the rAF fallback). */
  presentedFrames: number | null;
}

export type CameraFrameListener = (video: HTMLVideoElement, info: CameraFrameInfo) => void;

export class CameraError extends Error {
  /** DOMException name (NotAllowedError, …) or one of: insecure-context, play-failed, cancelled. */
  readonly code: string;

  constructor(code: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'CameraError';
    this.code = code;
  }
}

function insecureContextMessage(): string {
  const origin = typeof location !== 'undefined' ? location.origin : 'this origin';
  return `Camera access needs a secure context (https:// or http://localhost), but this page was loaded from ${origin}.`;
}

/** A message an experimenter can act on, for any error thrown while opening the camera. */
export function describeCameraError(err: unknown, secureContext = globalThis.isSecureContext !== false): string {
  if (err instanceof CameraError) return err.message;
  const e = (err ?? {}) as { name?: unknown; message?: unknown; constraint?: unknown };
  const name = typeof e.name === 'string' ? e.name : '';
  const message = typeof e.message === 'string' ? e.message : String(err);
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return secureContext
        ? 'Camera permission was denied. Allow camera access for this site (camera icon in the address bar, or the browser’s site settings; on Windows also Settings › Privacy › Camera), then retry.'
        : insecureContextMessage();
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'No camera was found. Connect a webcam (or enable the built-in one), then retry.';
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return 'The camera could not be started. It is probably in use by another application or browser tab (Zoom, Teams, Windows Camera…), or its driver failed. Close the other application and retry.';
    case 'OverconstrainedError':
      return `The camera does not support the requested settings${typeof e.constraint === 'string' && e.constraint ? ` (${e.constraint})` : ''}.`;
    default:
      return `Camera error${name ? ` (${name})` : ''}: ${message}`;
  }
}

function errorName(err: unknown): string {
  const n = (err as { name?: unknown } | null)?.name;
  return typeof n === 'string' && n ? n : 'unknown';
}

function stopStream(stream: MediaStream): void {
  for (const t of stream.getTracks()) t.stop();
}

function createHiddenVideo(): HTMLVideoElement {
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.autoplay = true;
  v.setAttribute('muted', '');
  v.setAttribute('playsinline', '');
  v.setAttribute('aria-hidden', 'true');
  // Rendered but invisible rather than display:none: browsers may stop decoding, or stop
  // firing requestVideoFrameCallback for, a video element that is not rendered.
  Object.assign(v.style, {
    position: 'fixed',
    left: '0',
    top: '0',
    width: '2px',
    height: '2px',
    opacity: '0',
    pointerEvents: 'none',
    zIndex: '-1',
  });
  document.body.appendChild(v);
  return v;
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new CameraError('play-failed', message)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function waitForDimensions(video: HTMLVideoElement, ms: number): Promise<void> {
  if (video.videoWidth > 0 && video.videoHeight > 0) return Promise.resolve();
  return withTimeout(
    new Promise<void>((resolve) => {
      const check = () => {
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          video.removeEventListener('loadedmetadata', check);
          video.removeEventListener('resize', check);
          resolve();
        }
      };
      video.addEventListener('loadedmetadata', check);
      video.addEventListener('resize', check);
    }),
    ms,
    'The camera stream started but delivered no video frames.',
  );
}

/** rVFC's captureTime is optional and, on some platforms, on a different clock: sanity-check it. */
function plausibleCaptureTime(captureTime: number | undefined, now: number): number {
  return typeof captureTime === 'number' && captureTime <= now + 1 && captureTime >= now - 1000 ? captureTime : now;
}

interface FramePump {
  readonly mode: 'rvfc' | 'raf';
  cancel(): void;
}

function startFramePump(video: HTMLVideoElement, deliver: (info: CameraFrameInfo) => void): FramePump {
  let cancelled = false;
  let mode: 'rvfc' | 'raf' = typeof video.requestVideoFrameCallback === 'function' ? 'rvfc' : 'raf';
  let handle = 0;
  let watchdog: ReturnType<typeof setTimeout> | null = null;
  let lastMediaTime = -1;

  const onVideoFrame: VideoFrameRequestCallback = (now, meta) => {
    if (cancelled) return;
    if (watchdog !== null) {
      clearTimeout(watchdog);
      watchdog = null;
    }
    deliver({
      now,
      captureTime: plausibleCaptureTime(meta.captureTime, now),
      mediaTime: meta.mediaTime,
      presentedFrames: meta.presentedFrames,
    });
    handle = video.requestVideoFrameCallback(onVideoFrame);
  };

  // Fallback: poll once per display frame and deliver when the video's current time advanced.
  const onAnimationFrame = (now: number) => {
    if (cancelled) return;
    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.currentTime !== lastMediaTime) {
      lastMediaTime = video.currentTime;
      deliver({ now, captureTime: now, mediaTime: video.currentTime, presentedFrames: null });
    }
    handle = requestAnimationFrame(onAnimationFrame);
  };

  // Background tabs pause video-frame callbacks (and rAF), so silence there says nothing about
  // rVFC support: only a visible page that gets no callback falls back, and the fallback is final.
  const armWatchdog = () => {
    watchdog = setTimeout(() => {
      watchdog = null;
      if (cancelled) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        armWatchdog();
        return;
      }
      console.warn('[CameraHub] requestVideoFrameCallback did not fire; falling back to requestAnimationFrame');
      video.cancelVideoFrameCallback(handle);
      mode = 'raf';
      handle = requestAnimationFrame(onAnimationFrame);
    }, RVFC_WATCHDOG_MS);
  };

  if (mode === 'rvfc') {
    handle = video.requestVideoFrameCallback(onVideoFrame);
    armWatchdog();
  } else {
    handle = requestAnimationFrame(onAnimationFrame);
  }

  return {
    get mode() {
      return mode;
    },
    cancel() {
      cancelled = true;
      if (watchdog !== null) clearTimeout(watchdog);
      if (mode === 'rvfc') video.cancelVideoFrameCallback(handle);
      else cancelAnimationFrame(handle);
    },
  };
}

/** Use the module-level `cameraHub` singleton; the class is exported for typing and tests. */
export class CameraHub {
  private refs = 0;
  /** Incremented by every teardown; an open() that started under an older value gives up. */
  private gen = 0;
  private opening: Promise<HTMLVideoElement> | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private mediaStream: MediaStream | null = null;
  private trackSettings: MediaTrackSettings | null = null;
  private trackLabel = '';
  private releaseTimer: ReturnType<typeof setTimeout> | null = null;
  private pump: FramePump | null = null;
  private framesDelivered = 0;
  private lastFrameAt = 0;
  private stallTimer: ReturnType<typeof setInterval> | null = null;
  private readonly frameListeners = new Set<CameraFrameListener>();
  private readonly stateEmitter = new Emitter<{ state: CameraState; detail?: string }>();
  private st: CameraState = 'idle';
  private detail: string | undefined;
  private canvas: HTMLCanvasElement | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;

  /**
   * Take a lease on the camera; resolves with the (hidden, playing) video element. Rejects with
   * a CameraError whose message is readable (permission denied, no camera, camera busy, insecure
   * context…). Call release() exactly once per acquire(), also after a rejection.
   */
  acquire(): Promise<HTMLVideoElement> {
    this.refs++;
    if (this.releaseTimer !== null) {
      clearTimeout(this.releaseTimer);
      this.releaseTimer = null;
    }
    if (!this.opening) {
      const gen = this.gen;
      const p = this.open(gen);
      this.opening = p;
      p.catch((err: unknown) => {
        if (this.opening === p) this.opening = null;
        if (gen === this.gen) this.setState('error', describeCameraError(err));
      });
    }
    return this.opening;
  }

  release(): void {
    if (this.refs === 0) {
      console.warn('[CameraHub] release() without a matching acquire()');
      return;
    }
    this.refs--;
    if (this.refs === 0 && this.releaseTimer === null) {
      this.releaseTimer = setTimeout(() => {
        this.releaseTimer = null;
        if (this.refs === 0) this.teardown();
      }, RELEASE_GRACE_MS);
    }
  }

  get refCount(): number {
    return this.refs;
  }

  get state(): CameraState {
    return this.st;
  }

  /** Readable reason when state is 'error'. */
  get stateDetail(): string | undefined {
    return this.detail;
  }

  /** The shared stream (for preview elements), or null while closed. */
  get stream(): MediaStream | null {
    return this.mediaStream;
  }

  get video(): HTMLVideoElement | null {
    return this.videoEl;
  }

  /** `track.getSettings()` of the open camera (actual resolution and frame rate). */
  settings(): MediaTrackSettings | null {
    return this.trackSettings;
  }

  onState(cb: (state: CameraState, detail?: string) => void): () => void {
    return this.stateEmitter.on(({ state, detail }) => cb(state, detail));
  }

  /** Called once per new camera frame while the camera runs. Returns an unsubscribe function. */
  onFrame(cb: CameraFrameListener): () => void {
    this.frameListeners.add(cb);
    return () => {
      this.frameListeners.delete(cb);
    };
  }

  /**
   * Copy the current frame, downscaled to at most `maxWidth` px wide (aspect kept, never
   * mirrored), through a reused canvas. Returns a fresh ImageData whose buffer the caller may
   * transfer, or null when no frame is available.
   */
  grabImageData(maxWidth = 640): ImageData | null {
    const v = this.videoEl;
    if (!v || v.videoWidth === 0 || v.videoHeight === 0) return null;
    const scale = Math.min(1, maxWidth / v.videoWidth);
    const w = Math.max(1, Math.round(v.videoWidth * scale));
    const h = Math.max(1, Math.round(v.videoHeight * scale));
    if (!this.canvas) {
      this.canvas = document.createElement('canvas');
      this.ctx2d = this.canvas.getContext('2d', { willReadFrequently: true });
    }
    if (!this.ctx2d) return null;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.ctx2d.drawImage(v, 0, 0, w, h);
    return this.ctx2d.getImageData(0, 0, w, h);
  }

  /** Diagnostics for logs. */
  info(): Record<string, unknown> {
    const s = this.trackSettings;
    return {
      state: this.st,
      detail: this.detail,
      label: this.trackLabel,
      settings: s
        ? {
            width: s.width,
            height: s.height,
            frameRate: s.frameRate,
            aspectRatio: s.aspectRatio,
            facingMode: s.facingMode,
            resizeMode: (s as { resizeMode?: string }).resizeMode,
          }
        : null,
      framePump: this.pump?.mode ?? null,
      framesDelivered: this.framesDelivered,
    };
  }

  private async open(gen: number): Promise<HTMLVideoElement> {
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    if (globalThis.isSecureContext === false || typeof md?.getUserMedia !== 'function') {
      throw new CameraError('insecure-context', insecureContextMessage());
    }
    this.setState('starting');
    let stream: MediaStream;
    try {
      stream = await md.getUserMedia(CAMERA_CONSTRAINTS);
    } catch (err) {
      throw new CameraError(errorName(err), describeCameraError(err), { cause: err });
    }
    const cancelled = () => gen !== this.gen;
    if (cancelled()) {
      stopStream(stream);
      throw new CameraError('cancelled', 'Camera start was cancelled.');
    }
    const track = stream.getVideoTracks()[0];
    if (!track || track.readyState === 'ended') {
      stopStream(stream);
      throw new CameraError('ended', 'The camera returned no live video track. Reconnect or re-enable the camera, then retry.');
    }
    const video = createHiddenVideo();
    video.srcObject = stream;
    try {
      await withTimeout(video.play(), PLAY_TIMEOUT_MS, 'The camera stream did not start playing.');
      await waitForDimensions(video, PLAY_TIMEOUT_MS);
    } catch (err) {
      stopStream(stream);
      video.remove();
      if (err instanceof CameraError) throw err;
      throw new CameraError('play-failed', `The camera stream could not be played: ${describeCameraError(err)}`, {
        cause: err,
      });
    }
    if (cancelled()) {
      stopStream(stream);
      video.remove();
      throw new CameraError('cancelled', 'Camera start was cancelled.');
    }
    this.trackSettings = track.getSettings();
    this.trackLabel = track.label;
    console.info('[CameraHub] camera settings', this.trackLabel, this.trackSettings);
    track.addEventListener('ended', () => {
      if (this.mediaStream === stream) {
        this.failRunning('The camera stopped delivering video (unplugged, disabled, or permission revoked).');
      }
    });
    this.mediaStream = stream;
    this.videoEl = video;
    this.pump = startFramePump(video, (info) => this.deliver(video, info));
    this.startStallWatch();
    this.setState('running');
    return video;
  }

  /**
   * A live track can stop producing frames without ending (driver hiccup, privacy shutter, muted
   * track), which would silently freeze the pointer. Report it once FRAME_STALL_MS pass without a
   * frame while the page is visible. Browsers pause frame callbacks in background tabs, so the
   * clock restarts on every visibility change.
   */
  private startStallWatch(): void {
    this.lastFrameAt = performance.now();
    document.addEventListener('visibilitychange', this.onVisibility);
    this.stallTimer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (performance.now() - this.lastFrameAt > FRAME_STALL_MS) {
        this.failRunning(`The camera stopped delivering video (no frame for ${FRAME_STALL_MS / 1000} s).`);
      }
    }, 1000);
  }

  private readonly onVisibility = () => {
    this.lastFrameAt = performance.now();
  };

  private stopStallWatch(): void {
    if (this.stallTimer !== null) clearInterval(this.stallTimer);
    this.stallTimer = null;
    document.removeEventListener('visibilitychange', this.onVisibility);
  }

  /**
   * The open camera broke. Close the dead stream right away, but keep the lease count: holders
   * see 'error' and release their leases, and the next acquire() opens a new stream even while
   * another lease (e.g. a mounted preview) is still held.
   */
  private failRunning(detail: string): void {
    this.closeStream();
    this.setState('error', detail);
  }

  private deliver(video: HTMLVideoElement, info: CameraFrameInfo): void {
    this.framesDelivered++;
    for (const cb of [...this.frameListeners]) {
      try {
        cb(video, info);
      } catch (err) {
        console.error('[CameraHub] frame listener threw', err);
      }
    }
    // Stamped after the listeners: a slow synchronous listener (the first GPU inference compiles
    // shaders) blocks the stall check too, which then runs overdue and must not count that time.
    this.lastFrameAt = performance.now();
  }

  /** The last lease is gone (after the grace period): close the camera. */
  private teardown(): void {
    this.closeStream();
    this.setState('idle');
  }

  /** Stop the stream, the frame pump and the hidden video; a pending open() gives up. */
  private closeStream(): void {
    this.gen++;
    this.opening = null;
    this.pump?.cancel();
    this.pump = null;
    this.stopStallWatch();
    if (this.mediaStream) stopStream(this.mediaStream);
    this.mediaStream = null;
    if (this.videoEl) {
      this.videoEl.pause();
      this.videoEl.srcObject = null;
      this.videoEl.remove();
      this.videoEl = null;
    }
    this.trackSettings = null;
    this.trackLabel = '';
  }

  private setState(state: CameraState, detail?: string): void {
    if (state === this.st && detail === this.detail) return;
    this.st = state;
    this.detail = detail;
    if (state === 'error') console.error(`[CameraHub] ${detail}`);
    this.stateEmitter.emit({ state, detail });
  }
}

/** The application-wide camera owner (module-level singleton, survives StrictMode re-mounts). */
export const cameraHub = new CameraHub();
