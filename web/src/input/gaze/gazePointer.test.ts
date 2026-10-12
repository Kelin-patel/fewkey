import { describe, expect, it } from 'vitest';
import { GazePointer } from './gazePointer.ts';

const VP = { w: 1000, h: 600 };
const obs = (t: number, nx: number, ny: number, face = true, open = true) => ({ t, nx, ny, face, open });

describe('GazePointer', () => {
  it('converts normPog to px: (n + 0.5) · viewport', () => {
    const g = new GazePointer();
    const s = g.update(obs(0, 0.25, -0.5), VP);
    expect(s).toMatchObject({ x: 750, y: 0, valid: true, rawX: 750, rawY: 0 });
  });

  it('treats blinks and missing faces as invalid, holding the last valid position', () => {
    const g = new GazePointer();
    g.update(obs(0, 0.1, 0.1), VP);
    const blink = g.update(obs(70, 0, 0, true, false), VP);
    expect(blink.valid).toBe(false);
    expect(blink).toMatchObject({ x: 600, y: 360 });
    expect(g.lost).toBe(false); // a blink is not a lost face

    const noFace = g.update(obs(140, 0, 0, false, false), VP);
    expect(noFace.valid).toBe(false);
    expect(g.lost).toBe(false); // < 200 ms since the face was last seen
    g.update(obs(400, 0, 0, false, false), VP);
    expect(g.lost).toBe(true);
    g.update(obs(470, 0, 0), VP);
    expect(g.lost).toBe(false);
  });

  it('smooths jitter, restarts the filter after a long gap, applies offsets and clamps', () => {
    const g = new GazePointer();
    let seed = 11;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.08;
    let rawSS = 0;
    let outSS = 0;
    let t = 0;
    for (let i = 0; i < 200; i++, t += 70) {
      const s = g.update(obs(t, rnd(), rnd()), VP);
      if (i > 30) {
        rawSS += (s.rawX! - 500) ** 2;
        outSS += (s.x - 500) ** 2;
      }
    }
    expect(outSS).toBeLessThan(0.5 * rawSS);

    // 500 ms without valid samples, then a jump: no smear from the old position.
    g.update(obs(t + 100, 0, 0, true, false), VP);
    const after = g.update(obs(t + 500, 0.3, 0), VP);
    expect(after.x).toBeCloseTo(800, 6);

    g.applyOffset(-50, 20);
    const shifted = g.update(obs(t + 570, 0.3, 0), VP);
    expect(shifted.x).toBeCloseTo(750, 0);
    expect(shifted.y).toBeCloseTo(320, 0);
    g.resetOffset();
    expect(g.update(obs(t + 640, 0.6, 0.6), VP)).toMatchObject({ rawX: 1000, rawY: 600 });
  });

  it('collects calibration windows after the discard period and keeps the latest usable attempt', () => {
    const g = new GazePointer();
    g.beginCalibration();
    const a = { x: 100, y: 60 };
    const b = { x: 900, y: 540 };
    const id1 = g.beginPoint(a, 0);
    for (let t = 0; t <= 2000; t += 70) g.update(obs(t, -0.4, -0.4, true, t > 1500), VP); // eyes mostly closed
    const w1 = g.endPoint(2000);
    expect(w1).toMatchObject({ id: id1, tCollect: 800, tEnd: 2000 });
    expect(w1.result.n).toBeLessThan(10);
    const id2 = g.beginPoint(a, 3000);
    for (let t = 3000; t <= 5000; t += 70) g.update(obs(t, -0.4, -0.4), VP);
    const w2 = g.endPoint(5000);
    expect(w2.result.n).toBeGreaterThanOrEqual(17); // 800..2000 ms at ~14 Hz
    expect(w2.result.errPx).toBeLessThan(1);
    g.beginPoint(b, 6000);
    g.endPoint(6100); // nothing collected
    const { attempts, usable } = g.finishCalibration();
    expect(attempts).toBe(3);
    expect(usable.map((w) => w.id)).toEqual([id2]);
    expect(() => g.beginPoint(a, 0)).toThrow(/outside/);
  });
});
