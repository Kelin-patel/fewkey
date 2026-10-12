// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CalibrationPointResult, Point } from '../../core/types.ts';
import type { CalibratableSource, CalibrationOutcome } from '../calibratable.ts';
import { gridTargets } from '../calibrationMath.ts';
import { CalibrationScreen } from './CalibrationScreen.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeSource implements CalibratableSource {
  readonly kind: 'head' | 'gaze' = 'gaze';
  log: string[] = [];
  targets: Point[] = [];
  /** n returned by successive endPoint() calls (default 30). */
  nQueue: number[] = [];
  outcome: CalibrationOutcome = { ok: true, summary: { fit: 'test' } };
  status = () => 'needs-calibration' as const;
  start = async () => {};
  stop() {}
  subscribe = () => () => {};
  onStatus = () => () => {};
  latest = () => null;
  applyOffset() {}
  info = () => ({});
  beginCalibration = vi.fn(() => {
    this.log.push('begin');
  });
  beginPoint = vi.fn((t: Point) => {
    this.log.push('point');
    this.targets.push(t);
  });
  endPoint = vi.fn((): CalibrationPointResult => {
    const n = this.nQueue.shift() ?? 30;
    this.log.push(`end:${n}`);
    const t = this.targets.at(-1)!;
    return { target: t, mean: t, n, errPx: 0, sdPx: 1 };
  });
  finishCalibration = vi.fn(async () => {
    this.log.push('finish');
    return this.outcome;
  });
  cancelCalibration = vi.fn(() => {
    this.log.push('cancel');
  });
  resetCalibration = vi.fn();
}

class FakeHeadSource extends FakeSource {
  override readonly kind = 'head' as const;
  recenterResults: boolean[] = [];
  recenter = vi.fn(() => {
    this.log.push('recenter');
    return this.recenterResults.shift() ?? true;
  });
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const key = (k: string) => act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: k })));
const dotAt = () => {
  const el = container.querySelector<HTMLElement>('.fk-cal-dot-core');
  return el ? { x: parseFloat(el.style.left), y: parseFloat(el.style.top) } : null;
};

function render(source: FakeSource, channel: 'head' | 'gaze') {
  const onDone = vi.fn();
  const onCancel = vi.fn();
  act(() => root.render(<CalibrationScreen source={source} channel={channel} onDone={onDone} onCancel={onCancel} />));
  return { onDone, onCancel };
}

describe('CalibrationScreen', () => {
  it('head: countdown, neutral recenter, 9 random points (weak point repeated), then finish', async () => {
    const src = new FakeHeadSource();
    src.nQueue = [2]; // the first point gets too few samples and is repeated
    const { onDone } = render(src, 'head');
    const overlay = container.querySelector('.fk-cal-overlay')!;
    expect(overlay.className).not.toContain('fk-cal-show-cursor'); // cursor hidden
    expect(container.textContent).toContain('Point your nose at each dot');
    expect(container.textContent).toContain('Starting in 3');

    await advance(3000);
    expect(src.beginCalibration).toHaveBeenCalledTimes(1);
    expect(dotAt()).toEqual({ x: window.innerWidth / 2, y: window.innerHeight / 2 }); // neutral dot
    await advance(700 + 600);
    expect(src.recenter).toHaveBeenCalledTimes(1);

    // First point: dot shown where beginPoint was told; repeated after n = 2.
    expect(dotAt()).toEqual(src.targets[0]);
    await advance(1700);
    expect(src.targets[1]).toEqual(src.targets[0]);
    expect(container.textContent).toContain('Once more');
    await advance(1700 * 9);
    expect(src.endPoint).toHaveBeenCalledTimes(10);
    expect(src.finishCalibration).toHaveBeenCalledTimes(1);

    expect(onDone).toHaveBeenCalledTimes(1);
    const out = onDone.mock.calls[0][0] as CalibrationOutcome;
    expect(out.ok).toBe(true);
    expect(out.summary.fit).toBe('test');
    const proc = out.summary.procedure as {
      order: Point[];
      pointResults: unknown[];
      neutral: unknown;
      settleMs: number;
      collectMs: number;
    };
    const key2 = (p: Point) => `${p.x},${p.y}`;
    expect(proc.order.map(key2).sort()).toEqual(gridTargets(window.innerWidth, window.innerHeight).map(key2).sort());
    expect(proc.pointResults).toHaveLength(10);
    expect(proc.neutral).toEqual({ ok: true, attempts: 1 });
    expect([proc.settleMs, proc.collectMs]).toEqual([700, 1000]);
    expect(src.log.filter((l) => l === 'cancel')).toHaveLength(0);
  });

  it('gaze: no neutral step, gaze timing, Space skips the countdown', async () => {
    const src = new FakeSource();
    const { onDone } = render(src, 'gaze');
    expect(container.textContent).toContain('Look at each dot');
    await advance(100);
    key(' ');
    await advance(0);
    expect(src.beginCalibration).toHaveBeenCalledTimes(1);
    expect(src.beginPoint).toHaveBeenCalledTimes(1);
    await advance(2000 * 9);
    expect(src.endPoint).toHaveBeenCalledTimes(9);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect((onDone.mock.calls[0][0] as CalibrationOutcome).summary.procedure).toMatchObject({
      settleMs: 800,
      collectMs: 1200,
      neutral: null,
    });
  });

  it('Esc cancels the run and the source calibration', async () => {
    const src = new FakeSource();
    const { onDone, onCancel } = render(src, 'gaze');
    await advance(3000 + 2000 * 2 + 500);
    key('Escape');
    expect(src.cancelCalibration).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);
    await advance(30_000);
    expect(src.finishCalibration).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('unmounting mid-run cancels the source calibration', async () => {
    const src = new FakeSource();
    render(src, 'gaze');
    await advance(4000);
    act(() => root.render(<></>));
    expect(src.cancelCalibration).toHaveBeenCalledTimes(1);
  });

  it('forwards a failed fit', async () => {
    const src = new FakeSource();
    src.outcome = { ok: false, summary: { reason: 'degenerate' } };
    const { onDone } = render(src, 'gaze');
    await advance(3000 + 2000 * 9);
    expect(onDone.mock.calls[0][0]).toMatchObject({ ok: false, summary: { reason: 'degenerate' } });
  });

  it('retries the neutral step while the face is not found', async () => {
    const src = new FakeHeadSource();
    src.recenterResults = [false, true];
    render(src, 'head');
    await advance(3000 + 1300);
    expect(container.textContent).toContain('Face not found');
    await advance(1300);
    expect(src.recenter).toHaveBeenCalledTimes(2);
    expect(src.beginPoint).toHaveBeenCalledTimes(1);
  });
});
