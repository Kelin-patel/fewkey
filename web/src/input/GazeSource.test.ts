// @vitest-environment jsdom
/**
 * GazeSource against a fake CameraHub and a fake Worker: checks the main-thread protocol
 * (back-pressure, transferred buffers, epoch timestamps, warm-up, timeouts, calibration).
 * The real worker logic is covered by gaze/wetCore.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PointerSample } from '../core/types.ts';
import type { FromWorker, ToWorker } from './gaze/messages.ts';

const h = vi.hoisted(() => {
  type FrameCb = (video: unknown, info: { captureTime: number; now: number }) => void;
  const hub = {
    refs: 0,
    frameCbs: new Set<FrameCb>(),
    stateCbs: new Set<(s: string, d?: string) => void>(),
    acquireImpl: async () => ({}) as unknown,
    acquire() {
      hub.refs++;
      return hub.acquireImpl();
    },
    release() {
      hub.refs--;
    },
    onFrame(cb: FrameCb) {
      hub.frameCbs.add(cb);
      return () => hub.frameCbs.delete(cb);
    },
    onState(cb: (s: string, d?: string) => void) {
      hub.stateCbs.add(cb);
      return () => hub.stateCbs.delete(cb);
    },
    grabImageData: () => ({ data: { buffer: new ArrayBuffer(16) }, width: 640, height: 360 }),
    info: () => ({ fake: true }),
    frame(captureTime: number) {
      for (const cb of [...hub.frameCbs]) cb({}, { captureTime, now: captureTime });
    },
  };
  return { hub };
});

vi.mock('./camera.ts', () => ({
  cameraHub: h.hub,
  describeCameraError: (e: unknown) => `readable: ${(e as Error).message}`,
}));

class FakeWorker {
  static instances: FakeWorker[] = [];
  readonly url: string;
  readonly options: WorkerOptions | undefined;
  onmessage: ((e: MessageEvent<FromWorker>) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  posted: { msg: ToWorker; transfer: Transferable[] }[] = [];
  terminated = false;
  constructor(url: URL | string, options?: WorkerOptions) {
    this.url = String(url);
    this.options = options;
    FakeWorker.instances.push(this);
  }
  postMessage(msg: ToWorker, transfer: Transferable[] = []) {
    this.posted.push({ msg, transfer });
  }
  terminate() {
    this.terminated = true;
  }
  reply(msg: FromWorker) {
    this.onmessage?.({ data: msg } as MessageEvent<FromWorker>);
  }
  last<T extends ToWorker['type']>(type: T): Extract<ToWorker, { type: T }> {
    const found = [...this.posted].reverse().find((p) => p.msg.type === type);
    if (!found) throw new Error(`no ${type} posted`);
    return found.msg as Extract<ToWorker, { type: T }>;
  }
}

const { GazeSource } = await import('./GazeSource.ts');

let clock = 0;
beforeEach(() => {
  FakeWorker.instances = [];
  vi.stubGlobal('Worker', FakeWorker);
  h.hub.refs = 0;
  h.hub.frameCbs.clear();
  h.hub.stateCbs.clear();
  h.hub.acquireImpl = async () => ({});
  clock = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Let pending promise continuations run (works with fake timers too). */
async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** Push a camera frame and answer it like the worker would. */
function roundTrip(w: FakeWorker, captureTime: number, r: Partial<Extract<FromWorker, { type: 'gaze' }>> = {}) {
  h.hub.frame(captureTime);
  const f = w.last('frame');
  w.reply({ type: 'gaze', t: f.t, nx: 0, ny: 0, face: true, open: true, distCm: 60, durations: {}, stepMs: 50, ...r });
}

async function startedSource(opts = {}) {
  const src = new GazeSource(opts);
  const samples: PointerSample[] = [];
  src.subscribe((s) => samples.push(s));
  const p = src.start();
  await flush();
  const w = FakeWorker.instances[0];
  w.reply({ type: 'ready', initMs: 300, maxPoints: 20, kalmanDisabled: true });
  for (let i = 0; i < 5; i++) roundTrip(w, 900 + i * 70);
  await p;
  return { src, w, samples };
}

describe('GazeSource', () => {
  it('starts our module worker, initialises WebEyeTrack and drops 5 warm-up results', async () => {
    const src = new GazeSource();
    const samples: PointerSample[] = [];
    src.subscribe((s) => samples.push(s));
    let started = false;
    const p = src.start().then(() => (started = true));
    await flush();
    const w = FakeWorker.instances[0];
    // Vite rewrites the URL (…/wet.worker.ts?worker_file&type=module): the worker pattern was detected.
    expect(w.url).toMatch(/gaze\/wet\.worker\.ts(\?|$)/);
    expect(w.options).toEqual({ type: 'module' });
    expect(w.posted[0].msg).toEqual({ type: 'init', maxPoints: 20, disableKalman: true, ringMs: 4000 });
    expect(src.status()).toBe('starting');

    w.reply({ type: 'ready', initMs: 300, maxPoints: 20, kalmanDisabled: true });
    for (let i = 0; i < 4; i++) roundTrip(w, 1000 + i * 70);
    await flush();
    expect(started).toBe(false);
    roundTrip(w, 1300);
    await p;
    expect(samples).toHaveLength(0);
    expect(src.status()).toBe('needs-calibration');
    src.stop();
  });

  it('applies back-pressure, transfers the pixel buffer and stamps frames on the epoch clock', async () => {
    const { src, w, samples } = await startedSource();
    const before = w.posted.filter((p) => p.msg.type === 'frame').length;
    h.hub.frame(2000.5);
    h.hub.frame(2033); // previous frame still in flight → dropped
    const frames = w.posted.filter((p) => p.msg.type === 'frame');
    expect(frames).toHaveLength(before + 1);
    const last = frames.at(-1)!;
    expect((last.msg as Extract<ToWorker, { type: 'frame' }>).t).toBe(performance.timeOrigin + 2000.5);
    expect(last.transfer).toHaveLength(1);
    expect(last.transfer[0]).toBeInstanceOf(ArrayBuffer);
    expect(src.info().framesDroppedBackpressure).toBe(1);

    w.reply({
      type: 'gaze',
      t: performance.timeOrigin + 2000.5,
      nx: 0.25,
      ny: -0.25,
      face: true,
      open: true,
      distCm: 61,
      durations: {},
      stepMs: 40,
    });
    expect(samples).toHaveLength(1);
    expect(samples[0].t).toBeCloseTo(2000.5, 3);
    expect(samples[0].x).toBeCloseTo(0.75 * window.innerWidth, 6);
    expect(samples[0].y).toBeCloseTo(0.25 * window.innerHeight, 6);
    expect(samples[0].valid).toBe(true);

    roundTrip(w, 2100, { nx: 0, ny: 0, open: false }); // blink
    expect(samples.at(-1)!.valid).toBe(false);
    expect(samples.at(-1)!.x).toBeCloseTo(0.75 * window.innerWidth, 6);
    src.stop();
    expect(w.terminated).toBe(true);
    expect(h.hub.refs).toBe(0);
    expect(src.status()).toBe('idle');
  });

  it('fails with a readable network hint when init + warm-up exceed the timeout', async () => {
    vi.useFakeTimers();
    const src = new GazeSource();
    const p = src.start().catch((e: unknown) => e as Error);
    await vi.advanceTimersByTimeAsync(0);
    const w = FakeWorker.instances[0];
    await vi.advanceTimersByTimeAsync(20_000);
    const err = await p;
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/did not finish loading within 20 s/);
    expect((err as Error).message).toMatch(/cdn\.jsdelivr\.net/);
    expect(src.status()).toBe('error');
    expect(w.terminated).toBe(true);
    expect(h.hub.refs).toBe(0);
  });

  it('says so when the model loaded but camera frames never arrived', async () => {
    vi.useFakeTimers();
    const src = new GazeSource();
    const p = src.start().catch((e: unknown) => e as Error);
    await vi.advanceTimersByTimeAsync(0);
    FakeWorker.instances[0].reply({ type: 'ready', initMs: 300, maxPoints: 20, kalmanDisabled: true });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(((await p) as Error).message).toMatch(/only 0 of 5 warm-up frames .* \(0 camera frames sent\)/);
  });

  it('surfaces worker init errors and crashes', async () => {
    const a = new GazeSource();
    const pa = a.start().catch((e: unknown) => e as Error);
    await flush();
    FakeWorker.instances[0].reply({ type: 'error', stage: 'init', message: 'Failed to fetch model.json' });
    expect(((await pa) as Error).message).toMatch(/failed to initialise: Failed to fetch model\.json/);

    const b = new GazeSource();
    const pb = b.start().catch((e: unknown) => e as Error);
    await flush();
    FakeWorker.instances[1].onerror!({ message: 'Uncaught SyntaxError', preventDefault() {} } as ErrorEvent);
    expect(((await pb) as Error).message).toMatch(/worker crashed: Uncaught SyntaxError/);
    expect(b.status()).toBe('error');
    expect(h.hub.refs).toBe(0);
  });

  it('reports camera errors from start()', async () => {
    h.hub.acquireImpl = async () => {
      throw new Error('busy');
    };
    const src = new GazeSource();
    await expect(src.start()).rejects.toThrow(/readable: busy/);
    expect(FakeWorker.instances).toHaveLength(0);
    expect(h.hub.refs).toBe(0);
  });

  it('reports a hung worker', async () => {
    vi.useFakeTimers();
    const { src } = await startedSource();
    h.hub.frame(5000);
    // Works whether or not the fake timers also drive performance.now().
    clock += 12_000;
    await vi.advanceTimersByTimeAsync(12_000);
    expect(src.status()).toBe('error');
    expect(src.statusMessage()).toMatch(/stopped responding/);
  });

  it('calibrates: windows → calib-point (epoch, normalised) → ONE calibrate request', async () => {
    const { src, w } = await startedSource();
    src.beginCalibration();
    expect(w.last('calib-begin')).toEqual({ type: 'calib-begin' });
    const W = window.innerWidth;
    const H = window.innerHeight;
    const targets = [0.1, 0.5, 0.9].flatMap((fy) => [0.1, 0.9].map((fx) => ({ x: fx * W, y: fy * H })));
    let t = 10_000;
    for (const target of targets) {
      clock = t;
      src.beginPoint(target);
      for (let k = 0; k <= 28; k++) roundTrip(w, t + k * 70, { nx: target.x / W - 0.5 + 0.01, ny: target.y / H - 0.5 });
      clock = t + 2000;
      const res = src.endPoint();
      expect(res.n).toBeGreaterThanOrEqual(17);
      const cp = w.last('calib-point');
      expect(cp.t0).toBeCloseTo(performance.timeOrigin + t + 800, 6);
      expect(cp.t1).toBeCloseTo(performance.timeOrigin + t + 2000, 6);
      expect(cp.target[0]).toBeCloseTo(target.x / W - 0.5, 9);
      expect(cp.target[1]).toBeCloseTo(target.y / H - 0.5, 9);
      w.reply({ type: 'point-picked', id: cp.id, candidates: 17, pred: [cp.target[0], cp.target[1]] });
      t += 3000;
    }
    const done = src.finishCalibration();
    const req = w.last('calibrate');
    expect(req).toMatchObject({ stepsInner: 10, innerLR: 1e-4, minPoints: 5 });
    expect(req.ids).toHaveLength(6);
    w.reply({ type: 'calibrated', reqId: req.reqId, ok: true, used: 6, missing: [], adaptMs: 900, resetFirst: false });
    const out = await done;
    expect(out.ok).toBe(true);
    expect(out.summary).toMatchObject({ usablePoints: 6, used: 6, stepsInner: 10, innerLR: 1e-4, maxPoints: 20 });
    expect((out.summary.points as { candidates: number }[])[0].candidates).toBe(17);
    expect(src.status()).toBe('ready');
    expect(w.posted.filter((p) => p.msg.type === 'calibrate')).toHaveLength(1);

    src.resetCalibration();
    expect(src.status()).toBe('needs-calibration');
    const reset = w.last('reset');
    w.reply({ type: 'reset-done', reqId: reset.reqId, ok: true });
    await flush();
    expect(src.status()).toBe('needs-calibration');
    src.stop();
  });

  it('fails calibration without contacting the worker when too few points are usable', async () => {
    const { src, w } = await startedSource();
    src.beginCalibration();
    clock = 20_000;
    src.beginPoint({ x: 10, y: 10 });
    clock = 22_000;
    expect(src.endPoint().n).toBe(0);
    const out = await src.finishCalibration();
    expect(out.ok).toBe(false);
    expect(String(out.summary.reason)).toMatch(/only 0 of the required 5/);
    expect(w.posted.some((p) => p.msg.type === 'calibrate')).toBe(false);
    expect(w.last('calib-cancel')).toEqual({ type: 'calib-cancel' });
    src.stop();
  });

  it('restarts after a StrictMode-style start → stop → start', async () => {
    const src = new GazeSource();
    const first = src.start();
    src.stop();
    const second = src.start();
    await flush();
    expect(FakeWorker.instances).toHaveLength(1); // the first start gave up before creating a worker
    const w = FakeWorker.instances[0];
    w.reply({ type: 'ready', initMs: 300, maxPoints: 20, kalmanDisabled: true });
    for (let i = 0; i < 5; i++) roundTrip(w, 900 + i * 70);
    await Promise.all([first, second]);
    expect(src.status()).toBe('needs-calibration');
    expect(h.hub.refs).toBe(1);
    expect(h.hub.frameCbs.size).toBe(1);
    src.stop();
    expect(h.hub.refs).toBe(0);
  });

  it('forgets the calibration when the worker (and its adapted model) is torn down', async () => {
    const { src, w } = await startedSource({ minCalibPoints: 0 });
    roundTrip(w, 3000); // a face is tracked
    src.beginCalibration();
    const done = src.finishCalibration();
    const req = w.last('calibrate');
    w.reply({ type: 'calibrated', reqId: req.reqId, ok: true, used: 0, missing: [], adaptMs: 1, resetFirst: false });
    expect((await done).ok).toBe(true);
    src.applyOffset(30, 40);
    expect(src.status()).toBe('ready');

    src.stop();
    const p = src.start();
    await flush();
    const w2 = FakeWorker.instances[1];
    w2.reply({ type: 'ready', initMs: 300, maxPoints: 20, kalmanDisabled: true });
    for (let i = 0; i < 5; i++) roundTrip(w2, 5000 + i * 70);
    await p;
    expect(src.status()).toBe('needs-calibration');
    expect(src.info().calibrated).toBe(false);
    expect(src.info().offset).toEqual({ x: 0, y: 0 });
    src.stop();
  });

  it('starts a retry with a fresh error budget', async () => {
    const { src, w } = await startedSource({ maxConsecutiveErrors: 3 });
    for (let i = 0; i < 3; i++) {
      h.hub.frame(3000 + i * 70);
      w.reply({ type: 'frame-error', t: w.last('frame').t, message: 'WebGL lost' });
    }
    expect(src.status()).toBe('error');

    const p = src.start();
    await flush();
    const w2 = FakeWorker.instances[1];
    w2.reply({ type: 'ready', initMs: 300, maxPoints: 20, kalmanDisabled: true });
    h.hub.frame(4000);
    w2.reply({ type: 'frame-error', t: w2.last('frame').t, message: 'transient' });
    expect(src.status()).toBe('starting');
    for (let i = 0; i < 5; i++) roundTrip(w2, 4100 + i * 70);
    await p;
    expect(src.status()).toBe('needs-calibration');
    src.stop();
  });

  it('does not mistake a frame queued behind a long adapt() for a hung worker', async () => {
    vi.useFakeTimers();
    const { src, w } = await startedSource({ minCalibPoints: 0 });
    roundTrip(w, 5900); // a face is tracked
    src.beginCalibration();
    const done = src.finishCalibration();
    h.hub.frame(6000); // queued in the worker behind adapt()
    clock += 12_000;
    await vi.advanceTimersByTimeAsync(12_000); // adapt() is slow (first run compiles shaders)
    expect(src.status()).toBe('needs-calibration');
    const req = w.last('calibrate');
    w.reply({ type: 'calibrated', reqId: req.reqId, ok: true, used: 0, missing: [], adaptMs: 12_000, resetFirst: false });
    await done;
    // The queued frame's result is still on its way when the watchdog ticks.
    clock += 1000;
    await vi.advanceTimersByTimeAsync(1000);
    expect(src.status()).toBe('ready');
    w.reply({ type: 'gaze', t: w.last('frame').t, nx: 0, ny: 0, face: true, open: true, distCm: 60, durations: {}, stepMs: 50 });
    expect(src.status()).toBe('ready');
    src.stop();
  });

  it('a stop() during adapt() resolves finishCalibration with ok:false', async () => {
    const { src } = await startedSource({ minCalibPoints: 0 });
    src.beginCalibration();
    const done = src.finishCalibration();
    src.stop();
    const out = await done;
    expect(out.ok).toBe(false);
    expect(String(out.summary.reason)).toMatch(/stopped/);
  });
});
