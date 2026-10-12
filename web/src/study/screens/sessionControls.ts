/**
 * React glue for the session-wide controls: experimenter hotkeys, fullscreen, automatic pauses
 * and the Space/Enter "continue" key of the intro screens. The decisions themselves live in the
 * DOM-free runner (hotkeys.ts, watchdog.ts, session.ts).
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { PointerSource } from '../../core/types.ts';
import { isTextEntry, studyHotkey } from '../runner/hotkeys.ts';
import type { StudySession } from '../runner/session.ts';
import { watchSourceStatus } from '../runner/watchdog.ts';

/**
 * Longest wait for fullscreen. Some views (an embedded or hidden browser pane) never settle the
 * request, and the session must start anyway.
 */
const FULLSCREEN_WAIT_MS = 1500;

/** Enter fullscreen; resolves either way (the browser may refuse, e.g. without a user gesture). */
export async function enterFullscreen(): Promise<void> {
  if (document.fullscreenElement) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      console.warn('[study] fullscreen did not start; continuing without it');
      resolve();
    }, FULLSCREEN_WAIT_MS);
  });
  try {
    await Promise.race([document.documentElement.requestFullscreen(), timeout]);
  } catch (err) {
    console.warn('[study] fullscreen was refused', err);
  } finally {
    clearTimeout(timer);
  }
}

export function toggleFullscreen(): void {
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  else void enterFullscreen();
}

const subscribeFullscreen = (cb: () => void) => {
  document.addEventListener('fullscreenchange', cb);
  return () => document.removeEventListener('fullscreenchange', cb);
};

export function useIsFullscreen(): boolean {
  return useSyncExternalStore(subscribeFullscreen, () => Boolean(document.fullscreenElement));
}

/**
 * Esc opens the pause menu, F toggles fullscreen. While paused, the pause menu handles its own
 * keys (it listens in the capture phase and stops them), and calibration consumes Esc the same way.
 */
export function useStudyHotkeys(session: StudySession): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const hotkey = studyHotkey(e);
      if (!hotkey) return;
      e.preventDefault();
      e.stopPropagation();
      if (hotkey === 'fullscreen') toggleFullscreen();
      else session.pause('experimenter');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [session]);
}

/**
 * Pause when fullscreen is left while `active` (the session runs and is not paused). In fullscreen
 * the browser takes Esc to leave fullscreen and the page never sees the key, so this is also how
 * the experimenter's Esc reaches the pause menu there.
 */
export function useFullscreenAutoPause(session: StudySession, active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const onChange = () => {
      if (!document.fullscreenElement) session.pause('fullscreen_exit');
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, [session, active]);
}

/**
 * Keep a running session on screen when the location hash changes (the browser's Back button, a
 * mouse's back button): the study URL is put back and the session pauses, so leaving goes through
 * End session (`session_end`, the session upload). Reloading or closing the tab is guarded by the
 * beforeunload prompt instead.
 *
 * It listens to `popstate`, which the browser fires before `hashchange` on every hash navigation:
 * by the time the app's router reads the hash (on `hashchange`), the study URL is back. A
 * `hashchange` listener would not do: listeners on window run in registration order, and the
 * router's renders (and unmounts this view) after its own listener returns.
 */
export function useLeaveGuard(session: StudySession, active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const studyUrl = window.location.href;
    const onPopState = () => {
      if (window.location.href === studyUrl) return;
      history.replaceState(history.state, '', studyUrl);
      session.pause('navigation');
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [session, active]);
}

/** Pause when the source is lost or failed for longer than the grace period while `active`. */
export function useSourceAutoPause(session: StudySession, source: PointerSource | null, active: boolean): void {
  useEffect(() => {
    if (!source || !active) return;
    return watchSourceStatus(source, (status, detail) => {
      session.pause(status === 'error' ? 'source_error' : 'tracking_lost', detail);
    });
  }, [session, source, active]);
}

/** Space or Enter calls `onContinue` while `enabled` (not while typing in a field). */
export function useContinueKey(onContinue: () => void, enabled: boolean): void {
  const latest = useRef(onContinue);
  useEffect(() => {
    latest.current = onContinue;
  });
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== ' ' && e.key !== 'Enter') || e.repeat || isTextEntry(e.target)) return;
      e.preventDefault(); // a focused button would otherwise also "click"
      latest.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled]);
}
