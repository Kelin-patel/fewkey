import { describe, expect, it } from 'vitest';
import type { Point } from '../core/types.ts';
import { channelSetupReducer } from '../study/runner/channelSetup.ts';
import { applyAffine, CALIBRATION_GRID_FRACS, gridTargets } from './calibrationMath.ts';
import type { HeadPose } from './headPose.ts';
import { DEFAULT_HEAD_POINTER_CONFIG, HeadPointer, MIN_PITCH_RANGE_DEG, MIN_YAW_RANGE_DEG } from './headPointer.ts';

const VP = { w: 1600, h: 900 };
const FRAME = 1000 / 30;

function pose(yawDeg: number, pitchUpDeg: number): HeadPose {
  return { yawDeg, pitchUpDeg, rollDeg: 0, scale: 1, t: [0, 0, -60] };
}

/** Feed `ms` of a constant pose at 30 Hz starting at t0; returns the last sample and next t. */
function hold(hp: HeadPointer, t0: number, ms: number, p: HeadPose | null) {
  let t = t0;
  let last = hp.update(t, p, VP);
  for (t += FRAME; t < t0 + ms; t += FRAME) last = hp.update(t, p, VP);
  return { last, t };
}

describe('HeadPointer default mapping', () => {
  it('auto-neutral centres the first stable pose, then uses W/32° and H/19° with the research signs', () => {
    const hp = new HeadPointer();
    let { t } = hold(hp, 0, 600, pose(3, -8)); // > autoNeutralMs at a typical "looking at screen" pose
    expect(hp.describe(VP).neutralSource).toBe('auto');
    let s = hold(hp, t, 1500, pose(3, -8));
    expect(s.last.x).toBeCloseTo(800, 3);
    expect(s.last.y).toBeCloseTo(450, 3);

    // Turn 4° to the subject's own left (yaw +) and 2° up: cursor moves left and up.
    s = hold(hp, s.t, 3000, pose(7, -6));
    t = s.t;
    expect(s.last.valid).toBe(true);
    expect(s.last.x).toBeCloseTo(800 - (1600 / 32) * 4, 0);
    expect(s.last.y).toBeCloseTo(450 - (900 / 19) * 2, 0);
    expect(s.last.rawX).toBeCloseTo(600, 6);
    expect(t).toBeGreaterThan(0);
  });

  it('smooths jitter in degrees and clamps to the viewport', () => {
    const hp = new HeadPointer({ autoNeutralMs: 0 });
    let seed = 3;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.6;
    let t = 0;
    let rawSS = 0;
    let outSS = 0;
    for (let i = 0; i < 300; i++, t += FRAME) {
      const s = hp.update(t, pose(rnd(), rnd()), VP);
      if (i > 60) {
        rawSS += (s.rawX! - 800) ** 2;
        outSS += (s.x - 800) ** 2;
      }
    }
    expect(outSS).toBeLessThan(0.3 * rawSS);
    const far = hold(hp, t, 1000, pose(-60, -60)).last;
    expect(far.x).toBe(1600);
    expect(far.y).toBe(900);
  });
});

describe('HeadPointer face loss', () => {
  it('bridges short dropouts, then reports invalid and holds; restarts the filter on recovery', () => {
    const hp = new HeadPointer({ autoNeutralMs: 0 });
    let { last, t } = hold(hp, 0, 1000, pose(-4, 0));
    const held = { x: last.x, y: last.y };

    // 100 ms dropout: still valid, position held.
    const brief = hp.update(t + 100, null, VP);
    expect(brief.valid).toBe(true);
    expect(brief).toMatchObject(held);
    expect(hp.lost).toBe(false);

    // > 200 ms: invalid, held.
    const gone = hp.update(t + 250, null, VP);
    expect(gone.valid).toBe(false);
    expect(gone).toMatchObject(held);
    expect(hp.lost).toBe(true);

    // Recovery at a very different pose jumps straight there (filter reset, no smear).
    last = hp.update(t + 400, pose(8, 0), VP);
    expect(last.valid).toBe(true);
    expect(last.x).toBeCloseTo(800 - 50 * 8, 6);
    expect(hp.lost).toBe(false);
  });

  it('is lost (invalid) before the face has ever been seen', () => {
    const hp = new HeadPointer();
    const s = hp.update(0, null, VP);
    expect(s.valid).toBe(false);
    expect(s).toMatchObject({ x: 800, y: 450 });
  });
});

describe('HeadPointer recenter and offset', () => {
  it('recenter maps the current pose to the centre and clears the offset', () => {
    const hp = new HeadPointer({ autoNeutralMs: 0 });
    let { t } = hold(hp, 0, 1000, pose(5, -10));
    hp.applyOffset(30, -20);
    expect(hp.recenter(VP)).toBe(true);
    const s = hold(hp, t, 1000, pose(5, -10));
    t = s.t;
    expect(s.last.x).toBeCloseTo(800, 3);
    expect(s.last.y).toBeCloseTo(450, 3);
    hp.applyOffset(-12, 7);
    const o = hold(hp, t, 200, pose(5, -10)).last;
    expect(o.x).toBeCloseTo(788, 3);
    expect(o.y).toBeCloseTo(457, 3);
  });

  it('recenter fails while the face is lost', () => {
    const hp = new HeadPointer();
    const { t } = hold(hp, 0, 1000, pose(0, 0));
    hp.update(t + 500, null, VP);
    expect(hp.recenter(VP)).toBe(false);
  });
});

describe('HeadPointer calibration', () => {
  // A participant whose head-to-screen relation is affine but not the default one:
  // asymmetric gains, a pitch offset and some cross-coupling.
  const truth = { a: [800 + 70 * 2, -70, 6], b: [450 - 52 * 12, 3, -52] } as const;
  /** Pose that the "participant" holds when pointing at screen point p (inverse of truth). */
  function poseFor(p: { x: number; y: number }): HeadPose {
    const [a0, a1, a2] = truth.a;
    const [b0, b1, b2] = truth.b;
    const det = a1 * b2 - a2 * b1;
    const yaw = ((p.x - a0) * b2 - a2 * (p.y - b0)) / det;
    const pitch = (a1 * (p.y - b0) - b1 * (p.x - a0)) / det;
    return pose(yaw, pitch);
  }

  function runCalibration(hp: HeadPointer, t0: number, targets: { x: number; y: number }[], settle = 700) {
    let t = t0;
    hp.beginCalibration();
    const results = [];
    for (const target of targets) {
      hp.beginPoint(target, t);
      // The head travels for 300 ms (still at the previous pose), then holds the target pose.
      t = hold(hp, t, 300, pose(0, 0)).t;
      t = hold(hp, t, settle - 300 + 1000, poseFor(target)).t;
      results.push(hp.endPoint());
    }
    return { results, t };
  }

  it('recovers the participant mapping from a 9-point run', () => {
    const hp = new HeadPointer();
    const t0 = hold(hp, 0, 600, pose(0, 0)).t;
    const { results, t } = runCalibration(hp, t0, gridTargets(VP.w, VP.h));
    // Travel frames fall inside the discarded 700 ms, so every point is clean.
    expect(results.every((r) => r.n >= 25)).toBe(true);
    const out = hp.finishCalibration(VP);
    expect(out.ok).toBe(true);
    expect(out.summary.signsAsExpected).toBe(true);
    expect(out.summary.rmsResidualPx as number).toBeLessThan(1e-6);
    const m = hp.mapping(VP);
    m.a.forEach((c, i) => expect(c).toBeCloseTo(truth.a[i], 6));
    m.b.forEach((c, i) => expect(c).toBeCloseTo(truth.b[i], 6));

    // After calibration the pointer lands on the target the participant points at.
    const goal = { x: 1200, y: 300 };
    const s = hold(hp, t, 2000, poseFor(goal)).last;
    expect(s.x).toBeCloseTo(goal.x, 1);
    expect(s.y).toBeCloseTo(goal.y, 1);

    // Recentering keeps the fitted gains and only shifts the translation.
    hold(hp, t + 2000, 1000, poseFor({ x: 800, y: 450 }));
    expect(hp.recenter(VP)).toBe(true);
    const m2 = hp.mapping(VP);
    expect(m2.a[1]).toBeCloseTo(truth.a[1], 6);
    expect(applyAffine(m2, poseFor({ x: 800, y: 450 }).yawDeg, poseFor({ x: 800, y: 450 }).pitchUpDeg).x).toBeCloseTo(
      800,
      3,
    );
  });

  it('endPoint returns pre-calibration stats under the default mapping', () => {
    const hp = new HeadPointer({ autoNeutralMs: 0 });
    hp.beginCalibration();
    hp.beginPoint({ x: 800, y: 450 }, 0);
    hold(hp, 0, 1700, pose(0, 0));
    const r = hp.endPoint();
    expect(r.errPx).toBeCloseTo(0, 6);
    expect(r.n).toBeGreaterThan(25);
  });

  it('fails with too few usable points or a degenerate (one-axis) pose set, keeping the old mapping', () => {
    const hp = new HeadPointer({ autoNeutralMs: 0 });
    const before = hp.mapping(VP);
    hp.beginCalibration();
    hp.beginPoint({ x: 100, y: 100 }, 0);
    hold(hp, 0, 1700, null); // no face
    hp.endPoint();
    const few = hp.finishCalibration(VP);
    expect(few.ok).toBe(false);
    expect(String(few.summary.reason)).toMatch(/only 0 of the required 5/);

    // Participant only turns left/right: pitch never varies.
    let t = 2000;
    hp.beginCalibration();
    for (const target of gridTargets(VP.w, VP.h)) {
      hp.beginPoint(target, t);
      t = hold(hp, t, 1700, pose((800 - target.x) / 50, 0)).t;
      hp.endPoint();
    }
    const flat = hp.finishCalibration(VP);
    expect(flat.ok).toBe(false);
    expect(String(flat.summary.reason)).toMatch(/degenerate/);
    expect(hp.mapping(VP)).toEqual(before);
    expect(hp.calibrated).toBe(false);
  });

  it('uses the latest usable attempt of a repeated point; cancel and reset restore the default', () => {
    const hp = new HeadPointer({ autoNeutralMs: 0 });
    const targets = gridTargets(VP.w, VP.h);
    let t = 0;
    hp.beginCalibration();
    // First attempt at target 0 has no face → unusable; the repeat succeeds.
    hp.beginPoint(targets[0], t);
    t = hold(hp, t, 1700, null).t;
    expect(hp.endPoint().n).toBe(0);
    for (const target of targets) {
      hp.beginPoint(target, t);
      t = hold(hp, t, 1700, poseFor(target)).t;
      hp.endPoint();
    }
    const out = hp.finishCalibration(VP);
    expect(out.ok).toBe(true);
    expect(out.summary.attempts).toBe(10);
    expect(out.summary.usablePoints).toBe(9);

    hp.beginCalibration();
    hp.cancelCalibration();
    expect(hp.calibrated).toBe(true);
    hp.resetCalibration();
    expect(hp.calibrated).toBe(false);
    expect(() => hp.beginPoint(targets[0], t)).toThrow(/outside beginCalibration/);
    expect(() => hp.endPoint()).toThrow(/without beginPoint/);
  });
});

describe('HeadPointer calibration range check (eyes-only pointing)', () => {
  const NOSE_HINT = 'Point at each dot with your nose, not just your eyes';

  /** The 9-point grid, with the participant holding poseAt(target) for each whole dot. */
  function calibrate(hp: HeadPointer, poseAt: (p: Point) => HeadPose, t0 = 0) {
    let t = t0;
    hp.beginCalibration();
    for (const target of gridTargets(VP.w, VP.h)) {
      hp.beginPoint(target, t);
      t = hold(hp, t, 1700, poseAt(target)).t;
      hp.endPoint();
    }
    return { out: hp.finishCalibration(VP), t };
  }

  /** Pose linear in the target: yawSpan° across the grid's columns, pitchSpan° across its rows (default signs). */
  const linear = (yawSpan: number, pitchSpan: number) => (p: Point) =>
    pose(((0.5 * VP.w - p.x) / (0.8 * VP.w)) * yawSpan, ((0.5 * VP.h - p.y) / (0.8 * VP.h)) * pitchSpan);

  it('exports 3° / 2°, about 12 % of the spans the default mapping implies for the 10–90 % grid', () => {
    expect(MIN_YAW_RANGE_DEG).toBe(3);
    expect(MIN_PITCH_RANGE_DEG).toBe(2);
    expect(DEFAULT_HEAD_POINTER_CONFIG.minCalibRangeDeg).toEqual({ yaw: MIN_YAW_RANGE_DEG, pitch: MIN_PITCH_RANGE_DEG });
    const gridFrac = CALIBRATION_GRID_FRACS[CALIBRATION_GRID_FRACS.length - 1] - CALIBRATION_GRID_FRACS[0];
    const { spanDeg } = DEFAULT_HEAD_POINTER_CONFIG;
    expect(gridFrac * spanDeg.yaw).toBeCloseTo(25.6, 9);
    expect(gridFrac * spanDeg.pitch).toBeCloseTo(15.2, 9);
    for (const share of [MIN_YAW_RANGE_DEG / (gridFrac * spanDeg.yaw), MIN_PITCH_RANGE_DEG / (gridFrac * spanDeg.pitch)]) {
      expect(share).toBeGreaterThan(0.1);
      expect(share).toBeLessThan(0.15);
    }
  });

  it('passes a normal head calibration and logs the pose spans', () => {
    const hp = new HeadPointer({ autoNeutralMs: 0 });
    const { out } = calibrate(hp, linear(25.6, 15.2)); // exactly the default mapping
    expect(out.ok).toBe(true);
    expect(out.summary.poseRangeDeg).toEqual({ yaw: expect.closeTo(25.6, 9), pitch: expect.closeTo(15.2, 9) });
    expect(out.summary.minPoseRangeDeg).toEqual({ yaw: 3, pitch: 2 });
    expect(out.summary.gainPxPerDeg).toEqual({ x: expect.closeTo(1600 / 32, 6), y: expect.closeTo(900 / 19, 6) });
    expect(hp.calibrated).toBe(true);
  });

  it('fails an eyes-only calibration with a readable reason and keeps the previous mapping', () => {
    const hp = new HeadPointer({ autoNeutralMs: 0 });
    const first = calibrate(hp, linear(25.6, 15.2));
    expect(first.out.ok).toBe(true);
    const before = hp.mapping(VP);

    const { out } = calibrate(hp, linear(1.2, 0.8), first.t);
    expect(out.ok).toBe(false);
    expect(out.summary.reason).toBe(
      `head barely moved (yaw range 1.2°, minimum 3°; pitch range 0.8°, minimum 2°). ${NOSE_HINT}`,
    );
    expect(out.summary.poseRangeDeg).toEqual({ yaw: expect.closeTo(1.2, 9), pitch: expect.closeTo(0.8, 9) });
    expect(out.summary.usablePoints).toBe(9);
    expect(out.summary).not.toHaveProperty('coefficients');
    expect(hp.calibrated).toBe(true);
    expect(hp.mapping(VP)).toEqual(before);

    // The study's channel setup shows the reason to the experimenter on the calibration prompt.
    const next = channelSetupReducer(
      { stage: { kind: 'calibrating' }, retries: 0 },
      { type: 'calibration_done', ok: out.ok, reason: String(out.summary.reason) },
    );
    expect(next.stage).toEqual({ kind: 'calibrate_prompt', note: expect.stringContaining(String(out.summary.reason)) });
  });

  it('without the check the same eyes-only data gives a near-degenerate fit with huge gains', () => {
    const hp = new HeadPointer({ autoNeutralMs: 0, minCalibRangeDeg: { yaw: 0, pitch: 0 } });
    const { out } = calibrate(hp, linear(1.2, 0.8));
    expect(out.ok).toBe(true);
    const gain = out.summary.gainPxPerDeg as { x: number; y: number };
    expect(gain.x).toBeCloseTo(1280 / 1.2, 6); // ≈ 1067 px/° against the default 50
    expect(gain.y).toBeCloseTo(720 / 0.8, 6); // 900 px/° against the default 47
  });

  it.each([
    { what: 'yaw only', yaw: 2.96, pitch: 15, reason: `head barely moved (yaw range 2.9°, minimum 3°). ${NOSE_HINT}` },
    { what: 'pitch only', yaw: 25, pitch: 1.5, reason: `head barely moved (pitch range 1.5°, minimum 2°). ${NOSE_HINT}` },
  ])('names only the axis that barely moved ($what)', ({ yaw, pitch, reason }) => {
    const hp = new HeadPointer({ autoNeutralMs: 0 });
    const { out } = calibrate(hp, linear(yaw, pitch));
    expect(out.ok).toBe(false);
    expect(out.summary.reason).toBe(reason);
    expect(hp.calibrated).toBe(false);
  });

  it('accepts spans just above the minimum; the thresholds are configurable', () => {
    expect(calibrate(new HeadPointer({ autoNeutralMs: 0 }), linear(3.05, 2.05)).out.ok).toBe(true);
    const strict = new HeadPointer({ autoNeutralMs: 0, minCalibRangeDeg: { yaw: 10, pitch: 2 } });
    const { out } = calibrate(strict, linear(8, 15));
    expect(out.ok).toBe(false);
    expect(out.summary.reason).toBe(`head barely moved (yaw range 8.0°, minimum 10°). ${NOSE_HINT}`);
  });
});
