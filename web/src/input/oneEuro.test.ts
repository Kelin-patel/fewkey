import { describe, expect, it } from 'vitest';
import { OneEuroFilter, OneEuroFilter2D } from './oneEuro.ts';

/** Deterministic uniform noise in [-a, a]. */
function noise(seed: number, a: number) {
  let s = seed;
  return () => ((s = (s * 16807) % 2147483647) / 2147483647 - 0.5) * 2 * a;
}

const HEAD = { minCutoff: 0.5, beta: 0.1, dCutoff: 1.0 };

describe('OneEuroFilter', () => {
  it('passes the first sample through and holds a constant signal exactly', () => {
    const f = new OneEuroFilter(HEAD);
    expect(f.filter(7, 0)).toBe(7);
    for (let i = 1; i < 30; i++) expect(f.filter(7, i * 33)).toBe(7);
  });

  it('reduces jitter at rest (30 Hz, ±0.5° uniform noise)', () => {
    const f = new OneEuroFilter(HEAD);
    const rnd = noise(1, 0.5);
    let rawSS = 0;
    let outSS = 0;
    let n = 0;
    for (let i = 0; i < 600; i++) {
      const raw = 5 + rnd();
      const out = f.filter(raw, (i * 1000) / 30);
      if (i > 60) {
        rawSS += (raw - 5) ** 2;
        outSS += (out - 5) ** 2;
        n++;
      }
    }
    expect(Math.sqrt(outSS / n)).toBeLessThan(0.5 * Math.sqrt(rawSS / n));
  });

  it('converges after a step and lags less with a larger beta', () => {
    const settle = (beta: number) => {
      const f = new OneEuroFilter({ minCutoff: 0.5, beta, dCutoff: 1 });
      let last = 0;
      let t90 = -1;
      for (let i = 0; i < 90; i++) {
        const t = (i * 1000) / 30;
        last = f.filter(i < 10 ? 0 : 20, t);
        if (i >= 10 && t90 < 0 && last >= 18) t90 = t;
      }
      return { last, t90 };
    };
    const slow = settle(0);
    const fast = settle(0.1);
    expect(fast.last).toBeCloseTo(20, 1);
    expect(fast.t90).toBeGreaterThan(0);
    expect(slow.t90 < 0 || fast.t90 < slow.t90).toBe(true);
  });

  it('reset() forgets the state', () => {
    const f = new OneEuroFilter(HEAD);
    f.filter(0, 0);
    f.filter(0, 33);
    f.reset();
    expect(f.filter(100, 66)).toBe(100);
  });

  it('stays finite for duplicate timestamps', () => {
    const f = new OneEuroFilter(HEAD);
    f.filter(1, 100);
    expect(Number.isFinite(f.filter(2, 100))).toBe(true);
  });

  it('setParams changes the smoothing', () => {
    const a = new OneEuroFilter(HEAD);
    const b = new OneEuroFilter(HEAD);
    b.setParams({ minCutoff: 10 });
    a.filter(0, 0);
    b.filter(0, 0);
    expect(b.filter(10, 33)).toBeGreaterThan(a.filter(10, 33));
  });
});

describe('OneEuroFilter2D', () => {
  it('filters the axes independently', () => {
    const f = new OneEuroFilter2D(HEAD);
    f.filter(0, 0, 0);
    const p = f.filter(10, 0, 33);
    expect(p.y).toBe(0);
    expect(p.x).toBeGreaterThan(0);
    expect(p.x).toBeLessThan(10);
    f.reset();
    expect(f.filter(3, 4, 66)).toEqual({ x: 3, y: 4 });
  });
});
