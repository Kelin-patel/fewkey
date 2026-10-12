import { useEffect, useRef } from 'react';

/**
 * Run `callback(now, dt)` on every animation frame while `active` is true.
 *
 * `now` is the rAF timestamp (same time base as performance.now()); `dt` is the time since the
 * previous frame of this loop (0 on the first frame). The latest `callback` is always used, so it
 * may close over fresh props without restarting the loop. The callback must not set React state on
 * every frame: hot paths write to refs / CSS custom properties instead (ARCHITECTURE §1).
 */
export function useAnimationFrame(callback: (now: number, dt: number) => void, active = true): void {
  const cbRef = useRef(callback);
  useEffect(() => {
    cbRef.current = callback;
  });

  useEffect(() => {
    if (!active) return;
    let handle = 0;
    let last: number | null = null;
    const loop = (now: number) => {
      // Schedule first, so an exception in one frame does not stop the loop.
      handle = requestAnimationFrame(loop);
      const dt = last === null ? 0 : now - last;
      last = now;
      cbRef.current(now, dt);
    };
    handle = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(handle);
  }, [active]);
}
