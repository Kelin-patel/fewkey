import { describe, expect, it, vi } from 'vitest';
import { computeKeyboardGeometry } from '../keyboard/geometry.ts';
import type { PointerSource } from '../core/types.ts';
import { createSource } from '../input/createSource.ts';
import { geometryOptionsFrom, startChannel, validationAcceptPx } from './channel.ts';

const DISPLAY = { pxPerCm: 40, viewingDistanceCm: 60 };

describe('geometryOptionsFrom', () => {
  it('merges the overrides with the controls position', () => {
    expect(geometryOptionsFrom({ geometry: { gapPx: 8 }, controlsPosition: 'top' })).toEqual({
      gapPx: 8,
      controlsPosition: 'top',
    });
  });
});

describe('validationAcceptPx', () => {
  it('is a third of the smallest control side, the same for every key count', () => {
    const vp = { w: 1600, h: 900 };
    const px = validationAcceptPx(vp, {}, DISPLAY);
    for (const k of [3, 5, 8] as const) {
      expect(px).toBeCloseTo(computeKeyboardGeometry(vp, k, {}, DISPLAY).summary.minControlSidePx / 3);
    }
  });
});

describe('startChannel', () => {
  it('rejects with the source explanation when a camera channel cannot start (no camera in Node)', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const head = createSource('head');
    await expect(startChannel(head)).rejects.toThrow(/camera access/i);
    expect(head.status()).toBe('idle'); // stopped after the failure
    quiet.mockRestore();
  });

  it('rejects with the abort reason when the caller gave up', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const ac = new AbortController();
    ac.abort(new Error('left the screen'));
    await expect(startChannel(createSource('mouse'), ac.signal)).rejects.toThrow('left the screen');
    await expect(startChannel(createSource('head'), ac.signal)).rejects.toThrow('left the screen');
    quiet.mockRestore();
  });

  it('does not stop a source restarted after an aborted start (StrictMode effect re-run)', async () => {
    let running = false;
    const pending: (() => void)[] = [];
    const release = () => pending.splice(0).forEach((r) => r());
    const source = {
      start: () => {
        running = true;
        return new Promise<void>((r) => pending.push(r));
      },
      stop: () => {
        running = false;
      },
      statusMessage: () => undefined,
    } as unknown as PointerSource;

    const first = new AbortController();
    const a = startChannel(source, first.signal);
    first.abort(new Error('effect cleanup'));
    expect(running).toBe(false);
    const b = startChannel(source); // the re-run starts the same source again
    release();
    await expect(a).rejects.toThrow('effect cleanup');
    await b;
    expect(running).toBe(true);
  });
});
