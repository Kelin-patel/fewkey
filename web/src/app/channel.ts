/**
 * Channel helpers shared by the free-typing, channel-check and study screens: labels, starting a
 * pointer source with a readable failure, and settings-derived keyboard parameters.
 */
import type { AppSettings } from '../core/settings.ts';
import type { ChannelKind, DisplayGeometry, PointerSource } from '../core/types.ts';
import { computeKeyboardGeometry, type KeyboardGeometryOptions } from '../keyboard/geometry.ts';

export const CHANNEL_LABELS: Readonly<Record<ChannelKind, string>> = Object.freeze({
  mouse: 'Mouse',
  head: 'Head pointing',
  gaze: 'Webcam gaze',
});

/**
 * Start `source`. On failure the source is stopped and the promise rejects with the source's own
 * explanation (e.g. "Camera access was denied…") when it has one. Aborting `signal` stops the
 * source and rejects with the abort reason. A stopped source can be started again (StrictMode).
 */
export async function startChannel(source: PointerSource, signal?: AbortSignal): Promise<void> {
  const onAbort = () => source.stop();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    signal?.throwIfAborted();
    await source.start();
    signal?.throwIfAborted();
  } catch (err) {
    // After an abort the listener has already stopped the source. Stopping it again here would
    // also stop a later start of the same source (React StrictMode re-runs the effect).
    if (signal?.aborted) throw signal.reason;
    const detail = source.statusMessage?.();
    source.stop();
    throw new Error(detail ?? (err instanceof Error ? err.message : String(err)), { cause: err });
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

/** Keyboard geometry options from the settings: the overrides plus the controls position. */
export function geometryOptionsFrom(settings: Pick<AppSettings, 'geometry' | 'controlsPosition'>): Partial<KeyboardGeometryOptions> {
  return { ...settings.geometry, controlsPosition: settings.controlsPosition };
}

/**
 * Validation accepts a mean error below 1/3 of the smallest control side (ARCHITECTURE §5).
 * The control row is the same for every key count, so K = 3 stands for all of them.
 */
export function validationAcceptPx(
  viewport: { w: number; h: number },
  options: Partial<KeyboardGeometryOptions>,
  display: DisplayGeometry,
): number {
  return computeKeyboardGeometry(viewport, 3, options, display).summary.minControlSidePx / 3;
}
