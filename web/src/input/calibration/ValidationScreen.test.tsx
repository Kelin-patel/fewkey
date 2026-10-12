// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelKind, PointerSample, PointerSource, ValidationReport } from '../../core/types.ts';
import { pxToDeg } from '../../core/units.ts';
import { ValidationScreen } from './ValidationScreen.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DISPLAY = { pxPerCm: 40, viewingDistanceCm: 60 };

/** Emits a sample every 33 ms at the currently shown dot + `offset` (a pointer that "looks" at it). */
class DotFollower implements PointerSource {
  readonly kind = 'gaze' as const;
  offset = { x: 6, y: 8 };
  valid = true;
  private cbs = new Set<(s: PointerSample) => void>();
  private timer = setInterval(() => {
    const el = document.querySelector<HTMLElement>('.fk-cal-dot-core');
    if (!el) return;
    const s = {
      x: parseFloat(el.style.left) + this.offset.x,
      y: parseFloat(el.style.top) + this.offset.y,
      t: performance.now(),
      valid: this.valid,
    };
    for (const cb of this.cbs) cb(s);
  }, 33);
  status = () => 'ready' as const;
  start = async () => {};
  stop() {
    clearInterval(this.timer);
  }
  subscribe(cb: (s: PointerSample) => void) {
    this.cbs.add(cb);
    return () => this.cbs.delete(cb);
  }
  get listeners() {
    return this.cbs.size;
  }
  onStatus = () => () => {};
  latest = () => null;
  applyOffset() {}
  info = () => ({});
}

let container: HTMLDivElement;
let root: Root;
let src: DotFollower;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  src = new DotFollower();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  src.stop();
  vi.useRealTimers();
});

/**
 * Advance fake time in 50 ms act() chunks. React commits state updates at the end of each act()
 * scope, so this lets the dot move (and the fake pointer follow it) as it would in a browser.
 */
async function advance(ms: number) {
  for (let done = 0; done < ms; done += 50) {
    await act(async () => void (await vi.advanceTimersByTimeAsync(Math.min(50, ms - done))));
  }
}
const key = (k: string) => act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: k })));

function render(acceptPx = 50, display = DISPLAY, channel: ChannelKind = 'gaze') {
  const onAccept = vi.fn();
  const onRecalibrate = vi.fn();
  act(() =>
    root.render(
      <ValidationScreen
        source={src}
        channel={channel}
        display={display}
        acceptPx={acceptPx}
        onAccept={onAccept}
        onRecalibrate={onRecalibrate}
      />,
    ),
  );
  return { onAccept, onRecalibrate };
}

describe('ValidationScreen', () => {
  it('keeps the system cursor visible while measuring the mouse, but hides it for head and gaze', async () => {
    render(50, DISPLAY, 'mouse');
    await advance(2000);
    expect(container.querySelector('.fk-cal-dot-core')).not.toBeNull();
    expect(container.querySelector('.fk-cal-overlay')!.className).toContain('fk-cal-show-cursor');
    act(() => root.unmount());
    root = createRoot(container);
    render(50, DISPLAY, 'head');
    await advance(2000);
    expect(container.querySelector('.fk-cal-overlay')!.className).not.toContain('fk-cal-show-cursor');
  });

  it('validates head closed loop (pointer drawn) and gaze open loop, and records it in the report', async () => {
    const head = render(50, DISPLAY, 'head');
    await advance(2000);
    expect(container.querySelector('[data-testid="pointer-cursor"]')).not.toBeNull();
    await advance(1700 * 5);
    key('Enter');
    expect((head.onAccept.mock.calls[0][0] as ValidationReport).cursorShown).toBe(true);

    act(() => root.unmount());
    root = createRoot(container);
    const gaze = render(50, DISPLAY, 'gaze');
    await advance(2000);
    expect(container.querySelector('[data-testid="pointer-cursor"]')).toBeNull();
    await advance(1700 * 5);
    key('Enter');
    expect((gaze.onAccept.mock.calls[0][0] as ValidationReport).cursorShown).toBe(false);
  });

  it('measures 5 points (centre first) and accepts with Enter exactly once', async () => {
    const { onAccept, onRecalibrate } = render();
    await advance(2000);
    const first = container.querySelector<HTMLElement>('.fk-cal-dot-core')!;
    expect(parseFloat(first.style.left)).toBe(window.innerWidth / 2);
    expect(parseFloat(first.style.top)).toBe(window.innerHeight / 2);
    expect(container.querySelector('.fk-cal-overlay')!.className).not.toContain('fk-cal-show-cursor');
    await advance(1700 * 5);

    expect(container.textContent).toContain('Validation passed');
    expect(container.querySelector('.fk-cal-overlay')!.className).toContain('fk-cal-show-cursor');
    expect(src.listeners).toBe(0);
    key('Enter');
    key('Enter');
    act(() => container.querySelectorAll('button')[0].click()); // Recalibrate after deciding: ignored
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(onRecalibrate).not.toHaveBeenCalled();

    const report = onAccept.mock.calls[0][0] as ValidationReport;
    expect(report.channel).toBe('gaze');
    expect(report.points).toHaveLength(5);
    // 1000 ms at 30 Hz after the 700 ms discard.
    expect(report.points.every((p) => p.n >= 29 && p.n <= 31)).toBe(true);
    expect(report.meanErrPx).toBeCloseTo(10, 6);
    expect(report.medianErrPx).toBeCloseTo(10, 6);
    expect(report.meanSdPx).toBeCloseTo(0, 6);
    expect(report.meanErrDeg).toBeCloseTo(pxToDeg(10, DISPLAY), 9);
    const xs = report.points.map((p) => p.target.x / window.innerWidth);
    expect(xs[0]).toBe(0.5);
    expect(xs.slice(1).sort()).toEqual([0.25, 0.25, 0.75, 0.75]);
  });

  it('recommends recalibration when the error exceeds acceptPx; R recalibrates', async () => {
    src.offset = { x: 60, y: 80 }; // 100 px
    const { onAccept, onRecalibrate } = render(50);
    await advance(2000 + 1700 * 5);
    expect(container.textContent).toContain('Validation failed');
    expect(container.textContent).toContain('Accept anyway');
    key('r');
    expect(onRecalibrate).toHaveBeenCalledTimes(1);
    expect((onRecalibrate.mock.calls[0][0] as ValidationReport).meanErrPx).toBeCloseTo(100, 6);
    expect(onAccept).not.toHaveBeenCalled();
  });

  it('keeps running when the parent re-renders with an equal (new) display object', async () => {
    render(50, { ...DISPLAY });
    await advance(2000 + 1700 * 2);
    // e.g. display={{ pxPerCm, viewingDistanceCm }} written inline; the latest callbacks are used.
    const { onAccept } = render(50, { ...DISPLAY });
    await advance(1700 * 3);
    expect(container.textContent).toContain('Validation passed');
    key('Enter');
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect((onAccept.mock.calls[0][0] as ValidationReport).points).toHaveLength(5);
  });

  it('fails when tracking is lost, but the experimenter can still accept by click', async () => {
    src.valid = false;
    const { onAccept } = render(50);
    await advance(2000 + 1700 * 5);
    expect(container.textContent).toContain('Validation failed');
    expect(container.textContent).toContain('5 of 5 points had fewer than 5 valid samples');
    const accept = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('Accept anyway'))!;
    act(() => accept.click());
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect((onAccept.mock.calls[0][0] as ValidationReport).points.every((p) => p.n === 0)).toBe(true);
  });
});
