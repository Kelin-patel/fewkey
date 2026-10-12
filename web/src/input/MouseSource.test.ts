// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PointerSample } from '../core/types.ts';
import { MouseSource } from './MouseSource.ts';

function move(x: number, y: number) {
  // jsdom has no PointerEvent constructor; MouseEvent carries clientX/clientY the same way.
  window.dispatchEvent(new MouseEvent('pointermove', { clientX: x, clientY: y }));
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('MouseSource', () => {
  it('emits pointer positions and a heartbeat while stationary', async () => {
    const src = new MouseSource();
    const got: PointerSample[] = [];
    src.subscribe((s) => got.push(s));
    await src.start();
    expect(src.status()).toBe('ready');

    vi.advanceTimersByTime(200);
    expect(got).toHaveLength(0); // position unknown until the first move

    move(120, 340);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ x: 120, y: 340, valid: true, rawX: 120, rawY: 340 });

    vi.advanceTimersByTime(500);
    // ≥ every 100 ms required; the heartbeat runs every 50 ms.
    expect(got.length).toBeGreaterThanOrEqual(9);
    expect(got.every((s) => s.valid && s.x === 120 && s.y === 340)).toBe(true);
    const ts = got.map((s) => s.t);
    for (let i = 2; i < ts.length; i++) expect(ts[i] - ts[i - 1]).toBeLessThanOrEqual(100);
    expect(src.latest()).toEqual(got[got.length - 1]);

    src.applyOffset();
    move(10, 20);
    expect(src.latest()).toMatchObject({ x: 10, y: 20 });
  });

  it('never emits a timestamp older than the previous sample', async () => {
    // DwellEngine.feed() drops a sample older than the one it holds, so a move whose event was
    // created just before a heartbeat fired (but dispatched after it) must not go back in time.
    const src = new MouseSource();
    const got: PointerSample[] = [];
    src.subscribe((s) => got.push(s));
    await src.start();
    move(5, 5);
    vi.advanceTimersByTime(50); // heartbeat at performance.now()
    const beat = got.at(-1)!.t;
    const late = new MouseEvent('pointermove', { clientX: 7, clientY: 9 });
    Object.defineProperty(late, 'timeStamp', { value: beat - 4 });
    window.dispatchEvent(late);
    const last = got.at(-1)!;
    expect(last).toMatchObject({ x: 7, y: 9 });
    expect(last.t).toBeGreaterThanOrEqual(beat);
    for (let i = 1; i < got.length; i++) expect(got[i].t).toBeGreaterThanOrEqual(got[i - 1].t);
    src.stop();
  });

  it('stop() removes the listener and the heartbeat, and is idempotent', async () => {
    const src = new MouseSource();
    const got: PointerSample[] = [];
    src.subscribe((s) => got.push(s));
    await src.start();
    move(1, 1);
    src.stop();
    src.stop();
    const n = got.length;
    move(2, 2);
    vi.advanceTimersByTime(300);
    expect(got).toHaveLength(n);
    expect(src.status()).toBe('idle');
  });
});
