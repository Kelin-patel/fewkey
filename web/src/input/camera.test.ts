// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CameraError, CameraHub, FRAME_STALL_MS, RELEASE_GRACE_MS, RVFC_WATCHDOG_MS, describeCameraError } from './camera.ts';

interface FakeTrack {
  stop: ReturnType<typeof vi.fn>;
  getSettings: () => MediaTrackSettings;
  label: string;
  addEventListener: ReturnType<typeof vi.fn>;
}

function fakeStream() {
  const track: FakeTrack = {
    stop: vi.fn(),
    getSettings: () => ({ width: 1280, height: 720, frameRate: 30 }),
    label: 'Fake camera',
    addEventListener: vi.fn(),
  };
  return { stream: { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream, track };
}

let getUserMedia: ReturnType<typeof vi.fn>;
let rafCallbacks: FrameRequestCallback[];
let mediaTime: number;

beforeEach(() => {
  vi.useFakeTimers();
  getUserMedia = vi.fn();
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
  vi.stubGlobal('isSecureContext', true);
  rafCallbacks = [];
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => rafCallbacks.push(cb));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  mediaTime = 0;
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { get: () => 1280, configurable: true });
  Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { get: () => 720, configurable: true });
  Object.defineProperty(HTMLMediaElement.prototype, 'readyState', { get: () => 4, configurable: true });
  Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', { get: () => mediaTime, configurable: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('CameraHub', () => {
  it('reuses one stream across a StrictMode acquire/release/acquire and closes after the grace period', async () => {
    const { stream, track } = fakeStream();
    getUserMedia.mockResolvedValue(stream);
    const hub = new CameraHub();

    const first = hub.acquire();
    hub.release(); // StrictMode cleanup
    const second = hub.acquire();
    expect(second).toBe(first);
    const video = await second;

    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(getUserMedia.mock.calls[0][0]).toEqual({
      audio: false,
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
    });
    expect(hub.state).toBe('running');
    expect(video.muted).toBe(true);
    expect(video.playsInline).toBe(true);
    expect(document.body.contains(video)).toBe(true);
    expect(hub.settings()).toEqual({ width: 1280, height: 720, frameRate: 30 });

    hub.release();
    await vi.advanceTimersByTimeAsync(RELEASE_GRACE_MS - 1);
    expect(track.stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(track.stop).toHaveBeenCalled();
    expect(hub.state).toBe('idle');
    expect(hub.stream).toBeNull();
    expect(document.body.contains(video)).toBe(false);
  });

  it('re-acquiring inside the grace period keeps the camera open', async () => {
    const { stream, track } = fakeStream();
    getUserMedia.mockResolvedValue(stream);
    const hub = new CameraHub();
    await hub.acquire();
    hub.release();
    await vi.advanceTimersByTimeAsync(RELEASE_GRACE_MS / 2);
    await hub.acquire();
    await vi.advanceTimersByTimeAsync(RELEASE_GRACE_MS * 2);
    expect(track.stop).not.toHaveBeenCalled();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(hub.refCount).toBe(1);
  });

  it('rejects with a readable message on permission denial, and retries on the next lease', async () => {
    getUserMedia.mockRejectedValueOnce(Object.assign(new Error('denied'), { name: 'NotAllowedError' }));
    const hub = new CameraHub();
    const err = await hub.acquire().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CameraError);
    expect((err as CameraError).code).toBe('NotAllowedError');
    expect((err as CameraError).message).toMatch(/permission was denied/);
    expect(hub.state).toBe('error');
    hub.release();

    getUserMedia.mockResolvedValueOnce(fakeStream().stream);
    await expect(hub.acquire()).resolves.toBeInstanceOf(HTMLVideoElement);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  it('fails fast outside a secure context', async () => {
    vi.stubGlobal('isSecureContext', false);
    const hub = new CameraHub();
    await expect(hub.acquire()).rejects.toThrow(/secure context/);
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it('stops a stream that arrives after the last lease was dropped', async () => {
    const { stream, track } = fakeStream();
    let resolveGum!: (s: MediaStream) => void;
    getUserMedia.mockReturnValue(new Promise<MediaStream>((r) => (resolveGum = r)));
    const hub = new CameraHub();
    const p = hub.acquire().catch((e: unknown) => e);
    hub.release();
    await vi.advanceTimersByTimeAsync(RELEASE_GRACE_MS + 1); // teardown while the prompt is still open
    resolveGum(stream);
    expect(((await p) as CameraError).code).toBe('cancelled');
    expect(track.stop).toHaveBeenCalled();
    expect(hub.state).toBe('idle');
  });

  it('rejects a stream whose video track has already ended', async () => {
    const { stream, track } = fakeStream();
    (track as unknown as { readyState: string }).readyState = 'ended';
    getUserMedia.mockResolvedValue(stream);
    const hub = new CameraHub();
    const err = (await hub.acquire().catch((e: unknown) => e)) as CameraError;
    expect(err.code).toBe('ended');
    expect(track.stop).toHaveBeenCalled();
  });

  it('reports a camera that stops delivering frames while visible, but not while hidden', async () => {
    let visibility = 'hidden';
    Object.defineProperty(document, 'visibilityState', { get: () => visibility, configurable: true });
    getUserMedia.mockResolvedValue(fakeStream().stream);
    const hub = new CameraHub();
    await hub.acquire();
    await vi.advanceTimersByTimeAsync(FRAME_STALL_MS * 3); // hidden tab: no frames is normal
    expect(hub.state).toBe('running');
    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(FRAME_STALL_MS + 1500);
    expect(hub.state).toBe('error');
    expect(hub.stateDetail).toMatch(/no frame for 5 s/);
  });

  it('re-opens the camera after a running stream fails, even while another lease is still held', async () => {
    const a = fakeStream();
    const b = fakeStream();
    getUserMedia.mockResolvedValueOnce(a.stream).mockResolvedValueOnce(b.stream);
    const hub = new CameraHub();
    const firstVideo = await hub.acquire(); // e.g. a SourcePreview that stays mounted
    await hub.acquire(); // the source that will retry
    const ended = a.track.addEventListener.mock.calls.find((c) => c[0] === 'ended')![1] as () => void;
    ended(); // camera unplugged
    expect(hub.state).toBe('error');
    expect(a.track.stop).toHaveBeenCalled();
    expect(document.body.contains(firstVideo)).toBe(false);
    hub.release(); // the failed source returns its lease; the preview keeps its own

    const retried = await hub.acquire();
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(retried).not.toBe(firstVideo);
    expect(hub.state).toBe('running');
    expect(hub.stream).toBe(b.stream);
    expect(hub.refCount).toBe(2);
  });

  it('keeps requestVideoFrameCallback when the tab is hidden during start-up', async () => {
    let visibility = 'hidden';
    Object.defineProperty(document, 'visibilityState', { get: () => visibility, configurable: true });
    const rvfc: VideoFrameRequestCallback[] = [];
    Object.defineProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback', {
      value: (cb: VideoFrameRequestCallback) => rvfc.push(cb),
      configurable: true,
    });
    Object.defineProperty(HTMLVideoElement.prototype, 'cancelVideoFrameCallback', { value: () => {}, configurable: true });
    try {
      getUserMedia.mockResolvedValue(fakeStream().stream);
      const hub = new CameraHub();
      const frames: number[] = [];
      hub.onFrame((_v, info) => frames.push(info.presentedFrames ?? -1));
      await hub.acquire();
      await vi.advanceTimersByTimeAsync(RVFC_WATCHDOG_MS * 4); // background tab: callbacks paused
      expect(hub.info().framePump).toBe('rvfc');
      visibility = 'visible';
      const meta = { mediaTime: 0.1, presentedFrames: 7 } as VideoFrameCallbackMetadata;
      rvfc.splice(0).forEach((cb) => cb(performance.now(), meta));
      expect(frames).toEqual([7]);
      await vi.advanceTimersByTimeAsync(RVFC_WATCHDOG_MS * 2);
      expect(hub.info().framePump).toBe('rvfc');
    } finally {
      delete (HTMLVideoElement.prototype as Partial<HTMLVideoElement>).requestVideoFrameCallback;
      delete (HTMLVideoElement.prototype as Partial<HTMLVideoElement>).cancelVideoFrameCallback;
    }
  });

  it('does not report a stall while a frame listener is busy (e.g. first GPU inference)', async () => {
    Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
    getUserMedia.mockResolvedValue(fakeStream().stream);
    const hub = new CameraHub();
    let extra = 0;
    const now = performance.now.bind(performance);
    vi.spyOn(performance, 'now').mockImplementation(() => now() + extra);
    hub.onFrame(() => {
      extra += FRAME_STALL_MS + 1000; // a synchronous listener blocks the thread this long
    });
    await hub.acquire();
    mediaTime = 0.033;
    rafCallbacks.splice(0).forEach((cb) => cb(performance.now()));
    await vi.advanceTimersByTimeAsync(1000); // the overdue stall check runs right after the block
    expect(hub.state).toBe('running');
  });

  it('pumps new frames through the rAF fallback when requestVideoFrameCallback is missing', async () => {
    getUserMedia.mockResolvedValue(fakeStream().stream);
    const hub = new CameraHub();
    const frames: number[] = [];
    hub.onFrame((_v, info) => frames.push(info.captureTime));
    await hub.acquire();
    const tick = (now: number) => {
      const cbs = rafCallbacks.splice(0);
      for (const cb of cbs) cb(now);
    };
    mediaTime = 0.033;
    tick(100);
    tick(116); // same media time: no new frame
    mediaTime = 0.066;
    tick(133);
    expect(frames).toEqual([100, 133]);
    expect(hub.info().framePump).toBe('raf');
  });
});

describe('describeCameraError', () => {
  const named = (name: string) => Object.assign(new Error('x'), { name });
  it.each([
    ['NotAllowedError', /permission was denied/],
    ['NotFoundError', /No camera was found/],
    ['NotReadableError', /in use by another application/],
    ['OverconstrainedError', /does not support the requested settings/],
    ['WeirdError', /Camera error \(WeirdError\): x/],
  ])('%s', (name, re) => {
    expect(describeCameraError(named(name), true)).toMatch(re);
  });

  it('explains permission errors in an insecure context', () => {
    expect(describeCameraError(named('NotAllowedError'), false)).toMatch(/secure context/);
  });
});
