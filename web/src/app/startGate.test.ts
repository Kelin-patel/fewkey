import { describe, expect, it } from 'vitest';
import { degToPx, pxToDeg } from '../core/units.ts';
import {
  DriftCollector,
  START_TARGET_ID,
  START_TARGET_MIN_PX,
  measureDrift,
  rectCenter,
  startTargetRect,
  startTargetSpec,
} from './startGate.ts';

const DISPLAY = { pxPerCm: 40, viewingDistanceCm: 60 };
const REGION = { x: 0, y: 0, w: 1600, h: 900 };
const PANEL = { x: 16, y: 470, w: 1568, h: 150 };

describe('startTargetRect', () => {
  it('is centred horizontally and on the text panel vertically', () => {
    const r = startTargetRect(REGION, PANEL, DISPLAY);
    expect(rectCenter(r).x).toBeCloseTo(800);
    expect(rectCenter(r).y).toBeCloseTo(PANEL.y + PANEL.h / 2);
    expect(r.w).toBe(r.h);
  });

  it('uses 4 degrees, but never exceeds the panel height nor drops below the minimum', () => {
    const tall = { ...PANEL, h: 400 };
    expect(startTargetRect(REGION, tall, DISPLAY).w).toBeCloseTo(degToPx(4, DISPLAY));
    expect(startTargetRect(REGION, PANEL, DISPLAY).h).toBe(150);
    const tiny = { pxPerCm: 10, viewingDistanceCm: 30 }; // 4° ≈ 21 px
    expect(startTargetRect(REGION, tall, tiny).w).toBe(START_TARGET_MIN_PX);
  });

  it('builds a ui dwell target without repeat', () => {
    const spec = startTargetSpec({ x: 1, y: 2, w: 3, h: 4 });
    expect(spec).toMatchObject({ id: START_TARGET_ID, role: 'ui', enabled: true, allowRepeat: false });
    expect(spec.dwellScale).toBeUndefined();
  });
});

describe('measureDrift', () => {
  const center = { x: 500, y: 300 };

  it('uses the median offset, robust to an outlier', () => {
    const samples = [
      { x: 510, y: 296 },
      { x: 512, y: 294 },
      { x: 511, y: 295 },
      { x: 900, y: 900 },
      { x: 509, y: 297 },
    ];
    const d = measureDrift(samples, center, DISPLAY, 0.1, true);
    expect(d.dx).toBe(11);
    expect(d.dy).toBe(-4);
    expect(d.distDeg).toBeCloseTo(pxToDeg(Math.hypot(11, 4), DISPLAY), 3);
    expect(d.applied).toBe(true);
  });

  it('applies only above the threshold and only when allowed', () => {
    const near = [{ x: 505, y: 300 }];
    expect(measureDrift(near, center, DISPLAY, 1.5, true).applied).toBe(false);
    const far = [{ x: 500 + degToPx(2, DISPLAY), y: 300 }];
    expect(measureDrift(far, center, DISPLAY, 1.5, true).applied).toBe(true);
    expect(measureDrift(far, center, DISPLAY, 1.5, false).applied).toBe(false);
  });

  it('reports no drift without samples', () => {
    expect(measureDrift([], center, DISPLAY, 0, true)).toEqual({ dx: 0, dy: 0, distDeg: 0, applied: false });
  });

  it('rounds dx and dy to 0.1 px', () => {
    const d = measureDrift([{ x: 500.123, y: 299.987 }], center, DISPLAY, 1, true);
    expect(d.dx).toBe(0.1);
    expect(d.dy).toBe(0);
  });
});

describe('DriftCollector', () => {
  const s = (x: number, valid = true) => ({ x, y: 0, t: 0, valid });

  it('collects valid samples only while the target is active', () => {
    const c = new DriftCollector();
    c.add(s(1));
    c.enter(false);
    c.add(s(2));
    c.add(s(3, false));
    c.exit();
    c.add(s(4));
    expect(c.samples().map((p) => p.x)).toEqual([2]);
  });

  it('continues on resume and restarts on a fresh activation', () => {
    const c = new DriftCollector();
    c.enter(false);
    c.add(s(1));
    c.exit();
    c.enter(true);
    c.add(s(2));
    expect(c.samples().map((p) => p.x)).toEqual([1, 2]);
    c.exit();
    c.enter(false);
    c.add(s(3));
    expect(c.samples().map((p) => p.x)).toEqual([3]);
  });
});
