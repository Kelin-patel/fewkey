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

/** The part of the Keyboard Lock API used here (Chrome/Edge; absent from Firefox and Safari). */
export interface KeyboardLockApi {
  lock(keyCodes?: string[]): Promise<void>;
  unlock(): void;
}

/** `nav.keyboard` when it offers the Keyboard Lock API, else null (feature detection). */
export function keyboardLockApi(nav: unknown = typeof navigator === 'undefined' ? undefined : navigator): KeyboardLockApi | null {
  const kb = (nav as { keyboard?: Partial<KeyboardLockApi> } | null | undefined)?.keyboard;
  return kb && typeof kb.lock === 'function' && typeof kb.unlock === 'function' ? (kb as KeyboardLockApi) : null;
}

/**
 * Let Esc reach the page while the study is in fullscreen and `active` (the session runs). In
 * fullscreen the browser takes Esc to leave fullscreen, so the experimenter's Esc would reach the
 * pause menu only through the fullscreen-exit pause. Chrome's Keyboard Lock API
 * (`navigator.keyboard.lock(['Escape'])`, effective only in fullscreen) hands the key to the page;
 * holding Esc still leaves fullscreen there. The lock is taken whenever fullscreen is entered and
 * released when it is left, when `active` turns false and on unmount. Without the API, or when
 * the browser refuses the lock, nothing changes: the fullscreen-exit pause still applies.
 */
export function useEscapeKeyLock(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const kb = keyboardLockApi();
    if (!kb) return;
    let locked = false;
    const unlock = () => {
      if (!locked) return;
      locked = false;
      try {
        kb.unlock();
      } catch {
        // nothing to undo
      }
    };
    const sync = () => {
      if (!document.fullscreenElement) {
        unlock();
        return;
      }
      if (locked) return;
      locked = true;
      try {
        kb.lock(['Escape']).catch((err: unknown) => console.warn('[study] Esc keyboard lock refused', err));
      } catch (err) {
        console.warn('[study] Esc keyboard lock failed', err);
      }
    };
    sync();
    document.addEventListener('fullscreenchange', sync);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      unlock();
    };
  }, [active]);
}

/**
 * Pause when fullscreen is left while `active` (the session runs and is not paused). Where the
 * Esc keyboard lock is unavailable (useEscapeKeyLock), the browser takes Esc in fullscreen to
 * leave it and the page never sees the key, so this is also how the experimenter's Esc reaches
 * the pause menu there; with the lock, holding Esc leaves fullscreen and lands here.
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
