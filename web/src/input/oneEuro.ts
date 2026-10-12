/**
 * 1€ filter (Casiez, Roussel & Vogel, CHI 2012): an adaptive low-pass filter whose cutoff
 * rises with signal speed, giving low jitter at rest and low lag during fast movements.
 *
 *   cutoff = minCutoff + beta * |dx/dt|
 *
 * Timestamps are in milliseconds; frequencies in Hz.
 */

export interface OneEuroParams {
  /** Minimum cutoff frequency (Hz). Lower = smoother at rest, more lag. */
  minCutoff: number;
  /** Speed coefficient. Higher = less lag during fast movement. */
  beta: number;
  /** Cutoff for the derivative filter (Hz). */
  dCutoff: number;
}

function smoothingFactor(cutoffHz: number, dtSec: number): number {
  const r = 2 * Math.PI * cutoffHz * dtSec;
  return r / (r + 1);
}

export class OneEuroFilter {
  private params: OneEuroParams;
  private xPrev: number | null = null;
  private dxPrev = 0;
  private tPrev = 0;

  constructor(params: OneEuroParams) {
    this.params = { ...params };
  }

  setParams(params: Partial<OneEuroParams>): void {
    this.params = { ...this.params, ...params };
  }

  reset(): void {
    this.xPrev = null;
    this.dxPrev = 0;
  }

  /** Filter value `x` observed at time `tMs`. */
  filter(x: number, tMs: number): number {
    if (this.xPrev === null) {
      this.xPrev = x;
      this.tPrev = tMs;
      this.dxPrev = 0;
      return x;
    }
    // Guard against duplicate/out-of-order timestamps.
    const dt = Math.max((tMs - this.tPrev) / 1000, 1e-3);
    const { minCutoff, beta, dCutoff } = this.params;

    const dx = (x - this.xPrev) / dt;
    const aD = smoothingFactor(dCutoff, dt);
    const dxHat = aD * dx + (1 - aD) * this.dxPrev;

    const cutoff = minCutoff + beta * Math.abs(dxHat);
    const a = smoothingFactor(cutoff, dt);
    const xHat = a * x + (1 - a) * this.xPrev;

    this.xPrev = xHat;
    this.dxPrev = dxHat;
    this.tPrev = tMs;
    return xHat;
  }
}

/** Convenience wrapper filtering a 2-D point with independent per-axis filters. */
export class OneEuroFilter2D {
  private fx: OneEuroFilter;
  private fy: OneEuroFilter;

  constructor(params: OneEuroParams) {
    this.fx = new OneEuroFilter(params);
    this.fy = new OneEuroFilter(params);
  }

  setParams(params: Partial<OneEuroParams>): void {
    this.fx.setParams(params);
    this.fy.setParams(params);
  }

  reset(): void {
    this.fx.reset();
    this.fy.reset();
  }

  filter(x: number, y: number, tMs: number): { x: number; y: number } {
    return { x: this.fx.filter(x, tMs), y: this.fy.filter(y, tMs) };
  }
}
