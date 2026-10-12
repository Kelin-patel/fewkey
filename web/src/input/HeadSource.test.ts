// @vitest-environment jsdom
/**
 * HeadSource against a fake CameraHub and a fake @mediapipe/tasks-vision: the camera and the
 * real model cannot run in CI, so this checks the control logic around them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PointerSample, SourceStatus } from '../core/types.ts';

const h = vi.hoisted(() => {
  type FrameCb = (video: unknown, info: { captureTime: number; now: number }) => void;
  const hub = {
    refs: 0,
    state: 'running' as string,
    stateDetail: undefined as string | undefined,
    frameCbs: new Set<FrameCb>(),
    stateCbs: new Set<(s: string, d?: string) => void>(),
    acquireImpl: async () => ({ videoWidth: 1280, videoHeight: 720 }) as unknown,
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
    info: () => ({ fake: true }),
    frame(captureTime: number) {
      for (const cb of [...hub.frameCbs]) cb({}, { captureTime, now: captureTime });
    },
  };

  interface FakeLm {
    delegate: string;
    closed: boolean;
    timestamps: number[];
    detectForVideo: (v: unknown, ts: number) => unknown;
    close: () => void;
  }
  const mp = {
    created: [] as FakeLm[],
    failCreate: new Set<string>(),
    /** Returns the matrix for the next detection, or null for "no face"; may throw. */
    detect: (_lm: FakeLm): number[] | null => IDENTITY,
  };
  const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -60, 1];
  return { hub, mp, IDENTITY };
});

vi.mock('./camera.ts', () => ({
  cameraHub: h.hub,
  describeCameraError: (e: unknown) => `readable: ${(e as Error).message}`,
}));

vi.mock('@mediapipe/tasks-vision', () => ({
  FilesetResolver: { forVisionTasks: vi.fn(async (base: string) => ({ base })) },
  FaceLandmarker: {
    createFromOptions: vi.fn(async (_fs: unknown, opts: { baseOptions: { delegate: string } }) => {
      const delegate = opts.baseOptions.delegate;
      if (h.mp.failCreate.has(delegate)) throw new Error(`${delegate} create failed`);
      const lm = {
        delegate,
        closed: false,
        timestamps: [] as number[],
        detectForVideo(_v: unknown, ts: number) {
          lm.timestamps.push(ts);
          const m = h.mp.detect(lm);
          return { faceLandmarks: m ? [[]] : [], faceBlendshapes: [], facialTransformationMatrixes: m ? [{ rows: 4, columns: 4, data: m }] : [] };
        },
        close() {
          lm.closed = true;
        },
      };
      h.mp.created.push(lm);
      return lm;
    }),
  },
}));

const { HeadSource } = await import('./HeadSource.ts');
const tasks = await import('@mediapipe/tasks-vision');

beforeEach(() => {
  h.hub.refs = 0;
  h.hub.state = 'running';
  h.hub.stateDetail = undefined;
  h.hub.frameCbs.clear();
  h.hub.stateCbs.clear();
  h.hub.acquireImpl = async () => ({ videoWidth: 1280, videoHeight: 720 });
  h.mp.created.length = 0;
  h.mp.failCreate.clear();
  h.mp.detect = () => h.IDENTITY;
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

function record(src: InstanceType<typeof HeadSource>) {
  const samples: PointerSample[] = [];
  const statuses: SourceStatus[] = [];
  src.subscribe((s) => samples.push(s));
  src.onStatus((s) => statuses.push(s));
  return { samples, statuses };
}

describe('HeadSource', () => {
  it('starts on GPU with the self-hosted assets and the contract options', async () => {
    const src = new HeadSource();
    await src.start();
    expect(tasks.FilesetResolver.forVisionTasks).toHaveBeenCalledWith('/mediapipe/wasm');
    const opts = vi.mocked(tasks.FaceLandmarker.createFromOptions).mock.calls.at(-1)![1];
    expect(opts).toEqual({
      baseOptions: { modelAssetPath: '/models/face_landmarker.task', delegate: 'GPU' },
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFacialTransformationMatrixes: true,
      outputFaceBlendshapes: false,
    });
    expect(src.status()).toBe('needs-calibration');
    expect(src.info().delegate).toBe('GPU');
    src.stop();
  });

  it('passes strictly increasing integer timestamps even for repeated or backwards capture times', async () => {
    const src = new HeadSource();
    const { samples } = record(src);
    await src.start();
    for (const t of [1000.2, 1000.4, 999, 1033.6, 1033.6, 1066.9]) h.hub.frame(t);
    const ts = h.mp.created[0].timestamps;
    expect(ts).toEqual([1000, 1001, 1002, 1034, 1035, 1067]);
    expect(samples).toHaveLength(6);
    expect(samples.every((s) => s.valid)).toBe(true);
    expect(samples[0].t).toBe(1000.2);
    src.stop();
  });

  it('falls back to CPU when the GPU delegate cannot be created', async () => {
    h.mp.failCreate.add('GPU');
    const src = new HeadSource();
    await src.start();
    expect(src.info().delegate).toBe('CPU');
    expect(String(src.info().gpuFailure)).toMatch(/GPU create failed/);
    src.stop();
  });

  it('recreates the landmarker on CPU when the first GPU detection throws', async () => {
    h.mp.detect = (lm) => {
      if (lm.delegate === 'GPU') throw new Error('WebGL context lost');
      return h.IDENTITY;
    };
    const src = new HeadSource();
    const { samples } = record(src);
    await src.start();
    h.hub.frame(100);
    await vi.waitFor(() => expect(src.info().delegate).toBe('CPU'));
    expect(h.mp.created[0].closed).toBe(true);
    h.hub.frame(133);
    expect(samples.at(-1)!.valid).toBe(true);
    expect(h.mp.created[1].timestamps).toEqual([133]);
    expect(String(src.info().gpuFailure)).toMatch(/WebGL context lost/);
    src.stop();
  });

  it('reports lost after 200 ms without a face and recovers', async () => {
    const src = new HeadSource();
    const { samples, statuses } = record(src);
    await src.start();
    h.hub.frame(0);
    h.mp.detect = () => null;
    h.hub.frame(100);
    expect(samples.at(-1)!.valid).toBe(true);
    h.hub.frame(250);
    expect(samples.at(-1)!.valid).toBe(false);
    expect(src.status()).toBe('lost');
    h.mp.detect = () => h.IDENTITY;
    h.hub.frame(300);
    expect(src.status()).toBe('needs-calibration');
    expect(statuses).toEqual(['starting', 'needs-calibration', 'lost', 'needs-calibration']);
    src.stop();
  });

  it('reports a readable camera error, rejects start(), and returns the camera lease', async () => {
    h.hub.acquireImpl = async () => {
      throw new Error('denied');
    };
    const src = new HeadSource();
    await expect(src.start()).rejects.toThrow(/readable: denied/);
    expect(src.status()).toBe('error');
    expect(src.statusMessage()).toMatch(/readable: denied/);
    expect(h.hub.refs).toBe(0);
  });

  it('reports a model load failure with the asset paths', async () => {
    h.mp.failCreate.add('GPU');
    h.mp.failCreate.add('CPU');
    const src = new HeadSource();
    await expect(src.start()).rejects.toThrow(/face_landmarker\.task/);
    expect(src.status()).toBe('error');
    expect(h.hub.refs).toBe(0);
  });

  it('survives StrictMode start/stop/start without leaking landmarkers or camera leases', async () => {
    const src = new HeadSource();
    const first = src.start();
    src.stop();
    const second = src.start();
    await Promise.all([first, second]);
    expect(src.status()).toBe('needs-calibration');
    const open = h.mp.created.filter((lm) => !lm.closed);
    expect(open).toHaveLength(1);
    expect(h.hub.refs).toBe(1);
    expect(h.hub.frameCbs.size).toBe(1);
    src.stop();
    src.stop();
    expect(h.mp.created.every((lm) => lm.closed)).toBe(true);
    expect(h.hub.refs).toBe(0);
    expect(h.hub.frameCbs.size).toBe(0);
    expect(src.status()).toBe('idle');
  });

  it('notices a camera that failed while the model was loading', async () => {
    vi.mocked(tasks.FaceLandmarker.createFromOptions).mockImplementationOnce(async () => {
      h.hub.state = 'error'; // e.g. the webcam was unplugged during the 1–3 s model load
      h.hub.stateDetail = 'The camera stopped delivering video.';
      return { delegate: 'GPU', closed: false, timestamps: [], detectForVideo: () => ({}), close() {} } as never;
    });
    const src = new HeadSource();
    await expect(src.start()).rejects.toThrow(/stopped delivering video/);
    expect(src.status()).toBe('error');
    expect(h.hub.refs).toBe(0);
    expect(h.hub.frameCbs.size).toBe(0);
  });

  it('a restart gets a fresh error budget and a fresh GPU → CPU fallback', async () => {
    const src = new HeadSource({ maxConsecutiveErrors: 3 });
    await src.start();
    h.hub.frame(0); // GPU works at first
    h.mp.detect = () => {
      throw new Error('WebGL context lost');
    };
    for (const t of [33, 66, 100]) h.hub.frame(t);
    expect(src.status()).toBe('error');

    await src.start(); // retry: a new GPU landmarker whose first detection throws
    h.hub.frame(200);
    expect(src.status()).not.toBe('error');
    h.mp.detect = (lm) => {
      if (lm.delegate === 'GPU') throw new Error('WebGL context lost');
      return h.IDENTITY;
    };
    await vi.waitFor(() => expect(src.info().delegate).toBe('CPU'));
    src.stop();
  });

  it('runs a calibration end to end through the CalibratableSource API', async () => {
    const src = new HeadSource();
    await src.start();
    let t = 0;
    // Yaw that a participant uses for each screen point under a 40 px/deg mapping.
    const poseMatrix = (yawDeg: number, pitchUpDeg: number) => {
      const y = (yawDeg * Math.PI) / 180;
      const p = (-pitchUpDeg * Math.PI) / 180; // pitchDown
      // R = Ry(yaw)·Rx(pitchDown), column-major.
      const R = [
        [Math.cos(y), Math.sin(y) * Math.sin(p), Math.sin(y) * Math.cos(p)],
        [0, Math.cos(p), -Math.sin(p)],
        [-Math.sin(y), Math.cos(y) * Math.sin(p), Math.cos(y) * Math.cos(p)],
      ];
      return [R[0][0], R[1][0], R[2][0], 0, R[0][1], R[1][1], R[2][1], 0, R[0][2], R[1][2], R[2][2], 0, 0, 0, -60, 1];
    };
    const now = vi.spyOn(performance, 'now');
    src.beginCalibration();
    for (const fx of [0.1, 0.5, 0.9]) {
      for (const fy of [0.1, 0.5, 0.9]) {
        const target = { x: fx * window.innerWidth, y: fy * window.innerHeight };
        now.mockReturnValue(t);
        src.beginPoint(target);
        const yaw = -(target.x - window.innerWidth / 2) / 40;
        const pitch = -(target.y - window.innerHeight / 2) / 40;
        h.mp.detect = () => poseMatrix(yaw, pitch);
        for (let k = 0; k < 51; k++, t += 1000 / 30) h.hub.frame(t);
        expect(src.endPoint().n).toBeGreaterThanOrEqual(25);
      }
    }
    const out = await src.finishCalibration();
    expect(out.ok).toBe(true);
    expect(out.summary.delegate).toBe('GPU');
    expect((out.summary.gainPxPerDeg as { x: number }).x).toBeCloseTo(40, 3);
    expect(src.status()).toBe('ready');
    src.stop();
  });
});
