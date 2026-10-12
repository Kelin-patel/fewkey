/**
 * DOM-free numerics shared by calibration and validation of the camera pointer sources:
 * robust location estimates, a least-squares 2-D affine fit, per-point accuracy/precision
 * statistics, and the standard target layouts (ARCHITECTURE §5).
 */
import type {
  CalibrationPointResult,
  ChannelKind,
  DisplayGeometry,
  Point,
  ValidationReport,
} from '../core/types.ts';
import { pxToDeg } from '../core/units.ts';

/**
 * A calibration/validation point with fewer valid samples than this is repeated (calibration)
 * or flagged (validation). Value from ARCHITECTURE §5 / docs/research/webeyetrack.md §4.
 */
export const MIN_POINT_SAMPLES = 5;

/** Grid fractions of the 3×3 calibration layout (ARCHITECTURE §5; ±0.4 normalised, as in the WebEyeTrack demo). */
export const CALIBRATION_GRID_FRACS: readonly number[] = [0.1, 0.5, 0.9];

/** Offset of the four non-centre validation points from the centre, as a fraction of the viewport. */
export const VALIDATION_OFFSET_FRAC = 0.25;

/**
 * Per-point timing (ARCHITECTURE §5). Each target is shown for settleMs + collectMs. Samples from
 * the first settleMs are discarded while the head or eyes travel to the dot.
 * Head: median over 1000 ms after 700 ms. Gaze: 1200 ms after 800 ms (saccade plus WebEyeTrack's
 * ~70 ms pipeline latency).
 */
export const CALIBRATION_TIMING = {
  mouse: { settleMs: 700, collectMs: 1000 },
  head: { settleMs: 700, collectMs: 1000 },
  gaze: { settleMs: 800, collectMs: 1200 },
} as const satisfies Record<ChannelKind, { settleMs: number; collectMs: number }>;

/** Validation: discard 700 ms, then collect 1000 ms per point, for every channel (ARCHITECTURE §5). */
export const VALIDATION_TIMING = { settleMs: 700, collectMs: 1000 } as const;

/** Viewport size in CSS px (window.innerWidth × innerHeight). */
export interface Viewport {
  w: number;
  h: number;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Median of `values`; NaN for an empty input. */
export function median(values: readonly number[]): number {
  const n = values.length;
  if (n === 0) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const mid = n >> 1;
  return n % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Mean after discarding `trimFrac` of the values at each end (0.1 → 10 % low + 10 % high).
 * Used for timing summaries, where the first inference (shader compilation, several seconds)
 * would otherwise dominate a plain mean. NaN for an empty input.
 */
export function trimmedMean(values: readonly number[], trimFrac = 0.1): number {
  const n = values.length;
  if (n === 0) return NaN;
  const k = Math.floor(n * clamp(trimFrac, 0, 0.49));
  const s = [...values].sort((a, b) => a - b).slice(k, n - k);
  let sum = 0;
  for (const v of s) sum += v;
  return sum / s.length;
}

export function meanPoint(points: readonly Point[]): Point {
  if (points.length === 0) return { x: NaN, y: NaN };
  let sx = 0;
  let sy = 0;
  for (const p of points) {
    sx += p.x;
    sy += p.y;
  }
  return { x: sx / points.length, y: sy / points.length };
}

/**
 * Index of the point closest to the mean of all points (-1 for an empty input). This is how the
 * WebEyeTrack demo picks one representative sample per calibration target.
 */
export function centralIndex(points: readonly Point[]): number {
  if (points.length === 0) return -1;
  const m = meanPoint(points);
  let best = 0;
  let bestD = Infinity;
  points.forEach((p, i) => {
    const d = (p.x - m.x) ** 2 + (p.y - m.y) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

// ---------------------------------------------------------------------------
// Affine fit: x = a0 + a1·u + a2·v,  y = b0 + b1·u + b2·v
// ---------------------------------------------------------------------------

export interface AffineCoeffs {
  /** x = a[0] + a[1]·u + a[2]·v */
  a: [number, number, number];
  /** y = b[0] + b[1]·u + b[2]·v */
  b: [number, number, number];
}

export interface AffinePair {
  /** Input coordinates (e.g. yaw, pitch in degrees). */
  u: number;
  v: number;
  /** Output coordinates (e.g. target position in px). */
  x: number;
  y: number;
}

export interface AffineFit {
  coeffs: AffineCoeffs;
  /** Euclidean residual of every pair under the fitted map, in output units. */
  residuals: number[];
  rmsResidual: number;
}

export function applyAffine(c: AffineCoeffs, u: number, v: number): Point {
  return { x: c.a[0] + c.a[1] * u + c.a[2] * v, y: c.b[0] + c.b[1] * u + c.b[2] * v };
}

/**
 * Solve the 3×3 system A·s = rhs by Gaussian elimination with partial pivoting. Returns null
 * when A is (numerically) singular: a pivot below 1e-10 × the largest |A_ij|.
 */
export function solve3(A: readonly (readonly number[])[], rhs: readonly number[]): [number, number, number] | null {
  const m = A.map((row, i) => [row[0], row[1], row[2], rhs[i]]);
  let scale = 0;
  for (const row of A) for (const v of row) scale = Math.max(scale, Math.abs(v));
  if (!(scale > 0) || !Number.isFinite(scale)) return null;
  const tol = 1e-10 * scale;
  for (let col = 0; col < 3; col++) {
    let piv = col;
    for (let r = col + 1; r < 3; r++) if (Math.abs(m[r][col]) > Math.abs(m[piv][col])) piv = r;
    if (Math.abs(m[piv][col]) < tol) return null;
    [m[col], m[piv]] = [m[piv], m[col]];
    for (let r = col + 1; r < 3; r++) {
      const f = m[r][col] / m[col][col];
      for (let c = col; c < 4; c++) m[r][c] -= f * m[col][c];
    }
  }
  const s: [number, number, number] = [0, 0, 0];
  for (let r = 2; r >= 0; r--) {
    let acc = m[r][3];
    for (let c = r + 1; c < 3; c++) acc -= m[r][c] * s[c];
    s[r] = acc / m[r][r];
  }
  return s;
}

/**
 * Least-squares affine map from (u, v) to (x, y), solved independently for x and y through the
 * 3×3 normal equations. The inputs are centred first, which keeps the system well conditioned
 * when u and v sit far from 0 (e.g. a pitch offset of 10–20°). The coefficients are then
 * converted back to the uncentred form.
 *
 * Returns null with fewer than 3 pairs, or when the inputs do not span two dimensions (all
 * points collinear in (u, v), e.g. the participant never moved the head vertically), because
 * the map is then not identifiable.
 */
export function fitAffine(pairs: readonly AffinePair[]): AffineFit | null {
  const n = pairs.length;
  if (n < 3) return null;
  let mu = 0;
  let mv = 0;
  for (const p of pairs) {
    mu += p.u;
    mv += p.v;
  }
  mu /= n;
  mv /= n;
  let suu = 0;
  let suv = 0;
  let svv = 0;
  let sx = 0;
  let sy = 0;
  let sux = 0;
  let svx = 0;
  let suy = 0;
  let svy = 0;
  for (const p of pairs) {
    const du = p.u - mu;
    const dv = p.v - mv;
    suu += du * du;
    suv += du * dv;
    svv += dv * dv;
    sx += p.x;
    sy += p.y;
    sux += du * p.x;
    svx += dv * p.x;
    suy += du * p.y;
    svy += dv * p.y;
  }
  const N = [
    [n, 0, 0],
    [0, suu, suv],
    [0, suv, svv],
  ];
  const cx = solve3(N, [sx, sux, svx]);
  const cy = solve3(N, [sy, suy, svy]);
  if (!cx || !cy) return null;
  // Undo the centring: x = c0 + c1·(u − mu) + c2·(v − mv).
  const coeffs: AffineCoeffs = {
    a: [cx[0] - cx[1] * mu - cx[2] * mv, cx[1], cx[2]],
    b: [cy[0] - cy[1] * mu - cy[2] * mv, cy[1], cy[2]],
  };
  const residuals = pairs.map((p) => {
    const q = applyAffine(coeffs, p.u, p.v);
    return Math.hypot(q.x - p.x, q.y - p.y);
  });
  const rmsResidual = Math.sqrt(residuals.reduce((acc, r) => acc + r * r, 0) / n);
  return { coeffs, residuals, rmsResidual };
}

// ---------------------------------------------------------------------------
// Per-point statistics and validation report
// ---------------------------------------------------------------------------

/**
 * Accuracy and precision of the samples collected for one target: mean position, offset of the
 * mean from the target (errPx) and RMS distance of the samples from their mean (sdPx).
 * With no samples, mean/errPx/sdPx are NaN (serialised as null in JSON logs).
 */
export function pointStats(samples: readonly Point[], target: Point): CalibrationPointResult {
  const n = samples.length;
  const mean = meanPoint(samples);
  if (n === 0) return { target: { ...target }, mean, n: 0, errPx: NaN, sdPx: NaN };
  let ss = 0;
  for (const p of samples) ss += (p.x - mean.x) ** 2 + (p.y - mean.y) ** 2;
  return {
    target: { ...target },
    mean,
    n,
    errPx: Math.hypot(mean.x - target.x, mean.y - target.y),
    sdPx: Math.sqrt(ss / n),
  };
}

/**
 * Summarise validation points. Means are taken over points that received at least one valid
 * sample; a point with n = 0 is kept in `points` so the caller can see (and reject) it.
 * Degrees use the session display geometry (pxToDeg, ARCHITECTURE §4).
 */
export function buildValidationReport(
  points: readonly CalibrationPointResult[],
  channel: ChannelKind,
  display: DisplayGeometry,
): ValidationReport {
  const measured = points.filter((p) => p.n > 0);
  const errs = measured.map((p) => p.errPx);
  const sds = measured.map((p) => p.sdPx);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
  const meanErrPx = avg(errs);
  const meanSdPx = avg(sds);
  return {
    channel,
    points: points.map((p) => ({ ...p, target: { ...p.target }, mean: { ...p.mean } })),
    meanErrPx,
    medianErrPx: median(errs),
    meanSdPx,
    meanErrDeg: pxToDeg(meanErrPx, display),
    meanSdDeg: pxToDeg(meanSdPx, display),
  };
}

// ---------------------------------------------------------------------------
// Target layouts
// ---------------------------------------------------------------------------

/** Row-major grid of targets at the given fractions of a w×h viewport (default 3×3 at 10/50/90 %). */
export function gridTargets(w: number, h: number, fracs: readonly number[] = CALIBRATION_GRID_FRACS): Point[] {
  const out: Point[] = [];
  for (const fy of fracs) for (const fx of fracs) out.push({ x: fx * w, y: fy * h });
  return out;
}

/** The 5 validation targets: centre first, then (±25 %, ±25 %) around it (ARCHITECTURE §5). */
export function validationTargets(w: number, h: number): Point[] {
  const d = VALIDATION_OFFSET_FRAC;
  return [
    { x: 0.5 * w, y: 0.5 * h },
    { x: (0.5 - d) * w, y: (0.5 - d) * h },
    { x: (0.5 + d) * w, y: (0.5 - d) * h },
    { x: (0.5 - d) * w, y: (0.5 + d) * h },
    { x: (0.5 + d) * w, y: (0.5 + d) * h },
  ];
}

// ---------------------------------------------------------------------------
// Collection windows
// ---------------------------------------------------------------------------

/**
 * Collects the valid pointer samples shown for one target, ignoring those captured during the
 * first `discardMs` (the eyes/head are still travelling to the new dot).
 */
export class SampleWindow {
  readonly target: Point;
  readonly tStart: number;
  readonly discardMs: number;
  private readonly pts: Point[] = [];

  constructor(target: Point, tStart: number, discardMs: number) {
    this.target = { ...target };
    this.tStart = tStart;
    this.discardMs = discardMs;
  }

  /** Time from which samples are kept. */
  get tCollect(): number {
    return this.tStart + this.discardMs;
  }

  /** Add a valid sample captured at `t`; returns false (and ignores it) during the discard period. */
  add(p: Point, t: number): boolean {
    if (t < this.tCollect) return false;
    this.pts.push({ x: p.x, y: p.y });
    return true;
  }

  get n(): number {
    return this.pts.length;
  }

  samples(): readonly Point[] {
    return this.pts;
  }

  result(): CalibrationPointResult {
    return pointStats(this.pts, this.target);
  }
}

/**
 * From a sequence of collection attempts (a point may be repeated when it got too few samples),
 * keep, for each distinct target, the most recent attempt with at least `minN` samples.
 * Targets are compared after rounding to whole px. Output order = first appearance of the target.
 */
export function latestUsablePerTarget<T extends { target: Point; n: number }>(
  attempts: readonly T[],
  minN: number,
): T[] {
  const byTarget = new Map<string, T | null>();
  for (const a of attempts) {
    const key = `${Math.round(a.target.x)},${Math.round(a.target.y)}`;
    if (!byTarget.has(key)) byTarget.set(key, null);
    if (a.n >= minN) byTarget.set(key, a);
  }
  return [...byTarget.values()].filter((a): a is T => a !== null);
}
