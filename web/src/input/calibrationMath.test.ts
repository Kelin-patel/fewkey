import { describe, expect, it } from 'vitest';
import type { CalibrationPointResult } from '../core/types.ts';
import { pxToDeg } from '../core/units.ts';
import {
  applyAffine,
  buildValidationReport,
  centralIndex,
  fitAffine,
  gridTargets,
  latestUsablePerTarget,
  median,
  pointStats,
  SampleWindow,
  solve3,
  trimmedMean,
  validationTargets,
  type AffinePair,
} from './calibrationMath.ts';

describe('median / trimmedMean', () => {
  it('median handles odd, even and empty inputs without mutating', () => {
    const xs = [5, 1, 3];
    expect(median(xs)).toBe(3);
    expect(xs).toEqual([5, 1, 3]);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNaN();
  });

  it('trimmedMean drops both tails', () => {
    // 10 values, 10 % trim removes the 1000 outlier and the smallest value.
    expect(trimmedMean([1, 2, 3, 4, 5, 6, 7, 8, 9, 1000], 0.1)).toBe(5.5);
    expect(trimmedMean([2, 4], 0)).toBe(3);
    expect(trimmedMean([])).toBeNaN();
  });
});

describe('solve3', () => {
  it('solves a well-posed system', () => {
    const s = solve3(
      [
        [2, 1, -1],
        [-3, -1, 2],
        [-2, 1, 2],
      ],
      [8, -11, -3],
    );
    expect(s).not.toBeNull();
    expect(s![0]).toBeCloseTo(2, 12);
    expect(s![1]).toBeCloseTo(3, 12);
    expect(s![2]).toBeCloseTo(-1, 12);
  });

  it('returns null for a singular system', () => {
    expect(
      solve3(
        [
          [1, 2, 3],
          [2, 4, 6],
          [0, 1, 1],
        ],
        [1, 2, 3],
      ),
    ).toBeNull();
  });
});

describe('fitAffine', () => {
  const truth = { a: [960, -60, 4] as [number, number, number], b: [540, 2.5, -57] as [number, number, number] };
  const grid: [number, number][] = [];
  for (const u of [-14, 0, 14]) for (const v of [-18, -9, 0]) grid.push([u, v]);

  it('recovers an exact affine map, including a large input offset', () => {
    const pairs: AffinePair[] = grid.map(([u, v]) => ({ u, v, ...applyAffine(truth, u, v) }));
    const fit = fitAffine(pairs)!;
    expect(fit).not.toBeNull();
    fit.coeffs.a.forEach((c, i) => expect(c).toBeCloseTo(truth.a[i], 8));
    fit.coeffs.b.forEach((c, i) => expect(c).toBeCloseTo(truth.b[i], 8));
    expect(fit.rmsResidual).toBeLessThan(1e-8);
  });

  it('is the least-squares solution under noise (residuals orthogonal to the regressors)', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 20;
    const pairs: AffinePair[] = grid.map(([u, v]) => {
      const p = applyAffine(truth, u, v);
      return { u, v, x: p.x + rnd(), y: p.y + rnd() };
    });
    const fit = fitAffine(pairs)!;
    let ex = 0;
    let exu = 0;
    let exv = 0;
    for (const p of pairs) {
      const q = applyAffine(fit.coeffs, p.u, p.v);
      ex += p.x - q.x;
      exu += (p.x - q.x) * p.u;
      exv += (p.x - q.x) * p.v;
    }
    expect(Math.abs(ex)).toBeLessThan(1e-8);
    expect(Math.abs(exu)).toBeLessThan(1e-7);
    expect(Math.abs(exv)).toBeLessThan(1e-7);
    expect(fit.residuals).toHaveLength(9);
    expect(fit.rmsResidual).toBeGreaterThan(0);
  });

  it('returns null for fewer than 3 points or collinear inputs', () => {
    expect(fitAffine([{ u: 0, v: 0, x: 0, y: 0 }, { u: 1, v: 1, x: 1, y: 1 }])).toBeNull();
    const collinear: AffinePair[] = [-10, 0, 10, 20].map((u) => ({ u, v: 2 * u + 1, x: u, y: u }));
    expect(fitAffine(collinear)).toBeNull();
    const noVertical: AffinePair[] = [-10, 0, 10].flatMap((u) => [
      { u, v: 5, x: u, y: 0 },
      { u, v: 5, x: u, y: 1 },
    ]);
    expect(fitAffine(noVertical)).toBeNull();
  });
});

describe('pointStats / buildValidationReport', () => {
  it('computes accuracy (offset of the mean) and precision (RMS spread)', () => {
    const r = pointStats(
      [
        { x: 9, y: 0 },
        { x: 11, y: 0 },
        { x: 10, y: 2 },
        { x: 10, y: -2 },
      ],
      { x: 7, y: 4 },
    );
    expect(r.n).toBe(4);
    expect(r.mean).toEqual({ x: 10, y: 0 });
    expect(r.errPx).toBeCloseTo(5, 12);
    expect(r.sdPx).toBeCloseTo(Math.sqrt((1 + 1 + 4 + 4) / 4), 12);
  });

  it('marks empty points with NaN', () => {
    const r = pointStats([], { x: 1, y: 1 });
    expect(r.n).toBe(0);
    expect(r.errPx).toBeNaN();
    expect(r.sdPx).toBeNaN();
  });

  it('averages over measured points and converts to degrees', () => {
    const display = { pxPerCm: 40, viewingDistanceCm: 60 };
    const mk = (errPx: number, sdPx: number, n = 10): CalibrationPointResult => ({
      target: { x: 0, y: 0 },
      mean: { x: errPx, y: 0 },
      n,
      errPx,
      sdPx,
    });
    const rep = buildValidationReport([mk(10, 4), mk(30, 8), mk(20, 6), mk(NaN, NaN, 0)], 'gaze', display);
    expect(rep.channel).toBe('gaze');
    expect(rep.points).toHaveLength(4);
    expect(rep.meanErrPx).toBeCloseTo(20, 12);
    expect(rep.medianErrPx).toBeCloseTo(20, 12);
    expect(rep.meanSdPx).toBeCloseTo(6, 12);
    expect(rep.meanErrDeg).toBeCloseTo(pxToDeg(20, display), 12);
    expect(rep.meanSdDeg).toBeCloseTo(pxToDeg(6, display), 12);
  });
});

describe('target layouts', () => {
  it('3×3 grid at 10/50/90 %', () => {
    const t = gridTargets(1000, 500);
    expect(t).toHaveLength(9);
    expect(t[0]).toEqual({ x: 100, y: 50 });
    expect(t[4]).toEqual({ x: 500, y: 250 });
    expect(t[8]).toEqual({ x: 900, y: 450 });
  });

  it('validation: centre first, then ±25 %', () => {
    const t = validationTargets(1000, 800);
    expect(t[0]).toEqual({ x: 500, y: 400 });
    expect(t.slice(1)).toEqual([
      { x: 250, y: 200 },
      { x: 750, y: 200 },
      { x: 250, y: 600 },
      { x: 750, y: 600 },
    ]);
  });
});

describe('SampleWindow / latestUsablePerTarget / centralIndex', () => {
  it('discards samples inside the settle period', () => {
    const w = new SampleWindow({ x: 100, y: 100 }, 1000, 700);
    expect(w.add({ x: 0, y: 0 }, 1500)).toBe(false);
    expect(w.add({ x: 102, y: 100 }, 1700)).toBe(true);
    expect(w.add({ x: 98, y: 100 }, 2000)).toBe(true);
    expect(w.n).toBe(2);
    expect(w.result().mean).toEqual({ x: 100, y: 100 });
    expect(w.result().errPx).toBe(0);
  });

  it('keeps the latest usable attempt per target', () => {
    const A = { x: 10, y: 10 };
    const B = { x: 90, y: 10 };
    const attempts = [
      { target: A, n: 2, tag: 'a1' },
      { target: B, n: 9, tag: 'b1' },
      { target: A, n: 8, tag: 'a2' },
      { target: B, n: 1, tag: 'b2' },
      { target: { x: 50, y: 50 }, n: 0, tag: 'c1' },
    ];
    expect(latestUsablePerTarget(attempts, 5).map((a) => a.tag)).toEqual(['a2', 'b1']);
  });

  it('centralIndex picks the sample closest to the mean', () => {
    expect(centralIndex([])).toBe(-1);
    expect(
      centralIndex([
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 4, y: 1 },
        { x: 6, y: -1 },
      ]),
    ).toBe(2);
  });
});
