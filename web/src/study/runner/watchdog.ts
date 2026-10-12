/**
 * Automatic pause when the pointer source stays in a bad state: `lost` (no face) or `error`
 * (camera or model failure) for longer than a grace period during a trial. Short dropouts, such
 * as a blink or a head turn, do not pause. DOM-free (timers only).
 */
import type { PointerSource, SourceStatus } from '../../core/types.ts';

/** A bad status must last this long before the session pauses (ms). */
export const SOURCE_PAUSE_GRACE_MS = 2000;

export type BadStatus = Extract<SourceStatus, 'lost' | 'error'>;

const isBad = (s: SourceStatus): s is BadStatus => s === 'lost' || s === 'error';

/**
 * Calls `onTrip(status, detail)` once the source has been `lost` or `error` without a break for
 * `graceMs` (checked from the current status on; a good status in between restarts the wait).
 * It fires at most once per bad episode. Returns the stop function.
 */
export function watchSourceStatus(
  source: Pick<PointerSource, 'status' | 'onStatus' | 'statusMessage'>,
  onTrip: (status: BadStatus, detail: string | undefined) => void,
  graceMs = SOURCE_PAUSE_GRACE_MS,
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const clear = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const update = (status: SourceStatus) => {
    if (!isBad(status)) {
      clear();
      return;
    }
    if (timer !== null) return;
    timer = setTimeout(() => {
      const now = source.status();
      // A 'lost' that turned into an 'error' (or back) still counts: both are bad.
      if (isBad(now)) onTrip(now, source.statusMessage?.());
    }, graceMs);
  };
  const off = source.onStatus((status) => update(status));
  update(source.status());
  return () => {
    off();
    clear();
  };
}
