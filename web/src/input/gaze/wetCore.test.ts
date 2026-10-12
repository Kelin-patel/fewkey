import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FromWorker } from './messages.ts';
import { WetWorkerCore, type GazeResultLike } from './wetCore.ts';

const disposable = () => ({ dispose: vi.fn() });

/** Imitates webeyetrack@0.0.2's WebEyeTrack, including the private fields we touch. */
class FakeTracker {
  maxPoints: number;
  kalmanFilter = { step: (z: number[]) => z.map((v) => v * 1.16) };
  affineMatrix: { dispose: () => void } | null = null;
  calibData = {
    supportX: [] as { eyePatches: { dispose: () => void }; headVectors: { dispose: () => void }; faceOrigins3D: { dispose: () => void } }[],
    supportY: [] as { dispose: () => void }[],
    timestamps: [] as number[],
    ptType: ['calib'] as string[],
  };
  blazeGaze = {
    model: disposable() as { dispose: () => void } | null,
    loadModel: vi.fn(async () => {
      this.blazeGaze.model = disposable();
    }),
  };
  initialize = vi.fn(async () => {});
  /** Next result to return from step(). */
  next: Partial<GazeResultLike> & { throw?: string } = {};
  adapt = vi.fn((eyePatches: ImageData[]) => {
    this.calibData.supportX.push({ eyePatches: disposable(), headVectors: disposable(), faceOrigins3D: disposable() });
    this.calibData.supportY.push(disposable());
    this.affineMatrix = eyePatches.length > 3 ? disposable() : null;
  });
  constructor(maxPoints: number) {
    this.maxPoints = maxPoints;
  }
  async step(): Promise<GazeResultLike> {
    if (this.next.throw) throw new Error(this.next.throw);
    // Run the (possibly replaced) Kalman filter like the library does.
    const pog = this.kalmanFilter.step(this.next.normPog ?? [0, 0]);
    return {
      facialLandmarks: [{}],
      eyePatch: { tag: Math.random() } as unknown as ImageData,
      headVector: [0, 0, -1],
      faceOrigin3D: [0, 0, 58],
      gazeState: 'open',
      durations: { total: 12 },
      ...this.next,
      normPog: pog,
    };
  }
}

let posted: FromWorker[];
let tracker: FakeTracker;
let core: WetWorkerCore;

beforeEach(async () => {
  posted = [];
  core = new WetWorkerCore({
    createTracker: (maxPoints) => (tracker = new FakeTracker(maxPoints)),
    post: (m) => posted.push(m),
    now: () => 0,
  });
  await core.handle({ type: 'init', maxPoints: 20, disableKalman: true, ringMs: 4000 });
});

const frame = (t: number) => core.handle({ type: 'frame', frame: {} as ImageData, t });

describe('WetWorkerCore', () => {
  it('initialises with maxPoints and replaces the Kalman filter by the identity', async () => {
    expect(posted[0]).toMatchObject({ type: 'ready', maxPoints: 20, kalmanDisabled: true });
    expect(tracker.maxPoints).toBe(20);
    tracker.next = { normPog: [0.25, -0.1] };
    await frame(1000);
    expect(posted[1]).toMatchObject({ type: 'gaze', t: 1000, nx: 0.25, ny: -0.1, face: true, open: true, distCm: 58 });
  });

  it('reports init failures, including unexpected library internals', async () => {
    const out: FromWorker[] = [];
    const bad = new WetWorkerCore({
      createTracker: () => ({ initialize: async () => {}, step: async () => ({}) as GazeResultLike, adapt: () => {} }),
      post: (m) => out.push(m),
      now: () => 0,
    });
    await bad.handle({ type: 'init', maxPoints: 20, disableKalman: true, ringMs: 4000 });
    expect(out[0]).toMatchObject({ type: 'error', stage: 'init' });
    expect((out[0] as { message: string }).message).toMatch(/Kalman/);
  });

  it('flags blinks and missing faces, and answers every frame even on errors', async () => {
    tracker.next = { gazeState: 'closed', normPog: [0, 0] };
    await frame(1);
    tracker.next = { facialLandmarks: [], gazeState: 'closed' };
    await frame(2);
    tracker.next = { throw: 'WebGL lost' };
    await frame(3);
    expect(posted.slice(1)).toMatchObject([
      { type: 'gaze', face: true, open: false },
      { type: 'gaze', face: false, open: false, distCm: null },
      { type: 'frame-error', t: 3, message: 'WebGL lost' },
    ]);
  });

  it('picks the central valid sample per window and adapts ONCE with all points', async () => {
    await core.handle({ type: 'calib-begin' });
    const targets: [number, number][] = [
      [-0.4, -0.4],
      [0, 0],
      [0.4, 0.4],
      [0.4, -0.4],
      [-0.4, 0.4],
    ];
    let t = 10_000;
    for (let id = 0; id < targets.length; id++) {
      const t0 = t;
      // Predictions scatter around the target; the middle one (index 2) is the most central.
      const offsets = [-0.06, 0.05, 0.001, 0.04, -0.03];
      for (const o of offsets) {
        tracker.next = { normPog: [targets[id][0] + o, targets[id][1]] };
        await frame((t += 70));
      }
      // A blink inside the window is not a candidate.
      tracker.next = { normPog: [0, 0], gazeState: 'closed' };
      await frame((t += 70));
      await core.handle({ type: 'calib-point', id, t0, t1: t, target: targets[id] });
      const picked = posted.at(-1) as Extract<FromWorker, { type: 'point-picked' }>;
      expect(picked).toMatchObject({ type: 'point-picked', id, candidates: 5 });
      expect(picked.pred![0]).toBeCloseTo(targets[id][0] + 0.001, 9);
    }
    await core.handle({ type: 'calibrate', reqId: 7, ids: [0, 1, 2, 3, 4, 99], stepsInner: 10, innerLR: 1e-4, minPoints: 5 });
    expect(tracker.adapt).toHaveBeenCalledTimes(1);
    const [eyePatches, headVectors, origins, normPogs, steps, lr, ptType] = tracker.adapt.mock.calls[0] as unknown as [
      ImageData[],
      number[][],
      number[][],
      number[][],
      number,
      number,
      string,
    ];
    expect(eyePatches).toHaveLength(5);
    expect(headVectors).toHaveLength(5);
    expect(origins).toHaveLength(5);
    expect(normPogs).toEqual(targets);
    expect([steps, lr, ptType]).toEqual([10, 1e-4, 'calib']);
    expect(posted.at(-1)).toMatchObject({ type: 'calibrated', reqId: 7, ok: true, used: 5, missing: [99], resetFirst: false });
  });

  it('refuses to adapt with too few picked points', async () => {
    await core.handle({ type: 'calib-begin' });
    tracker.next = { normPog: [0.1, 0.1] };
    await frame(100);
    await core.handle({ type: 'calib-point', id: 1, t0: 0, t1: 200, target: [0, 0] });
    await core.handle({ type: 'calibrate', reqId: 1, ids: [1, 2], stepsInner: 10, innerLR: 1e-4, minPoints: 5 });
    expect(tracker.adapt).not.toHaveBeenCalled();
    expect(posted.at(-1)).toMatchObject({ type: 'calibrated', ok: false, used: 0, missing: [2] });
    expect((posted.at(-1) as { error: string }).error).toMatch(/only 1 points/);
  });

  it('does not collect samples outside a calibration run', async () => {
    tracker.next = { normPog: [0.1, 0.1] };
    await frame(100);
    await core.handle({ type: 'calib-begin' });
    await core.handle({ type: 'calib-point', id: 1, t0: 0, t1: 200, target: [0, 0] });
    expect(posted.at(-1)).toMatchObject({ type: 'point-picked', candidates: 0, pred: null });
  });

  async function calibrateOnce(reqId: number) {
    await core.handle({ type: 'calib-begin' });
    for (let id = 0; id < 5; id++) {
      tracker.next = { normPog: [0.1 * id, 0] };
      await frame(reqId * 1000 + id * 10 + 5);
      await core.handle({ type: 'calib-point', id, t0: reqId * 1000 + id * 10, t1: reqId * 1000 + id * 10 + 9, target: [0.1 * id, 0] });
    }
    await core.handle({ type: 'calibrate', reqId, ids: [0, 1, 2, 3, 4], stepsInner: 10, innerLR: 1e-4, minPoints: 5 });
  }

  it('a second calibration replaces the first: stored batches disposed, weights reloaded', async () => {
    await calibrateOnce(1);
    const firstBatch = tracker.calibData.supportX[0];
    const firstY = tracker.calibData.supportY[0];
    const firstAffine = tracker.affineMatrix!;
    const firstModel = tracker.blazeGaze.model!;
    await calibrateOnce(2);
    expect(posted.at(-1)).toMatchObject({ type: 'calibrated', reqId: 2, ok: true, resetFirst: true });
    expect(tracker.blazeGaze.loadModel).toHaveBeenCalledTimes(1);
    expect(firstModel.dispose).toHaveBeenCalled();
    expect(firstBatch.eyePatches.dispose).toHaveBeenCalled();
    expect(firstY.dispose).toHaveBeenCalled();
    expect(firstAffine.dispose).toHaveBeenCalled();
    // Only the new batch remains, with aligned bookkeeping (fixes the library's ptType off-by-one).
    expect(tracker.calibData.supportX).toHaveLength(1);
    expect(tracker.calibData.ptType).toEqual([]);
  });

  it('a failed weight reload is retried by the next calibration instead of adapting stale weights', async () => {
    await calibrateOnce(1);
    tracker.blazeGaze.loadModel.mockRejectedValueOnce(new Error('Failed to fetch /web/model.json'));
    await calibrateOnce(2);
    expect(posted.at(-1)).toMatchObject({ type: 'calibrated', reqId: 2, ok: false });
    expect((posted.at(-1) as { error: string }).error).toMatch(/model\.json/);
    await calibrateOnce(3);
    expect(posted.at(-1)).toMatchObject({ type: 'calibrated', reqId: 3, ok: true, resetFirst: true });
    expect(tracker.blazeGaze.loadModel).toHaveBeenCalledTimes(2);
    expect(tracker.adapt).toHaveBeenCalledTimes(2); // the failed run never adapted
  });

  it('reset returns to the uncalibrated model and reports internals mismatches', async () => {
    await core.handle({ type: 'reset', reqId: 3 });
    expect(posted.at(-1)).toEqual({ type: 'reset-done', reqId: 3, ok: true });
    expect(tracker.blazeGaze.loadModel).not.toHaveBeenCalled(); // nothing to undo yet
    await calibrateOnce(4);
    await core.handle({ type: 'reset', reqId: 5 });
    expect(tracker.blazeGaze.loadModel).toHaveBeenCalledTimes(1);
    expect(posted.at(-1)).toEqual({ type: 'reset-done', reqId: 5, ok: true });

    await calibrateOnce(6);
    (tracker as unknown as { blazeGaze: unknown }).blazeGaze = undefined;
    await core.handle({ type: 'reset', reqId: 7 });
    expect(posted.at(-1)).toMatchObject({ type: 'reset-done', reqId: 7, ok: false });
    expect((posted.at(-1) as { error: string }).error).toMatch(/internals differ/);
  });
});
