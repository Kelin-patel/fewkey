/** Non-component helpers shared by CalibrationScreen and ValidationScreen. */
import type { ChannelKind } from '../../core/types.ts';

/** Resolve after `ms`, or reject with the signal's reason as soon as it aborts. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Fisher–Yates shuffle into a new array. */
export function shuffle<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export const POINTING_INSTRUCTIONS: Record<ChannelKind, string> = {
  head: 'Point your nose at each dot and hold still until it moves on.',
  gaze: 'Look at each dot until it moves on. Keep your head still.',
  mouse: 'Move the pointer onto each dot and hold it there until it moves on.',
};
